// 실시간 채팅 서버
// - 회원가입/로그인(아이디·비밀번호), 프로필 사진
// - 전체 채팅방, 그룹 채팅(멤버만), 1:1 대화
// - 실시간 메시지, 스티커, 읽음 표시, 안 읽은 메시지 수
// - 타임라인(전체 공개/일부 공개/나만 보기, 사진, 좋아요, 댓글): timeline.js
// - 관리자(ADMIN_USERNAMES): 모든 1:1 대화·비밀 채널 열람(읽기 전용), 메시지 삭제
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
// 관리자 아이디 (쉼표로 여러 명): 예) ADMIN_USERNAMES=myid,friend
const ADMINS = new Set((process.env.ADMIN_USERNAMES || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));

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
if (!hasCol('users', 'bio')) db.exec("ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT ''");
if (!hasCol('channels', 'title')) db.exec('ALTER TABLE channels ADD COLUMN title TEXT');
if (!hasCol('users', 'ko')) db.exec("ALTER TABLE users ADD COLUMN ko TEXT NOT NULL DEFAULT ''"); // 한국어 이름 (한 번 정해지면 닉네임을 바꿔도 그대로)
if (!hasCol('messages', 'kind')) db.exec("ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'");
// 처음 한 번만 '일반' 방을 만들어요. (관리자가 지우면 다시 생기지 않습니다)
db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
if (!db.prepare("SELECT 1 FROM meta WHERE key = 'seeded'").get()) {
  if (!db.prepare("SELECT 1 FROM channels WHERE type = 'public' LIMIT 1").get())
    db.prepare("INSERT INTO channels (name, created_by, created_at, type) VALUES (?, NULL, ?, 'public')").run('일반', Date.now());
  db.prepare("INSERT INTO meta (key, value) VALUES ('seeded', '1')").run();
}

// 이모티콘 목록: public/stickers/stickers.json (그림 파일은 같은 폴더)
let STICKERS = new Set();
try { STICKERS = new Set(JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'stickers', 'stickers.json'), 'utf8')).map(s => s.id)); }
catch { console.log('이모티콘 목록이 없습니다 (public/stickers/stickers.json)'); }
const LAST_TEXT = `(SELECT CASE kind WHEN 'sticker' THEN '(이모티콘)' ELSE text END FROM messages WHERE channel_id = c.id ORDER BY id DESC LIMIT 1)`;
const LAST_COLS = `(SELECT MAX(id) FROM messages WHERE channel_id = c.id) AS last_id, ${LAST_TEXT} AS last_text,
  (SELECT ts FROM messages WHERE channel_id = c.id ORDER BY id DESC LIMIT 1) AS last_ts`;
const q = {
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  userById: db.prepare('SELECT id, username, nickname, avatar, bio FROM users WHERE id = ?'),
  allUsers: db.prepare('SELECT id, nickname, avatar, bio FROM users ORDER BY nickname'),
  allUsersAdmin: db.prepare('SELECT id, username, nickname, avatar, bio, ko FROM users ORDER BY nickname'), // 관리자에게만 아이디까지
  setKo: db.prepare('UPDATE users SET ko = ? WHERE id = ?'),
  setBio: db.prepare('UPDATE users SET bio = ? WHERE id = ?'),
  addUser: db.prepare('INSERT INTO users (username, nickname, pass_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)'),
  setNick: db.prepare('UPDATE users SET nickname = ? WHERE id = ?'),
  setAvatar: db.prepare('UPDATE users SET avatar = ? WHERE id = ?'),
  addSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  getSession: db.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?'),
  delSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
  publicChannels: db.prepare("SELECT id FROM channels WHERE type = 'public'"),
  visibleChannels: db.prepare(`SELECT id, COALESCE(title, name) AS name, type, created_by, ${LAST_COLS} FROM channels c
    WHERE type = 'public' OR (type = 'private' AND id IN (SELECT channel_id FROM channel_members WHERE user_id = ?))
    ORDER BY id`),
  allGroupChannels: db.prepare(`SELECT id, COALESCE(title, name) AS name, type, created_by, ${LAST_COLS} FROM channels c WHERE type IN ('public', 'private') ORDER BY id`),
  groupCount: db.prepare("SELECT COUNT(*) AS n FROM channels WHERE type IN ('public', 'private')"),
  channelById: db.prepare('SELECT id, name, type FROM channels WHERE id = ?'),
  channelFull: db.prepare('SELECT id, COALESCE(title, name) AS name, type, created_by FROM channels WHERE id = ?'),
  delChannel: db.prepare('DELETE FROM channels WHERE id = ?'),
  addGroup: db.prepare("INSERT INTO channels (name, title, created_by, created_at, type) VALUES (?, ?, ?, ?, 'private')"),
  dmByName: db.prepare("SELECT id FROM channels WHERE name = ? AND type = 'dm'"),
  addChannel: db.prepare('INSERT INTO channels (name, created_by, created_at, type) VALUES (?, ?, ?, ?)'),
  isMember: db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?'),
  addMember: db.prepare('INSERT OR IGNORE INTO channel_members (channel_id, user_id) VALUES (?, ?)'),
  delMember: db.prepare('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?'),
  members: db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ?'),
  dmsOf: db.prepare(`SELECT c.id, m2.user_id AS other,
      ${LAST_COLS}
    FROM channels c
    JOIN channel_members m1 ON m1.channel_id = c.id AND m1.user_id = ?
    JOIN channel_members m2 ON m2.channel_id = c.id AND m2.user_id != ?
    WHERE c.type = 'dm'
    ORDER BY last_id IS NULL, last_id DESC`),
  allDms: db.prepare(`SELECT c.id, MIN(m.user_id) AS a, MAX(m.user_id) AS b,
      ${LAST_COLS}
    FROM channels c JOIN channel_members m ON m.channel_id = c.id
    WHERE c.type = 'dm' GROUP BY c.id
    ORDER BY last_id IS NULL, last_id DESC`),
  unread: db.prepare(`SELECT c.id,
      (SELECT COUNT(*) FROM messages m WHERE m.channel_id = c.id AND m.user_id != ?
        AND m.id > COALESCE((SELECT last_read_id FROM reads r WHERE r.channel_id = c.id AND r.user_id = ?), 0)) AS n
    FROM channels c
    WHERE c.type = 'public' OR c.id IN (SELECT channel_id FROM channel_members WHERE user_id = ?)`),
  history: db.prepare(`SELECT id, channel_id, user_id, kind, text, ts FROM messages
    WHERE channel_id = ? ORDER BY id DESC LIMIT 200`),
  lastMsgId: db.prepare('SELECT MAX(id) AS id FROM messages WHERE channel_id = ?'),
  addMsg: db.prepare('INSERT INTO messages (channel_id, user_id, kind, text, ts) VALUES (?, ?, ?, ?, ?)'),
  msgById: db.prepare('SELECT id, channel_id, user_id FROM messages WHERE id = ?'),
  delMsg: db.prepare('DELETE FROM messages WHERE id = ?'),
  readsOf: db.prepare('SELECT user_id, last_read_id FROM reads WHERE channel_id = ?'),
  getRead: db.prepare('SELECT last_read_id FROM reads WHERE channel_id = ? AND user_id = ?'),
  setRead: db.prepare(`INSERT INTO reads (channel_id, user_id, last_read_id) VALUES (?, ?, ?)
    ON CONFLICT(channel_id, user_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)`),
};
setInterval(() => q.purgeSessions.run(Date.now()), 60 * 60 * 1000).unref();

const isAdmin = u => !!u && ADMINS.has(String(u.username).toLowerCase());
// 회원 목록: 일반 회원에게는 아이디를 빼고, 관리자에게만 아이디까지 보내요
// 한국어 이름: ko-names.json (관리자가 정해 둔 이름, 닉네임으로 맞춰요)
// 글자(문자·숫자)만 비교해요: 띄어쓰기·하트·기호·전각/반각 차이는 무시 (예: "♡ める ♡" = "♥める♥", "静間 芥" = "静間芥")
const nickKey = n => {
  const t = String(n).normalize('NFKC').toLowerCase();
  return t.replace(/[^\p{L}\p{N}]/gu, '') || t.replace(/\s+/g, ''); // 기호만 있는 닉네임이면 기호로 비교
};
let KO_NAMES = new Map(), KO_IDS = {};
try {
  const f = JSON.parse(fs.readFileSync(path.join(__dirname, 'ko-names.json'), 'utf8'));
  KO_NAMES = new Map(Object.entries(f.names || {}).map(([n, ko]) => [nickKey(n), ko]));
  KO_IDS = f.ids || {}; // 아이디로 맞추는 목록 (아이디는 sha256 으로만 적어 둬요)
} catch { console.log('한국어 이름 목록이 없습니다 (ko-names.json)'); }
const idHash = username => crypto.createHash('sha256').update(String(username).trim().toLowerCase()).digest('hex');
const koOf = (nickname, username) => KO_IDS[idHash(username)] || KO_NAMES.get(nickKey(nickname)) || '';
// 목록에 있는 닉네임과 맞는 사람에게 한국어 이름을 계정에 저장해 둬요.
// 저장된 뒤에는 닉네임을 바꿔도 한국어 이름이 그대로 남아요. (목록에서 이름을 고치면 그 닉네임인 사람은 새 이름으로 바뀌어요)
function syncKo(rows) {
  for (const u of rows) {
    const ko = koOf(u.nickname, u.username);
    if (ko && ko !== u.ko) { q.setKo.run(ko, u.id); u.ko = ko; }
  }
  return rows;
}
function userList(admin) {
  return syncKo(q.allUsersAdmin.all()).map(({ username, ko, ...u }) => ({ ...u, ...(ko && { ko }), ...(admin && { username }) }));
}
function sendUsers() {
  io.except('admins').emit('users', userList(false));
  io.to('admins').emit('users', userList(true));
}
const withRole = u => u && { ...u, isAdmin: isAdmin(u) };
// 누가 어떤 대화방을 읽고/쓸 수 있는지
function access(u, ch) {
  if (!ch || !u) return { read: false, write: false };
  const write = ch.type === 'public' || !!q.isMember.get(ch.id, u.id);
  return { read: write || isAdmin(u), write };
}
function channelsFor(u) {
  const rows = isAdmin(u) ? q.allGroupChannels.all() : q.visibleChannels.all(u.id);
  return rows.map(c => (c.type === 'private' ? { ...c, members: q.members.all(c.id).map(r => r.user_id) } : c));
}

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
  if (!u) return res.status(401).json({ error: '로그인이 필요합니다.' });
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
// 화면 파일 버전: 바뀌면 휴대폰에 저장된 옛 화면 대신 새 화면을 받아요
const PUB = path.join(__dirname, 'public');
const BUILD = crypto.createHash('sha1').update(['app.js', 'timeline.js', 'style.css', 'index.html', 'stickers/stickers.json']
  .map(f => { try { return fs.readFileSync(path.join(PUB, f)); } catch { return ''; } }).join('|')).digest('hex').slice(0, 10);
const INDEX = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8')
  .replace(/(href="\/style\.css|src="\/app\.js|src="\/timeline\.js)"/g, `$1?v=${BUILD}"`)
  .replace('<head>', `<head>\n<meta name="linc-build" content="${BUILD}">`);
const sendIndex = (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.type('html').send(INDEX); };
app.get(['/', '/index.html'], sendIndex);
app.use(express.static(PUB, {
  setHeaders(res, file) { if (/\.(js|css|json|html)$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); },
}));
app.get('/api/build', (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ build: BUILD }); });
app.use('/avatars', express.static(AVATAR_DIR, { maxAge: '30d', immutable: true, fallthrough: false }));

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
const cleanNick = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 20);
const json = express.json({ limit: '10kb' });

// 가입 받기 켜기/끄기 (관리자가 화면에서 바꿔요. 서버를 다시 켜도 그대로 유지돼요)
const signupOpen = () => db.prepare("SELECT value FROM meta WHERE key = 'signup_closed'").get()?.value !== '1';
app.get('/api/config', (req, res) => res.json({ signupOpen: signupOpen() }));
app.post('/api/admin/signup', json, requireUser, (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: '관리자만 바꿀 수 있습니다.' });
  const open = !!req.body?.open;
  db.prepare("INSERT INTO meta (key, value) VALUES ('signup_closed', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(open ? '0' : '1');
  io.to('admins').emit('config', { signupOpen: open });
  res.json({ signupOpen: open });
});

app.post('/api/signup', json, (req, res) => {
  if (!signupOpen()) return res.status(403).json({ error: '지금은 가입 신청 기간이 아닙니다. 일상 2일 차부터 회원가입이 가능합니다.' });
  if (tooMany(req.ip)) return res.status(429).json({ error: '시도가 너무 많습니다. 잠시 후 다시 해 주세요.' });
  const { username, password } = req.body || {};
  const nickname = cleanNick(req.body?.nickname);
  if (!USERNAME_RE.test(username || '')) return res.status(400).json({ error: '아이디는 영문, 숫자, _ 로 3~20자입니다.' });
  if (typeof password !== 'string' || password.length < 8 || password.length > 100)
    return res.status(400).json({ error: '비밀번호는 8자 이상이어야 합니다.' });
  if (!nickname) return res.status(400).json({ error: '닉네임을 입력해 주세요.' });
  if (q.userByName.get(username)) return res.status(409).json({ error: '이미 사용 중인 아이디입니다.' });
  const salt = crypto.randomBytes(16).toString('hex');
  const r = q.addUser.run(username, nickname, hashPassword(password, salt), salt, Date.now());
  const id = Number(r.lastInsertRowid);
  // 새 회원은 지금까지의 공개 채널 메시지를 읽은 것으로 시작
  for (const c of q.publicChannels.all()) {
    const last = q.lastMsgId.get(c.id).id;
    if (last) q.setRead.run(c.id, id, last);
  }
  setCookie(req, res, createSession(id), SESSION_DAYS * 86400);
  sendUsers();
  res.json({ user: withRole(q.userById.get(id)) });
});

app.post('/api/login', json, (req, res) => {
  if (tooMany(req.ip)) return res.status(429).json({ error: '시도가 너무 많습니다. 잠시 후 다시 해 주세요.' });
  const { username, password } = req.body || {};
  const u = typeof username === 'string' ? q.userByName.get(username) : null;
  const pw = typeof password === 'string' ? password : '';
  // 없는 아이디여도 같은 시간이 걸리도록 해시를 계산합니다.
  const hash = hashPassword(pw, u ? u.salt : DUMMY_SALT);
  if (!u || !crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(u.pass_hash, 'hex')))
    return res.status(401).json({ error: '아이디 또는 비밀번호가 맞지 않습니다.' });
  setCookie(req, res, createSession(u.id), SESSION_DAYS * 86400);
  res.json({ user: withRole(q.userById.get(u.id)) });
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

app.get('/api/me', requireUser, (req, res) => res.json({ user: withRole(req.user) }));

// 닉네임 변경
app.patch('/api/profile', json, requireUser, (req, res) => {
  const nickname = cleanNick(req.body?.nickname);
  if (!nickname) return res.status(400).json({ error: '닉네임을 입력해 주세요.' });
  q.setNick.run(nickname, req.user.id);
  if (typeof req.body?.bio === 'string') q.setBio.run(req.body.bio.replace(/\s+/g, ' ').trim().slice(0, 60), req.user.id);
  sendUsers();
  res.json({ user: withRole(q.userById.get(req.user.id)) });
});

// 프로필 사진: 브라우저에서 256x256 JPEG로 줄여서 보냅니다.
app.post('/api/avatar', express.json({ limit: '800kb' }), requireUser, (req, res) => {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.image || ''));
  if (!m) return res.status(400).json({ error: '사진 형식이 올바르지 않습니다.' });
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > 560 * 1024 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff)
    return res.status(400).json({ error: '사진 형식이 올바르지 않습니다.' });
  const file = `${req.user.id}-${crypto.randomBytes(6).toString('hex')}.jpg`;
  fs.writeFileSync(path.join(AVATAR_DIR, file), buf);
  if (req.user.avatar && /^[\w-]+\.jpg$/.test(req.user.avatar)) fs.rm(path.join(AVATAR_DIR, req.user.avatar), () => {});
  q.setAvatar.run(file, req.user.id);
  sendUsers();
  res.json({ user: withRole(q.userById.get(req.user.id)) });
});

app.delete('/api/avatar', requireUser, (req, res) => {
  if (req.user.avatar && /^[\w-]+\.jpg$/.test(req.user.avatar)) fs.rm(path.join(AVATAR_DIR, req.user.avatar), () => {});
  q.setAvatar.run(null, req.user.id);
  sendUsers();
  res.json({ user: withRole(q.userById.get(req.user.id)) });
});

// 회원 탈퇴: 비밀번호를 한 번 더 확인하고, 이 사람의 모든 기록을 지웁니다.
// - 메시지·글·댓글·좋아요·사진, 1:1 대화방(상대 메시지 포함)이 사라집니다.
// - 내가 만든 그룹은 남은 멤버 중 가장 먼저 들어온 사람에게 넘기고, 남은 사람이 없으면 지워요.
const delQ = {
  myGroups: db.prepare("SELECT id, type FROM channels WHERE created_by = ? AND type IN ('public', 'private')"),
  firstOther: db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ? AND user_id != ? ORDER BY rowid LIMIT 1'),
  setOwner: db.prepare('UPDATE channels SET created_by = ? WHERE id = ?'),
  myDms: db.prepare("SELECT c.id FROM channels c JOIN channel_members m ON m.channel_id = c.id AND m.user_id = ? WHERE c.type = 'dm'"),
  dmMembers: db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ?'),
  delUser: db.prepare('DELETE FROM users WHERE id = ?'),
};
function deleteAccount(uid, kickedBy = null) {
  const full = q.userByName.get(q.userById.get(uid).username);
  const touched = new Set(); // 1:1 목록을 새로 받아야 할 사람
  const goneDms = [];
  const images = db.prepare('SELECT image FROM posts WHERE user_id = ? AND image IS NOT NULL').all(uid).map(r => r.image);
  db.exec('BEGIN');
  try {
    for (const g of delQ.myGroups.all(uid)) {
      const next = g.type === 'private' ? delQ.firstOther.get(g.id, uid) : null;
      if (next) delQ.setOwner.run(next.user_id, g.id); else q.delChannel.run(g.id);
    }
    for (const d of delQ.myDms.all(uid)) {
      for (const m of delQ.dmMembers.all(d.id)) if (m.user_id !== uid) touched.add(m.user_id);
      goneDms.push(d.id);
      q.delChannel.run(d.id);
    }
    delQ.delUser.run(uid); // 세션·메시지·멤버·읽음·글·댓글·좋아요도 함께 지워집니다
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const okFile = f => f && /^[\w-]+\.jpg$/.test(f);
  if (okFile(full.avatar)) fs.rm(path.join(AVATAR_DIR, full.avatar), () => {});
  for (const f of images) if (okFile(f)) fs.rm(path.join(DATA_DIR, 'posts', f), () => {});
  if (kickedBy) io.to('user:' + uid).emit('kicked', { by: kickedBy });
  io.in('user:' + uid).disconnectSockets(true);
  online.delete(uid);
  sendUsers();
  io.emit('userGone', { userId: uid, dms: goneDms });
  sendChannelsToAll();
  for (const t of touched) sendDms(t);
  sendAllDms();
  broadcastOnline();
}
app.post('/api/account/delete', json, requireUser, (req, res) => {
  if (tooMany(req.ip)) return res.status(429).json({ error: '시도가 너무 많습니다. 잠시 후 다시 해 주세요.' });
  const full = q.userByName.get(req.user.username);
  const pw = typeof req.body?.password === 'string' ? req.body.password : '';
  const hash = hashPassword(pw, full.salt);
  if (!crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(full.pass_hash, 'hex')))
    return res.status(401).json({ error: '비밀번호가 맞지 않습니다.' });
  deleteAccount(full.id);
  setCookie(req, res, '', 0);
  res.json({ ok: true });
});
// 관리자 강퇴: 그 사람의 계정과 기록을 탈퇴와 똑같이 지워요. 관리자끼리는 강퇴할 수 없습니다.
app.post('/api/admin/kick', json, requireUser, (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: '관리자만 강퇴할 수 있습니다.' });
  const t = q.userById.get(Number(req.body?.userId));
  if (!t) return res.status(404).json({ error: '이미 없는 사람입니다.' });
  if (t.id === req.user.id || isAdmin(t)) return res.status(400).json({ error: '관리자는 강퇴할 수 없습니다.' });
  deleteAccount(t.id, req.user.nickname);
  res.json({ ok: true });
});

// ---------- 실시간 (Socket.IO) ----------
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 16e3 });

io.use((socket, next) => {
  const u = userFromCookie(socket.request.headers.cookie);
  if (!u) return next(new Error('unauthorized'));
  socket.data.uid = u.id;
  socket.data.sess = sha256(parseCookies(socket.request.headers.cookie)[COOKIE]);
  next();
});

// 접속자: 사용자별로 열린 창과 보고 있는 공개 채널
const online = new Map(); // userId -> Map(socketId -> 공개 채널 id | null)
function broadcastOnline() {
  io.emit('online', [...online.entries()].map(([id, s]) => ({ id, channel: [...s.values()].at(-1) ?? null })));
}
const sendChannels = uid => { const u = q.userById.get(uid); if (u) io.to('user:' + uid).emit('channels', channelsFor(u)); };
const sendChannelsToAll = () => { for (const uid of online.keys()) sendChannels(uid); };
const sendDms = uid => io.to('user:' + uid).emit('dms', q.dmsOf.all(uid, uid));
const sendAllDms = () => io.to('admins').emit('allDms', q.allDms.all());
const unreadMap = uid => Object.fromEntries(q.unread.all(uid, uid, uid).map(r => [r.id, r.n]));

// 메시지를 저장하고 받을 사람들에게 보냅니다.
function post(ch, uid, kind, text) {
  const ts = Date.now();
  const id = Number(q.addMsg.run(ch.id, uid, kind, text, ts).lastInsertRowid);
  q.setRead.run(ch.id, uid, id); // 내가 보낸 메시지는 읽은 것으로
  io.to('ch:' + ch.id).emit('message', { id, channel_id: ch.id, user_id: uid, kind, text, ts });
  // 목록에 보일 마지막 메시지 미리보기도 함께 보내요.
  const ping = { channelId: ch.id, userId: uid, id, ts, text: kind === 'sticker' ? '(이모티콘)' : text.slice(0, 80) };
  if (ch.type === 'public') io.emit('ping', ping);
  else {
    for (const { user_id } of q.members.all(ch.id)) io.to('user:' + user_id).emit('ping', ping);
    io.to('admins').emit('last', ping); // 관리자 목록의 미리보기만 새로 고침 (안 읽음 수는 늘리지 않습니다)
  }
  if (ch.type === 'dm') { for (const { user_id } of q.members.all(ch.id)) sendDms(user_id); sendAllDms(); }
}

io.on('connection', socket => {
  const uid = socket.data.uid;
  const user = () => q.userById.get(uid);
  socket.join('sess:' + socket.data.sess);
  socket.join('user:' + uid);
  if (isAdmin(user())) { socket.join('admins'); socket.emit('allDms', q.allDms.all()); socket.emit('config', { signupOpen: signupOpen() }); }
  if (!online.has(uid)) online.set(uid, new Map());
  online.get(uid).set(socket.id, null);
  socket.emit('users', userList(isAdmin(user())));
  socket.emit('channels', channelsFor(user()));
  socket.emit('dms', q.dmsOf.all(uid, uid));
  socket.emit('unread', unreadMap(uid));
  broadcastOnline();

  // 메시지 속도 제한: 관리자 요청으로 꺼 둠 (다시 켜려면 아래 숫자 20 을 쓰고 NO_LIMIT 을 false 로)
  const NO_LIMIT = true;
  let sent = [];
  const limited = () => {
    const now = Date.now();
    sent = sent.filter(t => now - t < 5000);
    if (NO_LIMIT) return false;
    if (sent.length >= 20) return true;
    sent.push(now);
    return false;
  };
  const cb = ack => (typeof ack === 'function' ? ack : () => {});

  socket.on('join', (channelId, ack) => {
    const ch = q.channelById.get(Number(channelId));
    const a = access(user(), ch);
    if (!a.read) return cb(ack)({ error: '들어갈 수 없는 대화방입니다.' });
    for (const r of socket.rooms) if (r.startsWith('ch:')) socket.leave(r);
    socket.join('ch:' + ch.id);
    online.get(uid)?.set(socket.id, ch.type === 'public' ? ch.id : null);
    broadcastOnline();
    cb(ack)({ messages: q.history.all(ch.id).reverse(), reads: q.readsOf.all(ch.id), readonly: !a.write });
  });

  socket.on('message', (payload, ack) => {
    const text = String(payload?.text ?? '').trim().slice(0, 2000);
    const ch = q.channelById.get(Number(payload?.channelId));
    if (!text || !access(user(), ch).write) return cb(ack)({ error: '이 대화방에는 메시지를 보낼 수 없습니다.' });
    if (limited()) return cb(ack)({ error: '너무 빨리 보내고 있습니다. 몇 초 뒤에 다시 보내 주세요. (쓴 글은 지워지지 않았습니다)' });
    post(ch, uid, 'text', text);
    cb(ack)({ ok: true });
  });

  socket.on('sticker', (payload, ack) => {
    const id = String(payload?.sticker ?? '');
    const ch = q.channelById.get(Number(payload?.channelId));
    if (!STICKERS.has(id) || !access(user(), ch).write) return cb(ack)({ error: '이모티콘을 보낼 수 없습니다.' });
    if (limited()) return cb(ack)({ error: '너무 빨리 보내고 있습니다. 몇 초 뒤에 다시 보내 주세요. (쓴 글은 지워지지 않았습니다)' });
    post(ch, uid, 'sticker', id);
    cb(ack)({ ok: true });
  });

  socket.on('read', payload => {
    const ch = q.channelById.get(Number(payload?.channelId));
    const lastId = Number(payload?.lastId);
    // 관리자가 남의 대화를 열람할 때는 '읽음'을 남기지 않습니다.
    if (!access(user(), ch).write || !Number.isInteger(lastId) || lastId <= 0) return;
    const target = Math.min(lastId, q.lastMsgId.get(ch.id).id || 0);
    const prev = q.getRead.get(ch.id, uid)?.last_read_id || 0;
    if (target <= prev) return;
    q.setRead.run(ch.id, uid, target);
    io.to('ch:' + ch.id).emit('read', { channelId: ch.id, userId: uid, lastId: target });
  });

  socket.on('delete', (id, ack) => {
    const m = q.msgById.get(Number(id));
    const u = user();
    if (!m) return cb(ack)({ error: '이미 지워진 메시지입니다.' });
    const mine = m.user_id === uid;
    if (!mine && !(isAdmin(u) && access(u, q.channelById.get(m.channel_id)).read))
      return cb(ack)({ error: '내 메시지만 지울 수 있습니다.' });
    q.delMsg.run(m.id);
    io.to('ch:' + m.channel_id).emit('deleted', m.id);
    cb(ack)({ ok: true });
  });

  socket.on('typing', channelId => {
    const id = Number(channelId);
    if (socket.rooms.has('ch:' + id) && access(user(), q.channelById.get(id)).write)
      socket.to('ch:' + id).emit('typing', { userId: uid, channelId: id });
  });

  // 그룹 채팅 만들기: { name, members: [userId...] }
  socket.on('createGroup', (payload, ack) => {
    const title = String(payload?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
    if (!title) return cb(ack)({ error: '그룹 이름을 입력해 주세요.' });
    if (payload?.everyone) {
      if (!isAdmin(user())) return cb(ack)({ error: '전체 채팅방은 관리자만 만들 수 있습니다.' });
      if (q.groupCount.get().n >= 300) return cb(ack)({ error: '채팅방을 더 만들 수 없습니다.' });
      const id = Number(db.prepare("INSERT INTO channels (name, title, created_by, created_at, type) VALUES (?, ?, NULL, ?, 'public')")
        .run('p:' + crypto.randomBytes(8).toString('hex'), title, Date.now()).lastInsertRowid);
      post({ id, type: 'public' }, uid, 'system', `${user().nickname} 님이 전체 채팅방을 만들었습니다.`);
      sendChannelsToAll();
      return cb(ack)({ id });
    }
    const ids = [...new Set((Array.isArray(payload?.members) ? payload.members : []).map(Number))]
      .filter(i => i !== uid && q.userById.get(i));
    if (!ids.length) return cb(ack)({ error: '함께할 친구를 한 명 이상 골라 주세요.' });
    if (q.groupCount.get().n >= 300) return cb(ack)({ error: '그룹 채팅을 더 만들 수 없습니다.' });
    const id = Number(q.addGroup.run('g:' + crypto.randomBytes(8).toString('hex'), title, uid, Date.now()).lastInsertRowid);
    q.addMember.run(id, uid);
    for (const i of ids) q.addMember.run(id, i);
    const names = ids.map(i => q.userById.get(i).nickname).join(', ');
    post({ id, type: 'private' }, uid, 'system', `${user().nickname} 님이 ${names} 님과 그룹 채팅을 만들었습니다.`);
    sendChannelsToAll();
    cb(ack)({ id });
  });

  // 그룹 채팅에 사람 초대: { channelId, userIds: [] }
  socket.on('invite', (payload, ack) => {
    const ch = q.channelById.get(Number(payload?.channelId));
    if (!ch || ch.type !== 'private' || !access(user(), ch).read) return cb(ack)({ error: '초대할 수 없는 그룹입니다.' });
    const ids = (Array.isArray(payload?.userIds) ? payload.userIds : []).map(Number).filter(i => q.userById.get(i));
    const added = ids.filter(i => !q.isMember.get(ch.id, i));
    if (!added.length) return cb(ack)({ error: '초대할 사람을 골라 주세요.' });
    for (const i of added) q.addMember.run(ch.id, i);
    const names = added.map(i => q.userById.get(i).nickname).join(', ');
    post(ch, uid, 'system', `${user().nickname} 님이 ${names} 님을 초대했습니다.`);
    sendChannelsToAll();
    cb(ack)({ ok: true });
  });

  // 그룹 채팅 삭제: 만든 사람 또는 관리자. 전체 채팅방(만든 사람 없음)은 지울 수 없습니다.
  socket.on('deleteGroup', (channelId, ack) => {
    const ch = q.channelFull.get(Number(channelId));
    const u = user();
    if (!ch || ch.type === 'dm') return cb(ack)({ error: '지울 수 없는 대화방입니다.' });
    if (ch.created_by == null && !isAdmin(u)) return cb(ack)({ error: '전체 채팅방은 관리자만 지울 수 있습니다.' });
    if (ch.created_by !== uid && !isAdmin(u)) return cb(ack)({ error: '그룹을 만든 사람이나 관리자만 지울 수 있습니다.' });
    const members = q.members.all(ch.id).map(r => r.user_id);
    const info = { channelId: ch.id, name: ch.name, by: u.nickname };
    io.to('ch:' + ch.id).emit('groupDeleted', info);
    for (const m of members) io.to('user:' + m).emit('groupDeleted', info);
    q.delChannel.run(ch.id); // 메시지·멤버·읽음 기록도 함께 지워집니다
    io.in('ch:' + ch.id).socketsLeave('ch:' + ch.id);
    sendChannelsToAll();
    cb(ack)({ ok: true });
  });

  // 그룹 채팅 나가기
  socket.on('leave', (channelId, ack) => {
    const ch = q.channelById.get(Number(channelId));
    if (!ch || ch.type !== 'private' || !q.isMember.get(ch.id, uid)) return cb(ack)({ error: '나갈 수 없는 그룹입니다.' });
    post(ch, uid, 'system', `${user().nickname} 님이 나갔습니다.`);
    q.delMember.run(ch.id, uid);
    socket.leave('ch:' + ch.id);
    sendChannelsToAll();
    cb(ack)({ ok: true });
  });

  // 1:1 대화 열기 (없으면 만들기)
  socket.on('openDM', (otherId, ack) => {
    const other = q.userById.get(Number(otherId));
    if (!other || other.id === uid) return cb(ack)({ error: '대화할 수 없는 사람입니다.' });
    const [a, b] = [uid, other.id].sort((x, y) => x - y);
    const name = `dm:${a}:${b}`;
    let ch = q.dmByName.get(name);
    if (!ch) {
      const id = Number(q.addChannel.run(name, uid, Date.now(), 'dm').lastInsertRowid);
      q.addMember.run(id, a); q.addMember.run(id, b);
      ch = { id };
      sendAllDms();
    }
    sendDms(uid);
    cb(ack)({ id: ch.id });
  });

  socket.on('disconnect', () => {
    const s = online.get(uid);
    if (s) { s.delete(socket.id); if (!s.size) online.delete(uid); }
    broadcastOnline();
  });
});

require('./timeline')({ app, io, db, json, requireUser, isAdmin, DATA_DIR, STICKERS });

server.listen(PORT, () => {
  console.log(`채팅 서버 실행 중: http://localhost:${PORT}`);
  console.log(ADMINS.size ? `관리자: ${[...ADMINS].join(', ')}` : '관리자 없음 (ADMIN_USERNAMES 변수로 지정할 수 있습니다)');
});
