{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#ff5a4e', '#2f80ed', '#f2994a', '#9b51e0', '#219653', '#eb5757', '#2d9cdb', '#bb6bd9', '#d4a20b', '#56677a'];
const colorOf = id => COLORS[Math.abs(Number(id) * 7919) % COLORS.length];
const fmtTime = ts => new Date(ts).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const fmtDay = ts => new Date(ts).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
const dayKey = ts => new Date(ts).toDateString();

let me = null, socket = null;
let users = {};          // id -> { id, nickname, avatar }
let channels = [];       // 공개 채널
let dms = [];            // [{ id, other, last_id, last_text }]
let cur = null, msgs = [], online = [], fresh = new Set();
let reads = new Map();   // 지금 대화방: userId -> 마지막으로 읽은 메시지 id
let unread = {};         // channelId -> 안 읽은 수
let myRead = {};         // channelId -> 내가 서버에 알린 마지막 읽음
const typers = new Map();

const nick = id => users[id]?.nickname || '알 수 없음';
const isOnline = id => online.some(o => o.id === id);
// 프로필 사진(있으면) 또는 이름 첫 글자 동그라미
function avatar(id, cls = 'av') {
  const u = users[id];
  if (u?.avatar) return `<span class="${cls} img" style="background-image:url('/avatars/${encodeURIComponent(u.avatar)}')" role="img" aria-label="${esc(nick(id))}"></span>`;
  return `<span class="${cls}" style="background:${colorOf(id)}">${esc(nick(id).slice(0, 1))}</span>`;
}
function curRoom() {
  const c = channels.find(c => c.id === cur);
  if (c) return { type: 'public', ...c };
  const d = dms.find(d => d.id === cur);
  return d ? { type: 'dm', ...d } : null;
}

// ---------- 로그인 / 회원가입 ----------
let mode = 'login';
function setMode(m) {
  mode = m;
  const signup = m === 'signup';
  $('tab-login').classList.toggle('on', !signup); $('tab-login').setAttribute('aria-selected', !signup);
  $('tab-signup').classList.toggle('on', signup); $('tab-signup').setAttribute('aria-selected', signup);
  $('nick-wrap').hidden = !signup; $('pw2-wrap').hidden = !signup;
  $('password').autocomplete = signup ? 'new-password' : 'current-password';
  $('authbtn').textContent = signup ? '가입하고 시작하기' : '로그인';
  $('autherr').textContent = '';
}
$('tab-login').onclick = () => setMode('login');
$('tab-signup').onclick = () => setMode('signup');

async function api(url, method, body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || '문제가 생겼어요. 다시 시도해 주세요.');
  return data;
}

$('authform').addEventListener('submit', async e => {
  e.preventDefault();
  const body = { username: $('username').value.trim(), password: $('password').value };
  if (mode === 'signup') {
    body.nickname = $('nickname').value.trim();
    if (!body.nickname) return ($('autherr').textContent = '닉네임을 입력해 주세요.');
    if (body.password !== $('password2').value) return ($('autherr').textContent = '비밀번호 확인이 일치하지 않아요.');
  }
  $('authbtn').disabled = true; $('autherr').textContent = '';
  try {
    const data = await api('/api/' + mode, 'POST', body);
    $('password').value = ''; $('password2').value = '';
    startChat(data.user);
  } catch (err) {
    $('autherr').textContent = err.message;
  } finally { $('authbtn').disabled = false; }
});

$('logout').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  socket?.disconnect(); socket = null; me = null; cur = null; started = false;
  $('app').hidden = true; $('auth').hidden = false; setMode('login'); $('username').focus();
};

// ---------- 채팅 ----------
const banner = t => { $('banner').textContent = t || ''; };

function startChat(user) {
  me = user; users[me.id] = me;
  $('auth').hidden = true; $('app').hidden = false;
  renderMe();
  socket = io();
  socket.on('connect', () => { banner(''); if (cur) join(cur); });
  socket.on('disconnect', reason => { if (reason !== 'io client disconnect') banner('연결이 끊겼어요. 다시 연결하는 중…'); });
  socket.on('connect_error', err => {
    if (err.message === 'unauthorized') { socket.disconnect(); $('logout').onclick(); }
    else banner('서버에 연결할 수 없어요. 다시 시도하는 중…');
  });
  socket.on('users', list => {
    users = Object.fromEntries(list.map(u => [u.id, u]));
    if (users[me.id]) me = { ...me, ...users[me.id] };
    renderMe(); renderSide(); renderHeader(); renderLog();
  });
  socket.on('channels', list => { channels = list; pickStart(); renderSide(); });
  socket.on('dms', list => { dms = list; pickStart(); renderSide(); renderHeader(); });
  socket.on('unread', map => { unread = map; if (cur) unread[cur] = 0; renderSide(); });
  socket.on('online', list => { online = list; renderSide(); renderHeader(); });
  socket.on('ping', p => {
    if (p.userId === me.id) return;
    if (p.channelId === cur && !document.hidden) return;
    unread[p.channelId] = (unread[p.channelId] || 0) + 1;
    renderSide();
  });
  socket.on('message', m => {
    if (m.channel_id !== cur) return;
    fresh.add(m.id); msgs.push(m); typers.delete(m.user_id);
    reads.set(m.user_id, Math.max(reads.get(m.user_id) || 0, m.id));
    renderLog(); renderTyping(); markRead();
  });
  socket.on('read', r => {
    if (r.channelId !== cur) return;
    reads.set(r.userId, Math.max(reads.get(r.userId) || 0, r.lastId));
    renderLog();
  });
  socket.on('deleted', id => { msgs = msgs.filter(m => m.id !== id); renderLog(); });
  socket.on('typing', t => {
    if (t.channelId !== cur) return;
    typers.set(t.userId, Date.now() + 4000); renderTyping();
  });
  $('msg').focus();
}

let started = false;
function pickStart() {
  if (started || !channels.length) return;
  started = true;
  const want = Number(location.hash.slice(1));
  join(channels.some(c => c.id === want) || dms.some(d => d.id === want) ? want : channels[0].id);
}

function join(id) {
  if (!id || !socket) return;
  cur = id; msgs = []; fresh.clear(); typers.clear(); reads = new Map();
  unread[id] = 0;
  renderSide(); renderHeader(); renderTyping();
  $('log').innerHTML = '<p class="empty">불러오는 중…</p>';
  history.replaceState(null, '', '#' + id);
  $('app').classList.remove('open');
  socket.emit('join', id, res => {
    if (res?.error) return banner(res.error);
    if (id !== cur) return;
    msgs = res.messages;
    reads = new Map(res.reads.map(r => [r.user_id, r.last_read_id]));
    renderLog(true); markRead();
  });
}

// 지금 보고 있는 대화방을 읽음으로 표시
function markRead() {
  if (!socket || !cur || document.hidden || !msgs.length) return;
  const last = msgs.at(-1).id;
  if ((myRead[cur] || 0) >= last) return;
  myRead[cur] = last;
  socket.emit('read', { channelId: cur, lastId: last });
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  markRead();
  if (cur) { unread[cur] = 0; renderSide(); }
});
window.addEventListener('focus', markRead);

function openDM(userId) {
  if (userId === me.id) return openProfile();
  socket.emit('openDM', userId, r => { if (r?.error) return banner(r.error); setTimeout(() => join(r.id), 30); });
}

// ---------- 그리기 ----------
const badge = id => unread[id] ? `<span class="badge">${unread[id] > 99 ? '99+' : unread[id]}</span>` : '';

function renderMe() {
  if (!me) return;
  $('my-av').innerHTML = avatar(me.id);
  $('my-nick').textContent = me.nickname; $('my-id').textContent = '@' + me.username;
}

function renderSide() {
  if (!me) return;
  $('chs').innerHTML = channels.map(c =>
    `<li><button data-ch="${c.id}" class="${c.id === cur ? 'on' : ''}"><span class="chav" style="background:${colorOf(c.id + 3)}">${esc(c.name.slice(0, 1))}</span><span class="chn">${esc(c.name)}</span>${badge(c.id)}</button></li>`).join('');
  $('dms').innerHTML = dms.map(d =>
    `<li><button data-ch="${d.id}" class="${d.id === cur ? 'on' : ''}"><span class="pwrap">${avatar(d.other, 'chav round')}${isOnline(d.other) ? '<i class="on-dot"></i>' : ''}</span>` +
    `<span class="chn2"><span class="chn">${esc(nick(d.other))}</span><small>${esc(d.last_text || '대화를 시작해 보세요')}</small></span>${badge(d.id)}</button></li>`).join('');
  $('dm-hint').hidden = dms.length > 0;
  const people = Object.values(users).sort((a, b) =>
    (b.id === me.id) - (a.id === me.id) || isOnline(b.id) - isOnline(a.id) || a.nickname.localeCompare(b.nickname, 'ko'));
  $('ppl-h').textContent = `친구 · 접속 ${online.length}명`;
  $('ppl').innerHTML = people.map(u => {
    const where = online.find(o => o.id === u.id);
    const ch = channels.find(c => c.id === where?.channel);
    const sub = u.id === me.id ? '나 · 눌러서 프로필 편집' : where ? (ch ? `#${ch.name}에 있어요` : '접속 중') : '';
    return `<li><button data-user="${u.id}" title="${u.id === me.id ? '내 프로필' : esc(u.nickname) + ' 님과 1:1 대화'}">` +
      `<span class="pwrap">${avatar(u.id, 'pav')}${where ? '<i class="on-dot"></i>' : ''}</span>` +
      `<span class="pn">${esc(u.nickname)}${sub ? `<small>${esc(sub)}</small>` : ''}</span></button></li>`;
  }).join('');
}

function renderHeader() {
  const r = curRoom();
  if (!r) return;
  if (r.type === 'dm') {
    $('head-av').innerHTML = avatar(r.other, 'hav');
    $('title').textContent = nick(r.other);
    $('sub').textContent = isOnline(r.other) ? '접속 중 · 1:1 대화' : '1:1 대화';
  } else {
    $('head-av').innerHTML = '';
    $('title').textContent = '# ' + r.name;
    $('sub').textContent = !r.created_by ? '모두가 함께 쓰는 기본 채널' : `${nick(r.created_by)} 님이 만든 채널`;
  }
}

// 내 메시지를 읽은 사람 수 (나 빼고)
function readCount(m) {
  let n = 0;
  for (const [uid, last] of reads) if (uid !== m.user_id && last >= m.id) n++;
  return n;
}

function renderLog(jump) {
  if (!me || !cur) return;
  const log = $('log');
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  const r = curRoom();
  if (!msgs.length) {
    log.innerHTML = `<div class="empty"><svg width="72" height="60" viewBox="0 0 72 60"><rect x="4" y="6" width="44" height="30" rx="12" fill="#ffffffaa"/><rect x="24" y="22" width="44" height="30" rx="12" fill="#06c755"/><circle cx="38" cy="37" r="2.4" fill="#fff"/><circle cx="46" cy="37" r="2.4" fill="#fff"/><circle cx="54" cy="37" r="2.4" fill="#fff"/></svg>` +
      (r?.type === 'dm' ? `${esc(nick(r.other))} 님과의 1:1 대화예요.<br>먼저 인사해 보세요!` : '아직 메시지가 없어요.<br>첫 인사를 남겨 보세요!') + '</div>';
    return;
  }
  const isDM = r?.type === 'dm';
  let html = '', lastDay = '', lastBy = null, lastTs = 0;
  for (const m of msgs) {
    const d = dayKey(m.ts);
    if (d !== lastDay) { html += `<div class="day">${esc(fmtDay(m.ts))}</div>`; lastDay = d; lastBy = null; }
    const mine = m.user_id === me.id, cont = m.user_id === lastBy && m.ts - lastTs < 5 * 60e3;
    const rc = mine ? readCount(m) : 0;
    html += `<div class="row${mine ? ' me' : ''}${cont ? '' : ' first'}${fresh.has(m.id) ? ' new' : ''}">` +
      (mine ? '' : `<button class="avbtn${cont ? ' gap' : ''}" data-user="${m.user_id}" tabindex="${cont ? -1 : 0}" aria-label="${esc(nick(m.user_id))} 님과 1:1 대화">${avatar(m.user_id)}</button>`) +
      `<div class="col">${!mine && !cont ? `<div class="who">${esc(nick(m.user_id))}</div>` : ''}` +
      `<div class="line"><div class="b">${esc(m.text)}</div><span class="meta">` +
      (rc ? `<span class="rd">${isDM ? '읽음' : '읽음 ' + rc}</span>` : '') +
      (mine ? `<button class="del" data-del="${m.id}" aria-label="메시지 삭제">삭제</button>` : '') +
      `<span class="t">${esc(fmtTime(m.ts))}</span></span>` +
      `</div></div></div>`;
    lastBy = m.user_id; lastTs = m.ts;
  }
  fresh.clear();
  log.innerHTML = html;
  if (jump || near || msgs.at(-1)?.user_id === me.id) log.scrollTop = log.scrollHeight;
}

function renderTyping() {
  const now = Date.now();
  for (const [k, until] of typers) if (until < now) typers.delete(k);
  const names = [...typers.keys()].map(nick);
  $('typing').textContent = names.length ? `${names.slice(0, 3).join(', ')} 님이 입력하고 있어요…` : '';
}
setInterval(renderTyping, 1500);

// ---------- 클릭 ----------
$('app').addEventListener('click', e => {
  const del = e.target.closest('[data-del]');
  if (del) return socket.emit('delete', Number(del.dataset.del), r => r?.error && banner(r.error));
  const ch = e.target.closest('[data-ch]');
  if (ch) return join(Number(ch.dataset.ch));
  const u = e.target.closest('[data-user]');
  if (u) return openDM(Number(u.dataset.user));
  if (e.target.closest('#log')) $('app').classList.remove('open');
});
$('menu').onclick = () => $('app').classList.toggle('open');
window.addEventListener('hashchange', () => {
  const id = Number(location.hash.slice(1));
  if (id && id !== cur && (channels.some(c => c.id === id) || dms.some(d => d.id === id))) join(id);
});

$('newch').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('chname').value.trim();
  if (!name || !socket) return;
  socket.emit('createChannel', name, r => {
    if (r?.error) return banner(r.error);
    $('chname').value = '';
    setTimeout(() => join(r.id), 50);
  });
});

// ---------- 메시지 입력 ----------
const msgEl = $('msg');
const grow = () => { msgEl.style.height = 'auto'; msgEl.style.height = Math.min(msgEl.scrollHeight, 140) + 'px'; $('send').disabled = !msgEl.value.trim(); };
let lastTyping = 0;
msgEl.addEventListener('input', () => {
  grow();
  if (msgEl.value && Date.now() - lastTyping > 2500 && socket) { lastTyping = Date.now(); socket.emit('typing', cur); }
});
msgEl.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); } });
$('form').addEventListener('submit', e => {
  e.preventDefault();
  const text = msgEl.value.trim();
  if (!text || !socket) return;
  $('send').disabled = true;
  socket.emit('message', { channelId: cur, text }, r => {
    if (r?.error) { banner(r.error); grow(); return; }
    msgEl.value = ''; lastTyping = 0; grow(); banner('');
  });
});

// ---------- 프로필 ----------
const dlg = $('profile');
function openProfile() {
  $('pf-av').innerHTML = avatar(me.id, 'big');
  $('pf-nick').value = me.nickname; $('pf-err').textContent = '';
  $('pf-remove').hidden = !me.avatar;
  dlg.showModal();
}
$('profile-open').onclick = openProfile;
$('pf-cancel').onclick = () => dlg.close();
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

// 고른 사진을 가운데 정사각형으로 잘라 256x256 JPEG로 줄입니다.
function toSquareJpeg(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(img.naturalWidth, img.naturalHeight);
      const c = document.createElement('canvas'); c.width = c.height = 256;
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, 256, 256);
      g.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, 256, 256);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이 파일은 사진으로 열 수 없어요.')); };
    img.src = url;
  });
}
$('pf-file').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  $('pf-err').textContent = '올리는 중…';
  try {
    const image = await toSquareJpeg(f);
    const d = await api('/api/avatar', 'POST', { image });
    me = { ...me, ...d.user }; users[me.id] = me;
    $('pf-av').innerHTML = avatar(me.id, 'big'); $('pf-remove').hidden = false; $('pf-err').textContent = '';
    renderMe();
  } catch (err) { $('pf-err').textContent = err.message; }
});
$('pf-remove').onclick = async () => {
  try {
    const d = await api('/api/avatar', 'DELETE');
    me = { ...me, ...d.user }; users[me.id] = me;
    $('pf-av').innerHTML = avatar(me.id, 'big'); $('pf-remove').hidden = true; renderMe();
  } catch (err) { $('pf-err').textContent = err.message; }
};
$('profile-form').addEventListener('submit', async e => {
  e.preventDefault();
  const nickname = $('pf-nick').value.trim();
  if (!nickname) return ($('pf-err').textContent = '닉네임을 입력해 주세요.');
  try {
    if (nickname !== me.nickname) {
      const d = await api('/api/profile', 'PATCH', { nickname });
      me = { ...me, ...d.user }; users[me.id] = me; renderMe();
    }
    dlg.close();
  } catch (err) { $('pf-err').textContent = err.message; }
});

// 시작: 이미 로그인되어 있으면 바로 채팅으로
fetch('/api/me').then(r => r.ok ? r.json() : null).then(d => {
  if (d?.user) startChat(d.user); else { $('auth').hidden = false; $('username').focus(); }
}).catch(() => { $('auth').hidden = false; });
}
