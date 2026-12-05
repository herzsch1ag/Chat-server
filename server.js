// 실시간 채팅 서버
// - 회원가입/로그인(아이디·비밀번호), 프로필 사진
// - 공개 채널 + 1:1 대화
// - 실시간 메시지, 읽음 표시, 안 읽은 메시지 수
// 외부 데이터베이스 없이 Node.js 내장 SQLite(node:sqlite)에 저장합니다.
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const AVATAR_DIR = path.join(DATA_DIR, 'avatars');
const SESSION_DAYS = 30;
const COOKIE = 'sid';

// ---------- 데이터베이스 ----------
fs.mkdirSync(AVATAR_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'chat.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  nickname TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_id, id);
CREATE TABLE IF NOT EXISTS channel_members (
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (channel_id, user_id)
);
CREATE TABLE IF NOT EXISTS reads (
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_id INTEGER NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);
`);
// 예전 버전 데이터베이스에 새 칸 추가
const hasCol = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
if (!hasCol('users', 'avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar TEXT');
if (!hasCol('channels', 'type')) db.exec("ALTER TABLE channels ADD COLUMN type TEXT NOT NULL DEFAULT 'public'");
if (!db.prepare("SELECT 1 FROM channels WHERE type = 'public' LIMIT 1").get()) {
  db.prepare("INSERT INTO channels (name, created_by, created_at, type) VALUES (?, NULL, ?, 'public')").run('일반', Date.now());
}

const q = {
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  userById: db.prepare('SELECT id, username, nickname, avatar FROM users WHERE id = ?'),
  allUsers: db.prepare('SELECT id, nickname, avatar FROM users ORDER BY nickname'),
  addUser: db.prepare('INSERT INTO users (username, nickname, pass_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)'),
  setNick: db.prepare('UPDATE users SET nickname = ? WHERE id = ?'),
  setAvatar: db.prepare('UPDATE users SET avatar = ? WHERE id = ?'),
  addSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  getSession: db.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?'),
  delSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
  publicChannels: db.prepare("SELECT id, name, created_by FROM channels WHERE type = 'public' ORDER BY id"),
  channelById: db.prepare('SELECT id, name, type FROM channels WHERE id = ?'),
  publicByName: db.prepare("SELECT id FROM channels WHERE name = ? AND type = 'public'"),
  addChannel: db.prepare('INSERT INTO channels (name, created_by, created_at, type) VALUES (?, ?, ?, ?)'),
  isMember: db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?'),
  addMember: db.prepare('INSERT OR IGNORE INTO channel_members (channel_id, user_id) VALUES (?, ?)'),
  members: db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ?'),
  dmsOf: db.prepare(`SELECT c.id, m2.user_id AS other,
      (SELECT MAX(id) FROM messages WHERE channel_id = c.id) AS last_id,
      (SELECT text FROM messages WHERE channel_id = c.id ORDER BY id DESC LIMIT 1) AS last_text
    FROM channels c
    JOIN channel_members m1 ON m1.channel_id = c.id AND m1.user_id = ?
    JOIN channel_members m2 ON m2.channel_id = c.id AND m2.user_id != ?
    WHERE c.type = 'dm'
    ORDER BY last_id IS NULL, last_id DESC`),
  unread: db.prepare(`SELECT c.id,
      (SELECT COUNT(*) FROM messages m WHERE m.channel_id = c.id AND m.user_id != ?
        AND m.id > COALESCE((SELECT last_read_id FROM reads r WHERE r.channel_id = c.id AND r.user_id = ?), 0)) AS n
    FROM channels c
    WHERE c.type = 'public' OR c.id IN (SELECT channel_id FROM channel_members WHERE user_id = ?)`),
  history: db.prepare(`SELECT id, channel_id, user_id, text, ts FROM messages
    WHERE channel_id = ? ORDER BY id DESC LIMIT 200`),
  lastMsgId: db.prepare('SELECT MAX(id) AS id FROM messages WHERE channel_id = ?'),
  addMsg: db.prepare('INSERT INTO messages (channel_id, user_id, text, ts) VALUES (?, ?, ?, ?)'),
  msgById: db.prepare('SELECT id, channel_id, user_id FROM messages WHERE id = ?'),
  delMsg: db.prepare('DELETE FROM messages WHERE id = ?'),
  readsOf: db.prepare('SELECT user_id, last_read_id FROM reads WHERE channel_id = ?'),
  getRead: db.prepare('SELECT last_read_id FROM reads WHERE channel_id = ? AND user_id = ?'),
  setRead: db.prepare(`INSERT INTO reads (channel_id, user_id, last_read_id) VALUES (?, ?, ?)
    ON CONFLICT(channel_id, user_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)`),
};
setInterval(() => q.purgeSessions.run(Date.now()), 60 * 60 * 1000).unref();

const canAccess = (userId, ch) => !!ch && (ch.type === 'public' || !!q.isMember.get(ch.id, userId));

// ---------- 비밀번호 / 세션 ----------
const hashPassword = (password, salt) =>
  crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const DUMMY_SALT = crypto.randomBytes(16).toString('hex');

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  q.addSession.run(sha256(token), userId, Date.now() + SESSION_DAYS * 864e5);
  return token;
}
function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function userFromCookie(header) {
  const token = parseCookies(header)[COOKIE];
  if (!token) return null;
  const s = q.getSession.get(sha256(token));
  if (!s || s.expires_at < Date.now()) return null;
  return q.userById.get(s.user_id) || null;
}
function setCookie(req, res, token, maxAgeSec) {
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`);
}
function requireUser(req, res, next) {
  const u = userFromCookie(req.headers.cookie);
  if (!u) return res.status(401).json({ error: '로그인이 필요해요.' });
  req.user = u;
  next();
}

// 로그인/가입 시도 횟수 제한 (IP당 15분에 20번)
const attempts = new Map();
function tooMany(ip) {
  const now = Date.now();
  const a = (attempts.get(ip) || []).filter(t => now - t < 15 * 60e3);
  a.push(now);
  attempts.set(ip, a);
  return a.length > 20;
}
setInterval(() => attempts.clear(), 60 * 60e3).unref();

// ---------- HTTP ----------
const app = express();
app.set('trust proxy', 1); // Render, Railway 같은 호스팅의 HTTPS 프록시 뒤에서 동작
app.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); next(); });
app.use(express.static(path.join(__dirname, 'public')));
app.use('/avatars', express.static(AVATAR_DIR, { maxAge: '30d', immutable: true, fallthrough: false }));

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
const cleanNick = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 20);
const json = express.json({ limit: '10kb' });

app.post('/api/signup', json, (req, res) => {
  if (tooMany(req.ip)) return res.status(429).json({ error: '시도가 너무 많아요. 잠시 후 다시 해 주세요.' });
  const { username, password } = req.body || {};
  const nickname = cleanNick(req.body?.nickname);
  if (!USERNAME_RE.test(username || '')) return res.status(400).json({ error: '아이디는 영문, 숫자, _ 로 3~20자예요.' });
  if (typeof password !== 'string' || password.length < 8 || password.length > 100)
    return res.status(400).json({ error: '비밀번호는 8자 이상이어야 해요.' });
  if (!nickname) return res.status(400).json({ error: '닉네임을 입력해 주세요.' });
  if (q.userByName.get(username)) return res.status(409).json({ error: '이미 사용 중인 아이디예요.' });
  const salt = crypto.randomBytes(16).toString('hex');
  const r = q.addUser.run(username, nickname, hashPassword(password, salt), salt, Date.now());
  const id = Number(r.lastInsertRowid);
  // 새 회원은 지금까지의 공개 채널 메시지를 읽은 것으로 시작
  for (const c of q.publicChannels.all()) {
    const last = q.lastMsgId.get(c.id).id;
    if (last) q.setRead.run(c.id, id, last);
  }
  setCookie(req, res, createSession(id), SESSION_DAYS * 86400);
  io.emit('users', q.allUsers.all());
  res.json({ user: q.userById.get(id) });
});

app.post('/api/login', json, (req, res) => {
  if (tooMany(req.ip)) return res.status(429).json({ error: '시도가 너무 많아요. 잠시 후 다시 해 주세요.' });
  const { username, password } = req.body || {};
  const u = typeof username === 'string' ? q.userByName.get(username) : null;
  const pw = typeof password === 'string' ? password : '';
  // 없는 아이디여도 같은 시간이 걸리도록 해시를 계산합니다.
  const hash = hashPassword(pw, u ? u.salt : DUMMY_SALT);
  if (!u || !crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(u.pass_hash, 'hex')))
    return res.status(401).json({ error: '아이디 또는 비밀번호가 맞지 않아요.' });
  setCookie(req, res, createSession(u.id), SESSION_DAYS * 86400);
  res.json({ user: q.userById.get(u.id) });
});

app.post('/api/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) {
    q.delSession.run(sha256(token));
    io.in('sess:' + sha256(token)).disconnectSockets(true);
  }
  setCookie(req, res, '', 0);
  res.json({ ok: true });
});

app.get('/api/me', requireUser, (req, res) => res.json({ user: req.user }));

// 닉네임 변경
app.patch('/api/profile', json, requireUser, (req, res) => {
  const nickname = cleanNick(req.body?.nickname);
  if (!nickname) return res.status(400).json({ error: '닉네임을 입력해 주세요.' });
  q.setNick.run(nickname, req.user.id);
  io.emit('users', q.allUsers.all());
  broadcastOnline();
  res.json({ user: q.userById.get(req.user.id) });
});

// 프로필 사진: 브라우저에서 256x256 JPEG로 줄여서 보냅니다.
app.post('/api/avatar', express.json({ limit: '400kb' }), requireUser, (req, res) => {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.image || ''));
  if (!m) return res.status(400).json({ error: '사진 형식이 올바르지 않아요.' });
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > 250 * 1024 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff)
    return res.status(400).json({ error: '사진 형식이 올바르지 않아요.' });
  const file = `${req.user.id}-${crypto.randomBytes(6).toString('hex')}.jpg`;
  fs.writeFileSync(path.join(AVATAR_DIR, file), buf);
  if (req.user.avatar && /^[\w-]+\.jpg$/.test(req.user.avatar)) fs.rm(path.join(AVATAR_DIR, req.user.avatar), () => {});
  q.setAvatar.run(file, req.user.id);
  io.emit('users', q.allUsers.all());
  res.json({ user: q.userById.get(req.user.id) });
});

app.delete('/api/avatar', requireUser, (req, res) => {
  if (req.user.avatar && /^[\w-]+\.jpg$/.test(req.user.avatar)) fs.rm(path.join(AVATAR_DIR, req.user.avatar), () => {});
  q.setAvatar.run(null, req.user.id);
  io.emit('users', q.allUsers.all());
  res.json({ user: q.userById.get(req.user.id) });
});

// ---------- 실시간 (Socket.IO) ----------
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 16e3 });

io.use((socket, next) => {
  const u = userFromCookie(socket.request.headers.cookie);
  if (!u) return next(new Error('unauthorized'));
  socket.data.user = u;
  socket.data.sess = sha256(parseCookies(socket.request.headers.cookie)[COOKIE]);
  next();
});

// 접속자: 사용자별로 열린 창과 보고 있는 공개 채널
const online = new Map(); // userId -> { nickname, sockets: Map(socketId -> channelId|null) }
function broadcastOnline() {
  const list = [...online.entries()].map(([id, o]) => ({ id, channel: [...o.sockets.values()].at(-1) ?? null }));
  io.emit('online', list);
}
const sendDms = userId => io.to('user:' + userId).emit('dms', q.dmsOf.all(userId, userId));
const unreadMap = userId => Object.fromEntries(q.unread.all(userId, userId, userId).map(r => [r.id, r.n]));

io.on('connection', socket => {
  const uid = socket.data.user.id;
  socket.join('sess:' + socket.data.sess);
  socket.join('user:' + uid);
  if (!online.has(uid)) online.set(uid, { sockets: new Map() });
  online.get(uid).sockets.set(socket.id, null);
  socket.emit('users', q.allUsers.all());
  socket.emit('channels', q.publicChannels.all());
  socket.emit('dms', q.dmsOf.all(uid, uid));
  socket.emit('unread', unreadMap(uid));
  broadcastOnline();

  // 메시지 도배 방지: 3초에 6개
  let sent = [];
  const limited = () => {
    const now = Date.now();
    sent = sent.filter(t => now - t < 3000);
    if (sent.length >= 6) return true;
    sent.push(now);
    return false;
  };
  const cb = ack => (typeof ack === 'function' ? ack : () => {});

  socket.on('join', (channelId, ack) => {
    const ch = q.channelById.get(Number(channelId));
    if (!canAccess(uid, ch)) return cb(ack)({ error: '들어갈 수 없는 대화방이에요.' });
    for (const r of socket.rooms) if (r.startsWith('ch:')) socket.leave(r);
    socket.join('ch:' + ch.id);
    online.get(uid)?.sockets.set(socket.id, ch.type === 'public' ? ch.id : null);
    broadcastOnline();
    cb(ack)({ messages: q.history.all(ch.id).reverse(), reads: q.readsOf.all(ch.id) });
  });

  socket.on('message', (payload, ack) => {
    const text = String(payload?.text ?? '').trim().slice(0, 2000);
    const ch = q.channelById.get(Number(payload?.channelId));
    if (!text || !canAccess(uid, ch)) return cb(ack)({ error: '보낼 수 없는 메시지예요.' });
    if (limited()) return cb(ack)({ error: '너무 빨리 보내고 있어요. 잠시만요.' });
    const ts = Date.now();
    const id = Number(q.addMsg.run(ch.id, uid, text, ts).lastInsertRowid);
    q.setRead.run(ch.id, uid, id); // 내가 보낸 메시지는 읽은 것으로
    io.to('ch:' + ch.id).emit('message', { id, channel_id: ch.id, user_id: uid, text, ts });
    if (ch.type === 'public') io.emit('ping', { channelId: ch.id, userId: uid });
    else for (const { user_id } of q.members.all(ch.id)) {
      io.to('user:' + user_id).emit('ping', { channelId: ch.id, userId: uid });
      sendDms(user_id);
    }
    cb(ack)({ ok: true });
  });

  socket.on('read', payload => {
    const ch = q.channelById.get(Number(payload?.channelId));
    const lastId = Number(payload?.lastId);
    if (!canAccess(uid, ch) || !Number.isInteger(lastId) || lastId <= 0) return;
    const max = q.lastMsgId.get(ch.id).id || 0;
    const target = Math.min(lastId, max);
    const prev = q.getRead.get(ch.id, uid)?.last_read_id || 0;
    if (target <= prev) return;
    q.setRead.run(ch.id, uid, target);
    io.to('ch:' + ch.id).emit('read', { channelId: ch.id, userId: uid, lastId: target });
  });

  socket.on('delete', (id, ack) => {
    const m = q.msgById.get(Number(id));
    if (!m || m.user_id !== uid) return cb(ack)({ error: '내 메시지만 지울 수 있어요.' });
    q.delMsg.run(m.id);
    io.to('ch:' + m.channel_id).emit('deleted', m.id);
    cb(ack)({ ok: true });
  });

  socket.on('typing', channelId => {
    const id = Number(channelId);
    if (socket.rooms.has('ch:' + id)) socket.to('ch:' + id).emit('typing', { userId: uid, channelId: id });
  });

  socket.on('createChannel', (name, ack) => {
    const n = String(name ?? '').replace(/[#:]/g, '').replace(/\s+/g, '-').trim().slice(0, 24);
    if (!n) return cb(ack)({ error: '채널 이름을 입력해 주세요.' });
    const ex = q.publicByName.get(n);
    if (ex) return cb(ack)({ id: ex.id });
    if (q.publicChannels.all().length >= 50) return cb(ack)({ error: '채널은 50개까지 만들 수 있어요.' });
    const id = Number(q.addChannel.run(n, uid, Date.now(), 'public').lastInsertRowid);
    io.emit('channels', q.publicChannels.all());
    cb(ack)({ id });
  });

  // 1:1 대화 열기 (없으면 만들기)
  socket.on('openDM', (otherId, ack) => {
    const other = q.userById.get(Number(otherId));
    if (!other || other.id === uid) return cb(ack)({ error: '대화할 수 없는 사람이에요.' });
    const [a, b] = [uid, other.id].sort((x, y) => x - y);
    const name = `dm:${a}:${b}`;
    let ch = db.prepare("SELECT id FROM channels WHERE name = ? AND type = 'dm'").get(name);
    if (!ch) {
      const id = Number(q.addChannel.run(name, uid, Date.now(), 'dm').lastInsertRowid);
      q.addMember.run(id, a); q.addMember.run(id, b);
      ch = { id };
    }
    sendDms(uid);
    cb(ack)({ id: ch.id });
  });

  socket.on('disconnect', () => {
    const o = online.get(uid);
    if (o) { o.sockets.delete(socket.id); if (!o.sockets.size) online.delete(uid); }
    broadcastOnline();
  });
});

server.listen(PORT, () => console.log(`채팅 서버 실행 중: http://localhost:${PORT}`));
