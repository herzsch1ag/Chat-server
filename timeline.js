// 타임라인: 각자 글(사진 포함)을 올리고, 공개 범위를 정하고, 좋아요와 댓글을 달아요.
// 공개 범위: all(전체 공개) / some(고른 친구만) / me(나만 보기)
// 일부 공개·나만 보기 글은 관리자도 볼 수 없습니다. 관리자는 자기가 볼 수 있는 글만 지울 수 있습니다.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');

module.exports = function setupTimeline({ app, io, db, json, requireUser, isAdmin, DATA_DIR, STICKERS = new Set() }) {
  const IMG_DIR = path.join(DATA_DIR, 'posts');
  fs.mkdirSync(IMG_DIR, { recursive: true });
  db.exec(`
  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text TEXT NOT NULL DEFAULT '',
    image TEXT,
    visibility TEXT NOT NULL DEFAULT 'all',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_posts_user ON posts(user_id, id);
  CREATE TABLE IF NOT EXISTS post_audience (
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS post_likes (
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS post_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    ts INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_comments_post ON post_comments(post_id, id);
  `);
  // 댓글 종류: text(글) / sticker(이모티콘, text 에 이모티콘 id)
  if (!db.prepare('PRAGMA table_info(post_comments)').all().some(c => c.name === 'kind'))
    db.exec("ALTER TABLE post_comments ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'");

  // 이 사람(?)이 볼 수 있는 글인지
  const VISIBLE = `(p.user_id = ? OR p.visibility = 'all'
    OR (p.visibility = 'some' AND EXISTS (SELECT 1 FROM post_audience a WHERE a.post_id = p.id AND a.user_id = ?)))`;
  const COLS = `p.id, p.user_id, p.text, p.image IS NOT NULL AS has_image, p.visibility, p.created_at,
    (SELECT COUNT(*) FROM post_likes l WHERE l.post_id = p.id) AS likes,
    EXISTS (SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = ?) AS liked`;
  const q = {
    feed: db.prepare(`SELECT ${COLS} FROM posts p WHERE ${VISIBLE} AND p.id < ? ORDER BY p.id DESC LIMIT 20`),
    userFeed: db.prepare(`SELECT ${COLS} FROM posts p WHERE ${VISIBLE} AND p.user_id = ? AND p.id < ? ORDER BY p.id DESC LIMIT 20`),
    one: db.prepare(`SELECT ${COLS} FROM posts p WHERE ${VISIBLE} AND p.id = ?`),
    raw: db.prepare('SELECT * FROM posts WHERE id = ?'),
    add: db.prepare('INSERT INTO posts (user_id, text, image, visibility, created_at) VALUES (?, ?, ?, ?, ?)'),
    del: db.prepare('DELETE FROM posts WHERE id = ?'),
    addAud: db.prepare('INSERT OR IGNORE INTO post_audience (post_id, user_id) VALUES (?, ?)'),
    audience: db.prepare('SELECT user_id FROM post_audience WHERE post_id = ?'),
    hasLike: db.prepare('SELECT 1 FROM post_likes WHERE post_id = ? AND user_id = ?'),
    like: db.prepare('INSERT OR IGNORE INTO post_likes (post_id, user_id) VALUES (?, ?)'),
    unlike: db.prepare('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?'),
    comments: db.prepare('SELECT id, user_id, text, kind, ts FROM post_comments WHERE post_id = ? ORDER BY id'),
    addComment: db.prepare('INSERT INTO post_comments (post_id, user_id, text, kind, ts) VALUES (?, ?, ?, ?, ?)'),
    comment: db.prepare('SELECT * FROM post_comments WHERE id = ?'),
    delComment: db.prepare('DELETE FROM post_comments WHERE id = ?'),
    userExists: db.prepare('SELECT 1 FROM users WHERE id = ?'),
  };

  const canSee = (uid, postId) => !!q.one.get(uid, uid, uid, postId);
  function shape(row, uid) {
    return {
      id: row.id, user_id: row.user_id, text: row.text, created_at: row.created_at,
      image: row.has_image ? `/api/post-image/${row.id}` : null,
      visibility: row.visibility,
      audience: row.user_id === uid && row.visibility === 'some' ? q.audience.all(row.id).map(r => r.user_id) : undefined,
      likes: row.likes, liked: !!row.liked,
      comments: q.comments.all(row.id),
    };
  }
  // 글을 볼 수 있는 사람에게만 "바뀌었습니다" 신호를 보냅니다. (내용은 각자 다시 받아 가요)
  function notify(post, payload) {
    if (post.visibility === 'all') return io.emit('feed', payload);
    const to = new Set([post.user_id, ...(post.visibility === 'some' ? q.audience.all(post.id).map(r => r.user_id) : [])]);
    let target = io;
    for (const id of to) target = target.to('user:' + id);
    target.emit('feed', payload);
  }

  // 도배 방지 (글과 댓글은 따로 세요)
  // 글: 10분에 15개 / 댓글: 1분에 30개 — 막힌 동안 시도한 건 세지 않아서, 잠깐 기다리면 바로 풀려요
  const makeLimit = (windowMs, max) => {
    const recent = new Map();
    return uid => {
      const now = Date.now();
      const a = (recent.get(uid) || []).filter(t => now - t < windowMs);
      if (a.length >= max) { recent.set(uid, a); return true; }
      a.push(now); recent.set(uid, a);
      return false;
    };
  };
  // 관리자 요청으로 글·댓글 속도 제한은 꺼 둠 (다시 켜려면 아래 두 줄을 makeLimit(...) 으로)
  const limited = () => false;      // 켜기: makeLimit(10 * 60e3, 15)
  const commentLimited = () => false; // 켜기: makeLimit(60e3, 30)
  void makeLimit;

  app.get('/api/posts', requireUser, (req, res) => {
    const uid = req.user.id;
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    const author = Number(req.query.user);
    const rows = author ? q.userFeed.all(uid, uid, uid, author, before) : q.feed.all(uid, uid, uid, before);
    res.json({ posts: rows.map(r => shape(r, uid)) });
  });

  app.get('/api/posts/:id', requireUser, (req, res) => {
    const uid = req.user.id;
    const row = q.one.get(uid, uid, uid, Number(req.params.id));
    if (!row) return res.status(404).json({ error: '볼 수 없는 글입니다.' });
    res.json({ post: shape(row, uid) });
  });

  app.get('/api/post-image/:id', requireUser, (req, res) => {
    const id = Number(req.params.id);
    const p = q.raw.get(id);
    if (!p?.image || !canSee(req.user.id, id) || !/^[\w-]+\.jpg$/.test(p.image)) return res.status(404).end();
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(path.join(IMG_DIR, p.image));
  });

  app.post('/api/posts', express.json({ limit: '2mb' }), requireUser, (req, res) => {
    const uid = req.user.id;
    const text = String(req.body?.text ?? '').trim().slice(0, 1000);
    const visibility = ['all', 'some', 'me'].includes(req.body?.visibility) ? req.body.visibility : 'all';
    const audience = [...new Set((Array.isArray(req.body?.audience) ? req.body.audience : []).map(Number))]
      .filter(i => i !== uid && q.userExists.get(i));
    let buf = null;
    if (req.body?.image) {
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.image));
      buf = m && Buffer.from(m[1], 'base64');
      if (!buf || buf.length > 1.4 * 1024 * 1024 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff)
        return res.status(400).json({ error: '사진 형식이 올바르지 않습니다.' });
    }
    if (!text && !buf) return res.status(400).json({ error: '글이나 사진을 넣어 주세요.' });
    if (visibility === 'some' && !audience.length) return res.status(400).json({ error: '글을 볼 친구를 골라 주세요.' });
    if (limited(uid)) return res.status(429).json({ error: '글을 너무 많이 올리고 있습니다. 잠시 후 다시 해 주세요.' });
    let file = null;
    if (buf) { file = `${uid}-${crypto.randomBytes(12).toString('hex')}.jpg`; fs.writeFileSync(path.join(IMG_DIR, file), buf); }
    const id = Number(q.add.run(uid, text, file, visibility, Date.now()).lastInsertRowid);
    if (visibility === 'some') for (const i of audience) q.addAud.run(id, i);
    notify(q.raw.get(id), { postId: id, kind: 'new', userId: uid });
    res.json({ post: shape(q.one.get(uid, uid, uid, id), uid) });
  });

  app.delete('/api/posts/:id', requireUser, (req, res) => {
    const uid = req.user.id;
    const p = q.raw.get(Number(req.params.id));
    if (!p || !canSee(uid, p.id)) return res.status(404).json({ error: '이미 지워진 글입니다.' });
    if (p.user_id !== uid && !isAdmin(req.user)) return res.status(403).json({ error: '내 글만 지울 수 있습니다.' });
    const aud = q.audience.all(p.id);
    q.del.run(p.id);
    if (p.image && /^[\w-]+\.jpg$/.test(p.image)) fs.rm(path.join(IMG_DIR, p.image), () => {});
    // 지운 뒤에는 audience가 사라지므로 미리 읽어 둔 목록으로 알립니다.
    const to = p.visibility === 'all' ? null : new Set([p.user_id, ...(p.visibility === 'some' ? aud.map(r => r.user_id) : [])]);
    if (!to) io.emit('feed', { postId: p.id, kind: 'deleted' });
    else { let t = io; for (const id of to) t = t.to('user:' + id); t.emit('feed', { postId: p.id, kind: 'deleted' }); }
    res.json({ ok: true });
  });

  app.post('/api/posts/:id/like', requireUser, (req, res) => {
    const uid = req.user.id, id = Number(req.params.id);
    if (!canSee(uid, id)) return res.status(404).json({ error: '볼 수 없는 글입니다.' });
    if (q.hasLike.get(id, uid)) q.unlike.run(id, uid); else q.like.run(id, uid);
    notify(q.raw.get(id), { postId: id, kind: 'changed' });
    res.json({ post: shape(q.one.get(uid, uid, uid, id), uid) });
  });

  app.post('/api/posts/:id/comments', json, requireUser, (req, res) => {
    const uid = req.user.id, id = Number(req.params.id);
    const sticker = req.body?.sticker != null ? String(req.body.sticker) : null;
    const text = sticker ?? String(req.body?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!canSee(uid, id)) return res.status(404).json({ error: '볼 수 없는 글입니다.' });
    if (sticker != null && !STICKERS.has(sticker)) return res.status(400).json({ error: '이모티콘을 보낼 수 없습니다.' });
    if (!text) return res.status(400).json({ error: '댓글을 입력해 주세요.' });
    if (commentLimited(uid)) return res.status(429).json({ error: '댓글을 너무 빨리 달고 있습니다. 1분 정도 뒤에 다시 달아 주세요.' });
    q.addComment.run(id, uid, text, sticker != null ? 'sticker' : 'text', Date.now());
    notify(q.raw.get(id), { postId: id, kind: 'changed' });
    res.json({ post: shape(q.one.get(uid, uid, uid, id), uid) });
  });

  app.delete('/api/comments/:id', requireUser, (req, res) => {
    const uid = req.user.id;
    const c = q.comment.get(Number(req.params.id));
    const p = c && q.raw.get(c.post_id);
    if (!c || !p || !canSee(uid, p.id)) return res.status(404).json({ error: '이미 지워진 댓글입니다.' });
    if (c.user_id !== uid && p.user_id !== uid && !isAdmin(req.user)) return res.status(403).json({ error: '지울 수 없는 댓글입니다.' });
    q.delComment.run(c.id);
    notify(p, { postId: p.id, kind: 'changed' });
    res.json({ post: shape(q.one.get(uid, uid, uid, p.id), uid) });
  });
};
