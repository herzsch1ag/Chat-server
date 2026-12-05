// 실시간 채팅 서버: 회원가입/로그인(아이디·비밀번호) + 채널 + 실시간 메시지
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
const SESSION_DAYS = 30;
const COOKIE = 'sid';

// ---------- 데이터베이스 ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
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
`);
if (!db.prepare('SELECT 1 FROM channels LIMIT 1').get()) {
  db.prepare('INSERT INTO channels (name, created_by, created_at) VALUES (?, NULL, ?)').run('일반', Date.now());
}

const q = {
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  userById: db.prepare('SELECT id, username, nickname FROM users WHERE id = ?'),
  addUser: db.prepare('INSERT INTO users (username, nickname, pass_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)'),
  addSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  getSession: db.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?'),
  delSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
  channels: db.prepare('SELECT id, name, created_by FROM channels ORDER BY id'),
  channelById: db.prepare('SELECT id, name FROM channels WHERE id = ?'),
  channelByName: db.prepare('SELECT id FROM channels WHERE name = ?'),
  addChannel: db.prepare('INSERT INTO channels (name, created_by, created_at) VALUES (?, ?, ?)'),
  history: db.prepare(`SELECT m.id, m.channel_id, m.user_id, m.text, m.ts, u.nickname
    FROM messages m JOIN users u ON u.id = m.user_id
    WHERE m.channel_id = ? ORDER BY m.id DESC LIMIT 200`),
  addMsg: db.prepare('INSERT INTO messages (channel_id, user_id, text, ts) VALUES (?, ?, ?, ?)'),
  msgById: db.prepare('SELECT id, channel_id, user_id FROM messages WHERE id = ?'),
  delMsg: db.prepare('DELETE FROM messages WHERE id = ?'),
};
setInterval(() => q.purgeSessions.run(Date.now()), 60 * 60 * 1000).unref();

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
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
const cleanNick = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 20);

app.post('/api/signup', (req, res) => {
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
  setCookie(req, res, createSession(Number(r.lastInsertRowid)), SESSION_DAYS * 86400);
  res.json({ user: q.userById.get(r.lastInsertRowid) });
});

app.post('/api/login', (req, res) => {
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

app.get('/api/me', (req, res) => {
  const u = userFromCookie(req.headers.cookie);
  if (!u) return res.status(401).json({ error: 'not logged in' });
  res.json({ user: u });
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

// 접속자 목록: 사용자별로 열린 창 수와 보고 있는 채널
const online = new Map(); // userId -> { nickname, sockets: Map(socketId -> channelId) }
function broadcastOnline() {
  const list = [...online.entries()].map(([id, o]) => ({
    id, nickname: o.nickname, channel: [...o.sockets.values()].at(-1) ?? null,
  }));
  io.emit('online', list);
}
const channelList = () => q.channels.all();

io.on('connection', socket => {
  const u = socket.data.user;
  socket.join('sess:' + socket.data.sess);
  if (!online.has(u.id)) online.set(u.id, { nickname: u.nickname, sockets: new Map() });
  online.get(u.id).sockets.set(socket.id, null);
  socket.emit('channels', channelList());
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

  socket.on('join', (channelId, ack) => {
    const ch = q.channelById.get(Number(channelId));
    if (!ch) return typeof ack === 'function' && ack({ error: '없는 채널이에요.' });
    for (const r of socket.rooms) if (r.startsWith('ch:')) socket.leave(r);
    socket.join('ch:' + ch.id);
    online.get(u.id)?.sockets.set(socket.id, ch.id);
    broadcastOnline();
    if (typeof ack === 'function') ack({ messages: q.history.all(ch.id).reverse() });
  });

  socket.on('message', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const text = String(payload?.text ?? '').trim().slice(0, 2000);
    const ch = q.channelById.get(Number(payload?.channelId));
    if (!text || !ch) return reply({ error: '보낼 수 없는 메시지예요.' });
    if (limited()) return reply({ error: '너무 빨리 보내고 있어요. 잠시만요.' });
    const ts = Date.now();
    const r = q.addMsg.run(ch.id, u.id, text, ts);
    const msg = { id: Number(r.lastInsertRowid), channel_id: ch.id, user_id: u.id, nickname: u.nickname, text, ts };
    io.to('ch:' + ch.id).emit('message', msg);
    reply({ ok: true });
  });

  socket.on('delete', (id, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const m = q.msgById.get(Number(id));
    if (!m || m.user_id !== u.id) return reply({ error: '내 메시지만 지울 수 있어요.' });
    q.delMsg.run(m.id);
    io.to('ch:' + m.channel_id).emit('deleted', m.id);
    reply({ ok: true });
  });

  socket.on('typing', channelId => {
    const id = Number(channelId);
    if (socket.rooms.has('ch:' + id)) socket.to('ch:' + id).emit('typing', { userId: u.id, nickname: u.nickname });
  });

  socket.on('createChannel', (name, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const n = String(name ?? '').replace(/^#/, '').replace(/\s+/g, '-').trim().slice(0, 24);
    if (!n) return reply({ error: '채널 이름을 입력해 주세요.' });
    const ex = q.channelByName.get(n);
    if (ex) return reply({ id: ex.id });
    if (channelList().length >= 50) return reply({ error: '채널은 50개까지 만들 수 있어요.' });
    const r = q.addChannel.run(n, u.id, Date.now());
    io.emit('channels', channelList());
    reply({ id: Number(r.lastInsertRowid) });
  });

  socket.on('disconnect', () => {
    const o = online.get(u.id);
    if (o) { o.sockets.delete(socket.id); if (!o.sockets.size) online.delete(u.id); }
    broadcastOnline();
  });
});

server.listen(PORT, () => console.log(`채팅 서버 실행 중: http://localhost:${PORT}`));
