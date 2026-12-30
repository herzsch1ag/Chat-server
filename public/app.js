// 대화 화면 + 공통 기능(로그인, 프로필, 친구 고르기). 타임라인은 timeline.js
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#ff5a4e', '#2f80ed', '#f2994a', '#9b51e0', '#219653', '#eb5757', '#2d9cdb', '#bb6bd9', '#d4a20b', '#56677a'];
const colorOf = id => COLORS[Math.abs(Number(id) * 7919) % COLORS.length];
const fmtTime = ts => new Date(ts).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const fmtDay = ts => new Date(ts).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
const dayKey = ts => new Date(ts).toDateString();

let me = null, socket = null;
let users = {};          // id -> { id, nickname, avatar, bio }
let channels = [];       // 전체 채팅방 + 그룹 채팅 (그룹은 members 포함)
let dms = [];            // 내 1:1 대화 [{ id, other, last_text }]
let allDms = [];         // 관리자용: 모든 1:1 대화 [{ id, a, b, last_text }]
let cur = null, msgs = [], online = [], fresh = new Set(), readonly = false;
let reads = new Map();   // 지금 대화방: userId -> 마지막으로 읽은 메시지 id
let unread = {};         // channelId -> 안 읽은 수
let myRead = {};         // channelId -> 내가 서버에 알린 마지막 읽음
let stickers = [];       // 이모티콘 [{ id, label, file }]
let tab = 'chats';       // 'friends' | 'chats' | 'tl'
const lastOf = {};       // channelId -> { id, text, ts } 목록에 보일 마지막 메시지
const mobile = () => matchMedia('(max-width:760px)').matches;
// 지금 대화방이 실제로 화면에 보이는지 (휴대폰에서는 목록을 보고 있을 수 있습니다)
const roomVisible = () => view === 'chat' && tab !== 'tl' && !document.hidden && (!mobile() || $('app').classList.contains('inroom'));
let view = 'chat';       // 'chat' | 'tl'
const typers = new Map();


fetch('/stickers/stickers.json').then(r => r.json()).then(l => { stickers = l; renderStickers(); renderLog(); }).catch(() => {});
const nick = id => users[id]?.nickname || '알 수 없음';
const isOnline = id => online.some(o => o.id === id);
const known = id => channels.some(c => c.id === id) || dms.some(d => d.id === id) || allDms.some(d => d.id === id);
// 보던 방이 사라졌을 때: 전체 채팅방 → 다른 그룹 → 1:1 대화 → 아무것도 없으면 빈 화면
function goHome(skip, opts) {
  const home = channels.find(c => c.id !== skip && c.type === 'public' && !c.created_by)
    || channels.find(c => c.id !== skip) || dms.find(d => d.id !== skip);
  if (mobile()) $('app').classList.remove('inroom');
  if (home) join(home.id, { open: false, ...opts }); else showEmpty();
}
function showEmpty() {
  cur = null; msgs = [];
  $('title').textContent = '대화방이 없습니다'; $('sub').textContent = ''; $('head-av').innerHTML = ''; $('hmenu-btn').hidden = true; closeMenu();
  $('log').innerHTML = '<p class="empty">아직 대화방이 없습니다.<br>왼쪽에서 그룹 채팅을 만들거나, 친구 이름을 눌러 1:1 대화를 시작해 보세요.</p>';
  $('form').hidden = true;
  renderSide();
}
// 프로필 사진(있으면) 또는 이름 첫 글자 동그라미
function avatar(id, cls = 'av') {
  const u = users[id];
  if (u?.avatar) return `<span class="${cls} img" style="background-image:url('/avatars/${encodeURIComponent(u.avatar)}')" role="img" aria-label="${esc(nick(id))}"></span>`;
  return `<span class="${cls}" style="background:${colorOf(id)}">${esc(nick(id).slice(0, 1))}</span>`;
}
function curRoom() {
  const c = channels.find(c => c.id === cur);
  if (c) return { ...c };
  const d = dms.find(d => d.id === cur);
  if (d) return { type: 'dm', ...d };
  const a = allDms.find(d => d.id === cur);
  return a ? { type: 'admin-dm', ...a } : null;
}
const roomName = r => !r ? '' : r.type === 'dm' ? nick(r.other) : r.type === 'admin-dm' ? `${nick(r.a)} ↔ ${nick(r.b)}` : r.name;

async function api(url, method = 'GET', body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || '문제가 생겼습니다. 다시 시도해 주세요.');
  return data;
}

// 사진을 JPEG로 줄입니다. square=true면 가운데 정사각형으로 자르기
function toJpeg(file, { max = 256, square = false, quality = 0.86 } = {}) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const w = img.naturalWidth, h = img.naturalHeight;
      let sx = 0, sy = 0, sw = w, sh = h, cw, ch;
      if (square) { const s = Math.min(w, h); sx = (w - s) / 2; sy = (h - s) / 2; sw = sh = s; cw = ch = max; }
      else { const k = Math.min(1, max / Math.max(w, h)); cw = Math.round(w * k); ch = Math.round(h * k); }
      const c = document.createElement('canvas'); c.width = cw; c.height = ch;
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, cw, ch);
      g.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
      URL.revokeObjectURL(url);
      let out = c.toDataURL('image/jpeg', quality);
      if (out.length > 1.8e6) out = c.toDataURL('image/jpeg', 0.7);
      resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이 파일은 사진으로 열 수 없습니다.')); };
    img.src = url;
  });
}

// ---------- 로그인 / 회원가입 ----------
let mode = 'login';
let signupIsOpen = true;
// 가입을 막아 뒀으면 가입 탭에서 입력칸 대신 안내를 보여 줘요.
function applySignupState() {
  const signup = mode === 'signup', closed = signup && !signupIsOpen;
  $('signup-closed').hidden = !closed; $('authbtn').disabled = closed; $('authbtn').hidden = closed;
  for (const id of ['username', 'password', 'nickname', 'password2'])
    $(id).closest('label').hidden = closed || (!signup && (id === 'nickname' || id === 'password2'));
  if (closed) $('signup-note').hidden = true;
}
const loadConfig = () => fetch('/api/config').then(r => r.json()).then(c => { signupIsOpen = c.signupOpen; applySignupState(); }).catch(() => {});
function setMode(m) {
  mode = m;
  const signup = m === 'signup';
  $('tab-login').classList.toggle('on', !signup); $('tab-login').setAttribute('aria-selected', !signup);
  $('tab-signup').classList.toggle('on', signup); $('tab-signup').setAttribute('aria-selected', signup);
  $('nick-wrap').hidden = !signup; $('pw2-wrap').hidden = !signup; $('signup-note').hidden = !signup;
  applySignupState();
  $('password').autocomplete = signup ? 'new-password' : 'current-password';
  $('authbtn').textContent = signup ? '가입하고 시작하기' : '로그인';
  $('autherr').textContent = '';
}
$('tab-login').onclick = () => setMode('login');
$('tab-signup').onclick = () => { setMode('signup'); loadConfig(); };

$('authform').addEventListener('submit', async e => {
  e.preventDefault();
  const body = { username: $('username').value.trim(), password: $('password').value };
  if (mode === 'signup') {
    body.nickname = $('nickname').value.trim();
    if (!body.nickname) return ($('autherr').textContent = '닉네임을 입력해 주세요.');
    if (body.password !== $('password2').value) return ($('autherr').textContent = '비밀번호 확인이 일치하지 않습니다.');
  }
  $('authbtn').disabled = true; $('autherr').textContent = '';
  try {
    const data = await api('/api/' + mode, 'POST', body);
    $('password').value = ''; $('password2').value = '';
    startChat(data.user);
    if (mode === 'signup') { $('welcome-name').textContent = `${data.user.nickname} 님, 반갑습니다!`; $('welcome').showModal(); }
  } catch (err) {
    $('autherr').textContent = err.message;
  } finally { $('authbtn').disabled = mode === 'signup' && !signupIsOpen; }
});

$('logout').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  socket?.disconnect(); socket = null; me = null; cur = null; started = false; gotLists = 0; allDms = []; users = {};
  for (const k in lastOf) delete lastOf[k];
  $('signup-set').hidden = true;
  setView('chat'); setTab('chats'); $('app').classList.remove('inroom');
  $('app').hidden = true; $('auth').hidden = false; setMode('login'); loadConfig(); $('username').focus();
};

// ---------- 화면 전환 (대화 / 타임라인) ----------
function setView(v, userId) {
  view = v;
  $('chat-view').hidden = v !== 'chat'; $('tl-view').hidden = v !== 'tl';
  if (v === 'tl' && tab !== 'tl') markTab('tl');
  if (v === 'chat' && tab === 'tl') markTab('chats');
  if (v === 'tl') {
    $('tl-dot').hidden = true;
    history.replaceState(null, '', '#timeline');
    window.Timeline?.show(userId ?? null);
  } else {
    if (cur) history.replaceState(null, '', '#' + cur);
    updateTitle();
  }
}
// 탭: 친구 / 대화 / 타임라인
function markTab(t) {
  tab = t; $('app').dataset.tab = t;
  document.querySelectorAll('.rail .tab').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
}
function setTab(t) {
  if (t === 'tl') { if (view !== 'tl' || tab !== 'tl') setView('tl'); else window.Timeline?.show(null); return; }
  markTab(t);
  if (view === 'tl') setView('chat');
  if (mobile()) $('app').classList.remove('inroom');
  if (!mobile() && cur) { markRead(); }
}
document.querySelector('.rail').addEventListener('click', e => {
  const b = e.target.closest('.tab');
  if (b) setTab(b.dataset.tab);
});
matchMedia('(max-width:760px)').addEventListener('change', () => { markRead(); renderSide(); });
function updateTitle() { if (view === 'chat') document.title = roomName(curRoom()) ? roomName(curRoom()) + ' · LINC' : 'LINC'; }

// ---------- 채팅 ----------
const banner = t => { $('banner').textContent = t || ''; };

function startChat(user) {
  me = user; users[me.id] = me;
  markTab('chats');
  $('auth').hidden = true; $('app').hidden = false;
  $('admin-sec').hidden = !me.isAdmin;
  $('signup-set').hidden = true; // 관리자는 서버에서 설정을 받으면 보여요
  renderMe();
  socket = io();
  socket.on('connect', () => { banner(''); if (cur) join(cur); checkBuild(); });
  socket.on('kicked', k => { kickedNote = `관리자(${k.by})가 계정을 강퇴했습니다.`; });
  socket.on('disconnect', reason => {
    if (kickedNote) { const n = kickedNote; kickedNote = ''; return $('logout').onclick().then(() => { $('autherr').textContent = n; }); }
    if (reason !== 'io client disconnect') banner('연결이 끊겼습니다. 다시 연결하는 중…');
  });
  socket.on('connect_error', err => {
    if (err.message === 'unauthorized') { socket.disconnect(); $('logout').onclick(); }
    else banner('서버에 연결할 수 없습니다. 다시 시도하는 중…');
  });
  socket.on('users', list => {
    users = Object.fromEntries(list.map(u => [u.id, u]));
    if (users[me.id]) me = { ...me, ...users[me.id] };
    renderMe(); renderSide(); renderHeader(); renderLog();
    window.Timeline?.refreshNames();
  });
  socket.on('channels', list => {
    channels = list; keepLast(list);
    // 그룹에서 나갔으면 전체 채팅방으로
    if (cur && started && !known(cur)) goHome(cur);
    pickStart(); renderSide(); renderHeader();
  });
  socket.on('dms', list => { dms = list; keepLast(list); pickStart(); renderSide(); renderHeader(); });
  socket.on('allDms', list => { allDms = list; keepLast(list); renderSide(); renderHeader(); });
  socket.on('groupDeleted', g => {
    delete unread[g.channelId];
    if (g.channelId === cur) {
      banner(`'${g.name}' 채팅방이 삭제되었습니다.`);
      goHome(g.channelId);
    }
  });
  // 누군가 탈퇴: 그 사람 메시지를 화면에서 빼고, 보고 있던 1:1 대화가 사라졌으면 전체 채팅방으로
  socket.on('userGone', g => {
    for (const id of g.dms || []) delete unread[id];
    if (cur && (g.dms || []).includes(cur)) {
      banner(`상대가 탈퇴해서 1:1 대화가 사라졌습니다.`);
      goHome(cur, { stay: view === 'tl' });
    } else if (cur) {
      msgs = msgs.filter(m => m.user_id !== g.userId); reads.delete(g.userId); renderLog();
    }
    if (view === 'tl') window.Timeline?.reload(g.userId);
  });
  socket.on('config', c => {
    if (!me?.isAdmin) return;
    $('signup-set').hidden = false; $('signup-open').checked = c.signupOpen;
    $('signup-state').textContent = c.signupOpen ? '켜짐 · 누구나 가입할 수 있습니다' : '꺼짐 · 새로 가입할 수 없습니다';
  });
  socket.on('last', p => {
    if (!lastOf[p.channelId] || lastOf[p.channelId].id < p.id) { lastOf[p.channelId] = { id: p.id, text: p.text, ts: p.ts }; renderSide(); }
  });
  socket.on('unread', map => { unread = map; if (cur) unread[cur] = 0; renderSide(); });
  socket.on('online', list => { online = list; renderSide(); renderHeader(); });
  socket.on('ping', p => {
    if (!lastOf[p.channelId] || lastOf[p.channelId].id < p.id) lastOf[p.channelId] = { id: p.id, text: p.text, ts: p.ts };
    if (p.userId !== me.id) alertNew(p);
    if (p.userId === me.id || (p.channelId === cur && roomVisible())) return renderSide();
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
  socket.on('feed', p => {
    if (view === 'tl') window.Timeline?.onFeed(p);
    else if (p.kind === 'new' && p.userId !== me.id) $('tl-dot').hidden = false;
  });
  if (location.hash === '#timeline') setView('tl');
  else $('msg').focus();
}

function keepLast(list) {
  // 서버가 보낸 목록이 가장 정확합니다 (지워진 메시지도 반영)
  for (const c of list) { if (c.last_id) lastOf[c.id] = { id: c.last_id, text: c.last_text, ts: c.last_ts }; else delete lastOf[c.id]; }
}
let started = false;
let kickedNote = '';
let gotLists = 0;
function pickStart() {
  if (started) return;
  const want = Number(location.hash.slice(1));
  if (known(want)) { started = true; return join(want, { stay: view === 'tl', open: true }); }
  if (++gotLists < 2) return; // 그룹 목록과 1:1 목록을 다 받은 뒤에 고르기
  started = true;
  goHome(null, { stay: view === 'tl' });
}

function join(id, { stay = false, open = true } = {}) {
  if (!id || !socket) return;
  cur = id; msgs = []; fresh.clear(); typers.clear(); reads = new Map();
  $('form').hidden = false;
  unread[id] = 0;
  if (!stay && view !== 'chat') setView('chat');
  if (open && !stay) $('app').classList.add('inroom');
  closeMenu(); closeStickers();
  renderSide(); renderHeader(); renderTyping();
  $('log').innerHTML = '<p class="empty">불러오는 중…</p>';
  if (view === 'chat') history.replaceState(null, '', '#' + id);
  socket.emit('join', id, res => {
    if (res?.error) return banner(res.error);
    if (id !== cur) return;
    msgs = res.messages;
    reads = new Map(res.reads.map(r => [r.user_id, r.last_read_id]));
    setReadonly(!!res.readonly);
    renderLog(true); markRead();
  });
}

// 관리자가 남의 대화를 열람할 때는 읽기 전용
function setReadonly(on) {
  readonly = on;
  $('msg').disabled = on; $('stk-btn').disabled = on;
  $('msg').placeholder = on ? '관리자 열람 중 · 읽기 전용' : '메시지 입력';
  grow();
}

// 지금 보고 있는 대화방을 읽음으로 표시
function markRead() {
  if (!socket || !cur || readonly || !roomVisible() || !msgs.length) return;
  if (unread[cur]) { unread[cur] = 0; renderSide(); }
  const last = msgs.at(-1).id;
  if ((myRead[cur] || 0) >= last) return;
  myRead[cur] = last;
  socket.emit('read', { channelId: cur, lastId: last });
}
document.addEventListener('visibilitychange', () => {
  if (roomVisible()) markRead();
});
window.addEventListener('focus', markRead);

function openDM(userId) {
  socket.emit('openDM', userId, r => { if (r?.error) return banner(r.error); setTimeout(() => join(r.id), 30); });
}

// ---------- 그리기 ----------
const badge = id => unread[id] ? `<span class="badge">${unread[id] > 99 ? '99+' : unread[id]}</span>` : '';

function renderMe() {
  if (!me) return;
  $('my-av').innerHTML = avatar(me.id, 'rav');
  $('me-av').innerHTML = avatar(me.id, 'meav');
  $('my-nick').textContent = me.nickname + (me.isAdmin ? ' · 관리자' : '');
  $('my-id').textContent = me.bio || '@' + me.username;
  $('me-row').dataset.user = me.id;
}

// 목록 시간: 오늘이면 시각, 어제면 '어제', 그 전이면 날짜
function fmtShort(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtTime(ts);
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return '어제';
  return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1}.${d.getDate()}` : `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
}
const PEOPLE_ICON = '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8.5" r="3.4" fill="#fff"/><circle cx="16.5" cy="9.5" r="2.6" fill="#fff" opacity=".85"/><path d="M2.8 19c.5-3.4 3-5.4 6.2-5.4s5.7 2 6.2 5.4zM15 14.2c2.9-.4 5.6 1.1 6.2 4.8h-4.4c-.2-1.9-.8-3.5-1.8-4.8z" fill="#fff"/></svg>';
function roomAvatar(c, cls = 'chav') {
  if (c.type === 'dm') return `<span class="pwrap">${avatar(c.other, cls + ' round')}${isOnline(c.other) ? '<i class="on-dot"></i>' : ''}</span>`;
  if (c.type === 'public' && !c.created_by) return `<span class="${cls}" style="background:#06c755">${PEOPLE_ICON}</span>`;
  return `<span class="${cls}" style="background:${colorOf(c.id + 5)}">${esc(c.name.slice(0, 1))}</span>`;
}
function chatItem(c, name, sub, extra = '') {
  const l = lastOf[c.id];
  return `<li><button data-ch="${c.id}" class="${c.id === cur ? 'on' : ''}">${roomAvatar(c)}` +
    `<span class="chn2"><span class="chn">${esc(name)}${extra}</span><small>${esc(l?.text || sub)}</small></span>` +
    `<span class="chr"><span class="ct">${esc(fmtShort(l?.ts))}</span>${badge(c.id)}</span></button></li>`;
}
function renderSide() {
  if (!me) return;
  // 대화 목록: 그룹 + 1:1을 최근 메시지 순으로
  const items = [...channels, ...dms.map(d => ({ type: 'dm', ...d }))]
    .sort((a, b) => (lastOf[b.id]?.id || 0) - (lastOf[a.id]?.id || 0) || a.id - b.id);
  $('chats').innerHTML = items.map(c => {
    if (c.type === 'dm') return chatItem(c, nick(c.other), '대화를 시작해 보세요');
    const grp = c.type === 'private', mine = !grp || c.members?.includes(me.id);
    return chatItem(c, c.name, grp ? '' : '모두 함께하는 채팅방',
      grp ? `<span class="cnt">${c.members?.length || 0}</span>${mine ? '' : '<span class="tag">열람</span>'}` : '');
  }).join('');
  $('chats-hint').hidden = items.length > 0;
  if (me.isAdmin) {
    $('alldms').innerHTML = allDms.map(d => {
      const l = lastOf[d.id];
      return `<li><button data-ch="${d.id}" class="${d.id === cur ? 'on' : ''}"><span class="pair">${avatar(d.a, 'chav round sm')}${avatar(d.b, 'chav round sm')}</span>` +
        `<span class="chn2"><span class="chn">${esc(nick(d.a))} ↔ ${esc(nick(d.b))}</span><small>${esc(l?.text || '아직 메시지 없음')}</small></span>` +
        `<span class="chr"><span class="ct">${esc(fmtShort(l?.ts))}</span></span></button></li>`;
    }).join('');
    $('alldms-hint').hidden = allDms.length > 0;
  }
  const total = Object.entries(unread).reduce((n, [k, v]) => {
    const id = Number(k);
    return n + (!known(id) || (id === cur && roomVisible()) ? 0 : v);
  }, 0);
  $('chats-badge').hidden = !total; $('chats-badge').textContent = total > 99 ? '99+' : total;
  // 친구 목록
  const people = Object.values(users).filter(u => u.id !== me.id).sort((a, b) =>
    isOnline(b.id) - isOnline(a.id) || a.nickname.localeCompare(b.nickname, 'ko'));
  const noKo = me.isAdmin ? people.filter(u => !u.ko).length : 0; // 관리자만: 한국어 이름이 아직 없는 친구 수
  $('ppl-h').textContent = `친구 ${people.length} · 접속 ${online.filter(o => o.id !== me.id).length}` + (me.isAdmin ? ` · 한국어 이름 없음 ${noKo}명` : '');
  $('ppl').innerHTML = people.map(u => {
    const on = isOnline(u.id);
    return `<li><button data-user="${u.id}" title="${esc(u.nickname)} 프로필">` +
      `<span class="pwrap">${avatar(u.id, 'pav')}${on ? '<i class="on-dot"></i>' : ''}</span>` +
      `<span class="pn">${esc(u.nickname)}${u.username ? `<em class="uid">@${esc(u.username)}${u.ko ? '' : '<b class="noko">한국어 이름 없음</b>'}</em>` : ''}</span>` +
      // 상태 메시지는 오른쪽 말풍선, 없으면 '접속 중' (한국어 이름은 목록에는 안 보여요, 프로필 카드에만)
      (u.bio ? `<span class="bub" title="${esc(u.bio)}"><span>${esc(u.bio)}</span></span>` : on ? '<span class="onl">접속 중</span>' : '') + `</button></li>`;
  }).join('') || '<li class="hint">아직 친구가 없습니다. 주소를 알려 주고 가입하라고 해 보세요!</li>';
}

function renderHeader() {
  const r = curRoom();
  if (!r) return;
  const items = [];
  $('head-av').innerHTML = r.type === 'admin-dm' ? `<span class="pair">${avatar(r.a, 'chav round sm')}${avatar(r.b, 'chav round sm')}</span>` : roomAvatar(r, 'hav');
  $('title').textContent = roomName(r);
  if (r.type === 'dm') {
    $('sub').textContent = isOnline(r.other) ? '접속 중' : '1:1 대화';
    items.push(['card', '프로필 보기'], ['tl', '타임라인 보기']);
  } else if (r.type === 'admin-dm') {
    $('sub').textContent = '관리자 열람 · 읽기 전용';
  } else if (r.type === 'private') {
    const member = r.members?.includes(me.id);
    $('sub').textContent = `멤버 ${r.members?.length || 0}명` + (member ? '' : ' · 관리자 열람');
    items.push(['members', '멤버 보기'], ['invite', '친구 초대']);
    if (member) items.push(['leave', '그룹 나가기']);
  } else {
    $('sub').textContent = r.created_by ? `${nick(r.created_by)} 님이 만든 채팅방` : '모두가 함께 있는 전체 채팅방';
  }
  // 삭제: 만든 사람 또는 관리자 (전체 채팅방은 관리자만)
  if ((r.type === 'private' || r.type === 'public') && ((r.created_by != null && r.created_by === me.id) || me.isAdmin))
    items.push(['delete', r.type === 'public' && !r.created_by ? '전체 채팅방 삭제' : '그룹 삭제', 'danger']);
  $('hmenu').innerHTML = items.map(([act, label, cls]) => `<button role="menuitem" data-hact="${act}" class="${cls || ''}">${esc(label)}</button>`).join('');
  $('hmenu-btn').hidden = !items.length;
  if (!items.length) closeMenu();
  updateTitle();
}
function closeMenu() { $('hmenu').hidden = true; $('hmenu-btn').setAttribute('aria-expanded', 'false'); }
$('hmenu-btn').onclick = e => {
  e.stopPropagation();
  const open = $('hmenu').hidden;
  $('hmenu').hidden = !open; $('hmenu-btn').setAttribute('aria-expanded', String(open));
  if (open) $('hmenu').querySelector('button')?.focus();
};
document.addEventListener('click', e => { if (!e.target.closest('.hmenu-wrap')) closeMenu(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('hmenu').hidden) { closeMenu(); $('hmenu-btn').focus(); } });
$('hmenu').addEventListener('click', e => {
  const b = e.target.closest('[data-hact]');
  if (!b) return;
  closeMenu();
  const r = curRoom(), act = b.dataset.hact;
  if (act === 'card') openCard(r.other);
  if (act === 'tl') setView('tl', r.other);
  if (act === 'members') openMembers();
  if (act === 'invite') openInvite();
  if (act === 'leave') leaveGroup();
  if (act === 'delete') deleteGroup();
});
$('signup-open').addEventListener('change', async e => {
  const open = e.target.checked;
  try { await api('/api/admin/signup', 'POST', { open }); }
  catch (err) { e.target.checked = !open; banner(err.message); }
});
$('rail-logout').onclick = () => { if (window.confirm('로그아웃하시겠습니까?')) $('logout').onclick(); };
$('back-list').onclick = () => { $('app').classList.remove('inroom'); closeStickers(); renderSide(); };

// 그룹 멤버 보기 (이름을 누르면 프로필)
function openMembers() {
  const r = curRoom();
  if (!r?.members) return;
  const ids = [...r.members].sort((a, b) => (b === r.created_by) - (a === r.created_by) || nick(a).localeCompare(nick(b), 'ko'));
  $('picker-h').textContent = `멤버 ${ids.length}명`;
  $('picker-name-wrap').hidden = true; $('picker-all-wrap').hidden = true; $('picker-list').hidden = false;
  $('picker-list').innerHTML = ids.map(id => `<li><button type="button" class="mem" data-mem="${id}">${avatar(id, 'pav')}<span>${esc(nick(id))}${id === me.id ? ' (나)' : ''}</span>${id === r.created_by ? '<span class="tag">방장</span>' : ''}</button></li>`).join('');
  $('picker-err').textContent = '';
  $('picker-ok').hidden = true; $('picker-cancel').textContent = '닫기';
  pickerSubmit = null;
  pk.showModal();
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
  const watched = r && r.type !== 'public';
  const notice = watched ? `<p class="watch">이 대화는 운영을 위해 관리자가 볼 수 있습니다.</p>` : '';
  if (!msgs.length) {
    log.innerHTML = notice + `<div class="empty">` +
      (r?.type === 'dm' ? `${esc(nick(r.other))} 님과의 1:1 대화입니다.` : '아직 메시지가 없습니다.') + '</div>';
    return;
  }
  const isDM = r?.type === 'dm' || r?.type === 'admin-dm';
  let html = notice, lastDay = '', lastBy = null, lastTs = 0;
  for (const m of msgs) {
    const d = dayKey(m.ts);
    if (d !== lastDay) { html += `<div class="day">${esc(fmtDay(m.ts))}</div>`; lastDay = d; lastBy = null; }
    if (m.kind === 'system') { html += `<div class="sys">${esc(m.text)}</div>`; lastBy = null; continue; }
    const mine = m.user_id === me.id, cont = m.user_id === lastBy && m.ts - lastTs < 5 * 60e3;
    const rc = mine ? readCount(m) : 0;
    const canDel = mine || me.isAdmin;
    // 이모티콘은 말풍선 없이 그림만. 지금 목록에 없는 예전 이모티콘은 글자로만 보여요
    const stk = m.kind === 'sticker' && stickers.find(s => s.id === m.text);
    const body = stk ? `<img class="stk" src="/stickers/${encodeURIComponent(stk.file)}" alt="이모티콘: ${esc(stk.label)}" width="150" height="150">`
      : m.kind === 'sticker' ? `<div class="b old-stk">(이모티콘)</div>` : `<div class="b">${esc(m.text)}</div>`;
    html += `<div class="row${mine ? ' me' : ''}${cont ? '' : ' first'}${stk ? ' sticker' : ''}${fresh.has(m.id) ? ' new' : ''}">` +
      (mine ? '' : `<button class="avbtn${cont ? ' gap' : ''}" data-user="${m.user_id}" tabindex="${cont ? -1 : 0}" aria-label="${esc(nick(m.user_id))} 프로필">${avatar(m.user_id)}</button>`) +
      `<div class="col">${!mine && !cont ? `<div class="who">${esc(nick(m.user_id))}</div>` : ''}` +
      `<div class="line">${body}<span class="meta">` +
      (rc ? `<span class="rd">${isDM ? '읽음' : '읽음 ' + rc}</span>` : '') +
      (canDel ? `<button class="del" data-del="${m.id}" aria-label="메시지 삭제">삭제</button>` : '') +
      `<span class="t">${esc(fmtTime(m.ts))}</span></span>` +
      `</div></div></div>`;
    lastBy = m.user_id; lastTs = m.ts;
  }
  fresh.clear();
  log.innerHTML = html;
  if (jump || near || msgs.at(-1)?.user_id === me.id) {
    log.scrollTop = log.scrollHeight;
    // 이모티콘 그림이 늦게 뜨면 다시 맨 아래로
    log.querySelectorAll('img.stk').forEach(i => i.complete || i.addEventListener('load', () => { log.scrollTop = log.scrollHeight; }, { once: true }));
  }
}

function renderTyping() {
  const now = Date.now();
  for (const [k, until] of typers) if (until < now) typers.delete(k);
  const names = [...typers.keys()].map(nick);
  $('typing').textContent = names.length ? `${names.slice(0, 3).join(', ')} 님이 입력하고 있습니다…` : '';
}
setInterval(renderTyping, 1500);


// ---------- 이모티콘 ----------
// 캐릭터(pack)별 탭. 탭 그림은 그 캐릭터의 첫 이모티콘 얼굴
let stkPack = localStorage.getItem('stkPack');
function renderStickers() {
  const packs = [...new Set(stickers.map(s => s.pack || 'etc'))];
  if (!packs.includes(stkPack)) stkPack = packs[0];
  const tabs = packs.length > 1 ? `<div class="stk-tabs" role="tablist">` + packs.map((p, i) => {
    const inPack = stickers.filter(s => (s.pack || 'etc') === p);
    // "tab": "얼굴만 자른 그림" 이 있으면 그걸 탭 그림으로, 없으면 첫 이모티콘을 확대해서 써요
    const t = inPack.find(s => s.tab);
    const img = t ? `<img class="face" src="/stickers/${encodeURIComponent(t.tab)}" alt="">` : `<img src="/stickers/${encodeURIComponent(inPack[0].file)}" alt="">`;
    return `<button type="button" role="tab" data-pack="${esc(p)}" class="${p === stkPack ? 'on' : ''}" aria-selected="${p === stkPack}" aria-label="캐릭터 ${i + 1}">${img}</button>`;
  }).join('') + `</div>` : '';
  $('stk-panel').innerHTML = tabs + `<div class="stk-grid">` + stickers.filter(s => (s.pack || 'etc') === stkPack).map(s =>
    `<button type="button" data-stk="${esc(s.id)}" aria-label="${esc(s.label)} 이모티콘 보내기" title="${esc(s.label)}"><img src="/stickers/${encodeURIComponent(s.file)}" alt="" width="88" height="88" loading="lazy"></button>`).join('') + `</div>`;
  $('stk-btn').hidden = !stickers.length;
}
function closeStickers() { $('stk-panel').hidden = true; $('stk-btn').setAttribute('aria-expanded', 'false'); $('stk-btn').classList.remove('on'); }
$('stk-btn').onclick = () => {
  const open = $('stk-panel').hidden;
  $('stk-panel').hidden = !open; $('stk-btn').setAttribute('aria-expanded', String(open)); $('stk-btn').classList.toggle('on', open);
};
$('stk-panel').addEventListener('click', e => {
  const t = e.target.closest('[data-pack]');
  if (t) { stkPack = t.dataset.pack; localStorage.setItem('stkPack', stkPack); renderStickers(); $('stk-panel').querySelector('.stk-grid').scrollTop = 0; return; }
  const b = e.target.closest('[data-stk]');
  if (!b || !socket || readonly) return;
  socket.emit('sticker', { channelId: cur, sticker: b.dataset.stk }, r => { if (r?.error) banner(r.error); else closeStickers(); });
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('stk-panel').hidden) closeStickers(); });

// ---------- 클릭 ----------
$('app').addEventListener('click', e => {
  if (e.target.closest('#new-group')) return openNewGroup();
  const del = e.target.closest('[data-del]');
  if (del) return socket.emit('delete', Number(del.dataset.del), r => r?.error && banner(r.error));
  const ch = e.target.closest('[data-ch]');
  if (ch) return join(Number(ch.dataset.ch));
  const u = e.target.closest('[data-user]');
  if (u) return openCard(Number(u.dataset.user));
  if (e.target.closest('#log')) closeStickers();
});
window.addEventListener('hashchange', () => {
  if (location.hash === '#timeline') { if (view !== 'tl') setView('tl'); return; }
  const id = Number(location.hash.slice(1));
  if (id && (id !== cur || view !== 'chat') && known(id)) join(id);
});

function deleteGroup() {
  const r = curRoom();
  if (!r) return;
  const everyone = r.type === 'public' && !r.created_by;
  const msg = everyone
    ? `'${r.name}' 전체 채팅방을 삭제하시겠습니까?\n모든 사람의 메시지가 함께 지워지고 되돌릴 수 없습니다.\n(그룹 만들기에서 '전체 채팅방'을 골라 다시 만들 수 있습니다)`
    : `'${r.name}' 그룹 채팅을 삭제하시겠습니까?\n모든 메시지가 함께 지워지고 되돌릴 수 없습니다.`;
  if (!window.confirm(msg)) return;
  socket.emit('deleteGroup', r.id, res => { if (res?.error) banner(res.error); });
}

function leaveGroup() {
  const r = curRoom();
  if (!r || r.type !== 'private') return;
  if (!window.confirm(`'${r.name}' 그룹 채팅에서 나가시겠습니까? 다시 들어오려면 초대를 받아야 합니다.`)) return;
  socket.emit('leave', r.id, res => { if (res?.error) banner(res.error); else goHome(r.id); });
}

// ---------- 친구 고르기 창 (그룹 만들기 · 초대 · 일부 공개) ----------
const pk = $('picker');
let pickerSubmit = null;
function openPicker({ title, okLabel, people, selected = [], nameField = false, everyoneOption = false, onSubmit }) {
  $('picker-h').textContent = title; $('picker-ok').textContent = okLabel;
  $('picker-all-wrap').hidden = !everyoneOption; $('picker-all').checked = false; $('picker-list').hidden = false;
  $('picker-ok').hidden = false; $('picker-cancel').textContent = '닫기';
  $('picker-name-wrap').hidden = !nameField; $('picker-name').value = '';
  $('picker-list').innerHTML = people.length ? people.map(u =>
    `<li><label><input type="checkbox" value="${u.id}"${selected.includes(u.id) ? ' checked' : ''}>${avatar(u.id, 'pav')}<span>${esc(u.nickname)}</span></label></li>`).join('')
    : '<li class="hint">고를 수 있는 친구가 없습니다.</li>';
  $('picker-err').textContent = '';
  pickerSubmit = onSubmit;
  pk.showModal();
  if (nameField) $('picker-name').focus();
}
const othersSorted = (exclude = []) => Object.values(users).filter(u => u.id !== me.id && !exclude.includes(u.id))
  .sort((a, b) => a.nickname.localeCompare(b.nickname, 'ko'));
$('picker-cancel').onclick = () => pk.close();
$('picker-all').addEventListener('change', () => { $('picker-list').hidden = $('picker-all').checked; });
pk.addEventListener('click', e => {
  if (e.target === pk) return pk.close();
  const m = e.target.closest('[data-mem]');
  if (m) { pk.close(); openCard(Number(m.dataset.mem)); }
});
$('picker-form').addEventListener('submit', async e => {
  e.preventDefault();
  const ids = [...$('picker-list').querySelectorAll('input:checked')].map(i => Number(i.value));
  try { await pickerSubmit(ids, $('picker-name').value.trim(), $('picker-all').checked); pk.close(); }
  catch (err) { $('picker-err').textContent = err.message; }
});
const emitP = (ev, data) => new Promise((res, rej) => socket.emit(ev, data, r => (r?.error ? rej(new Error(r.error)) : res(r))));

function openNewGroup() {
  openPicker({
    title: '그룹 채팅 만들기', okLabel: '만들기', nameField: true, people: othersSorted(), everyoneOption: me.isAdmin,
    onSubmit: async (members, name, everyone) => {
      if (!name) throw new Error('그룹 이름을 입력해 주세요.');
      if (!everyone && !members.length) throw new Error('함께할 친구를 한 명 이상 골라 주세요.');
      const r = await emitP('createGroup', { name, members, everyone });
      setTimeout(() => join(r.id), 50);
    },
  });
}
function openInvite() {
  const r = curRoom();
  if (!r || r.type !== 'private') return;
  openPicker({
    title: `'${r.name}'에 친구 초대`, okLabel: '초대하기', people: othersSorted(r.members || []),
    onSubmit: async ids => {
      if (!ids.length) throw new Error('초대할 친구를 골라 주세요.');
      await emitP('invite', { channelId: r.id, userIds: ids });
    },
  });
}

// ---------- 친구 프로필 카드 ----------
const card = $('card');
function openCard(id) {
  const u = users[id];
  if (!u) return;
  const mine = id === me.id;
  $('card-av').innerHTML = avatar(id, 'big');
  $('card-name').textContent = u.nickname;
  $('card-uid').textContent = !mine && u.username ? '@' + u.username : ''; // 관리자에게만 아이디가 와요
  $('card-uid').hidden = !$('card-uid').textContent;
  $('card-ko').textContent = u.ko || ''; $('card-ko').hidden = !u.ko; // 관리자가 정해 둔 한국어 이름
  $('card-bio').textContent = u.bio || (isOnline(id) ? '접속 중' : '');
  $('card-bio').classList.toggle('bub', !!u.bio); // 상태 메시지는 말풍선
  $('card-btns').innerHTML = mine
    ? `<button class="primary" data-act="edit">프로필 편집</button><button class="ghost" data-act="tl">내 타임라인</button><button class="ghost wide" data-act="logout">로그아웃</button>`
    : `<button class="primary" data-act="dm">1:1 대화</button><button class="ghost" data-act="tl">타임라인</button>` +
      (me.isAdmin ? `<button class="ghost kick" data-act="kick">강퇴</button>` : '');
  $('card-btns').dataset.user = id;
  card.showModal();
}
$('card-btns').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = Number($('card-btns').dataset.user);
  card.close();
  if (b.dataset.act === 'dm') openDM(id);
  if (b.dataset.act === 'tl') setView('tl', id);
  if (b.dataset.act === 'edit') openProfile();
  if (b.dataset.act === 'kick') kickUser(id);
  if (b.dataset.act === 'logout') $('logout').onclick();
});
async function kickUser(id) {
  const name = nick(id);
  if (!window.confirm(`${name} 님을 강퇴하시겠습니까?\n계정과 메시지·글·1:1 대화가 모두 지워지고 되돌릴 수 없습니다.`)) return;
  try { await api('/api/admin/kick', 'POST', { userId: id }); banner(`${name} 님을 강퇴했습니다.`); }
  catch (err) { banner(err.message); }
}
$('card-close').onclick = () => card.close();
card.addEventListener('click', e => { if (e.target === card) card.close(); });

// ---------- 메시지 입력 ----------
const msgEl = $('msg');
function grow() { msgEl.style.height = 'auto'; msgEl.style.height = Math.min(msgEl.scrollHeight, 140) + 'px'; $('send').disabled = readonly || !msgEl.value.trim(); }
let lastTyping = 0;
msgEl.addEventListener('input', () => {
  grow();
  if (msgEl.value && Date.now() - lastTyping > 2500 && socket) { lastTyping = Date.now(); socket.emit('typing', cur); }
});
msgEl.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); } });
$('form').addEventListener('submit', e => {
  e.preventDefault();
  const text = msgEl.value.trim();
  if (!text || !socket || readonly) return;
  $('send').disabled = true;
  socket.emit('message', { channelId: cur, text }, r => {
    if (r?.error) { banner(r.error); grow(); return; }
    msgEl.value = ''; lastTyping = 0; grow(); banner('');
  });
});

// ---------- 내 프로필 ----------
const dlg = $('profile');
function openProfile() {
  $('pf-av').innerHTML = avatar(me.id, 'big');
  $('pf-nick').value = me.nickname; $('pf-bio').value = me.bio || ''; $('pf-err').textContent = '';
  $('pf-remove').hidden = !me.avatar;
  dlg.showModal();
}
$('profile-open').onclick = () => openCard(me.id);
$('pf-cancel').onclick = () => dlg.close();
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
$('pf-file').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  $('pf-err').textContent = '올리는 중…';
  try {
    const image = await toJpeg(f, { max: 640, square: true, quality: 0.85 });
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
  const nickname = $('pf-nick').value.trim(), bio = $('pf-bio').value.trim();
  if (!nickname) return ($('pf-err').textContent = '닉네임을 입력해 주세요.');
  try {
    if (nickname !== me.nickname || bio !== (me.bio || '')) {
      const d = await api('/api/profile', 'PATCH', { nickname, bio });
      me = { ...me, ...d.user }; users[me.id] = me; renderMe();
    }
    dlg.close();
  } catch (err) { $('pf-err').textContent = err.message; }
});

// 회원 탈퇴
const leaveDlg = $('leave');
$('pf-leave').onclick = () => {
  dlg.close();
  $('leave-pw').value = ''; $('leave-err').textContent = '';
  leaveDlg.showModal(); $('leave-pw').focus();
};
$('leave-cancel').onclick = () => leaveDlg.close();
leaveDlg.addEventListener('click', e => { if (e.target === leaveDlg) leaveDlg.close(); });
$('leave-form').addEventListener('submit', async e => {
  e.preventDefault();
  const password = $('leave-pw').value;
  if (!password) return ($('leave-err').textContent = '비밀번호를 입력해 주세요.');
  $('leave-ok').disabled = true;
  try {
    await api('/api/account/delete', 'POST', { password });
    leaveDlg.close();
    await $('logout').onclick();
    $('autherr').textContent = '탈퇴가 끝났습니다. 그동안 감사했습니다.';
  } catch (err) { $('leave-err').textContent = err.message; }
  finally { $('leave-ok').disabled = false; }
});

// timeline.js가 쓰는 공통 기능
// 프로필 사진 누르면 크게 보기 (사진이 있는 큰 프사만: 프로필 카드, 타임라인 머리)
document.addEventListener('click', e => {
  const el = e.target.closest('.big.img');
  if (!el) return;
  const url = /url\(['"]?(.*?)['"]?\)/.exec(el.style.backgroundImage)?.[1];
  if (!url) return;
  $('photo-img').src = url;
  $('photo-img').alt = (el.getAttribute('aria-label') || '') + ' 프로필 사진';
  $('photo-name').textContent = el.getAttribute('aria-label') || '';
  $('photo').showModal();
});
$('photo').addEventListener('click', () => $('photo').close()); // 아무 데나 누르면 닫혀요
$('photo').addEventListener('close', () => { $('photo-img').removeAttribute('src'); });

// 새 버전이 배포되면 자동으로 새로고침 (쓰던 글이 있으면 안내만)
const MY_BUILD = document.querySelector('meta[name="linc-build"]')?.content;
function checkBuild() {
  if (!MY_BUILD) return;
  fetch('/api/build', { cache: 'no-store' }).then(r => r.json()).then(({ build }) => {
    if (!build || build === MY_BUILD) return;
    const typing = [...document.querySelectorAll('#app textarea, #app input[type=text], #app input:not([type])')].some(el => el.offsetParent && el.value.trim());
    if (typing) banner('새 버전이 나왔습니다. 쓰던 글을 보낸 뒤 새로고침해 주세요.');
    else location.reload();
  }).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkBuild(); });

// ---------- 새 메시지 알림음 '뾱!' ----------
let soundOn = localStorage.getItem('sound') !== 'off';
let actx = null, lastPop = 0, hiddenNew = 0;
// 브라우저는 화면을 한 번 누른 뒤에야 소리를 낼 수 있어서, 첫 터치 때 준비해 둡니다
const unlockAudio = () => {
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch {}
};
['pointerdown', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, unlockAudio, { passive: true }));
function pop() {
  if (!actx || actx.state !== 'running') return;
  const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(520, t);
  o.frequency.exponentialRampToValueAtTime(1500, t + 0.07);   // 아래에서 위로 '뾱'
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.35, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.16);
}
function alertNew(p) {
  const now = Date.now();
  if (soundOn && now - lastPop > 1200) { lastPop = now; pop(); } // 한꺼번에 와도 1.2초에 한 번만
  if (document.hidden) {
    hiddenNew++; document.title = `(${hiddenNew}) LINC`;
    if (soundOn && 'Notification' in window && Notification.permission === 'granted') {
      try { new Notification(nick(p.userId), { body: p.text, icon: '/icon-180.png', tag: 'ch' + p.channelId }); } catch {}
    }
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && hiddenNew) { hiddenNew = 0; if (view === 'chat') updateTitle(); else document.title = 'LINC'; }
});
function renderSound() { const b = $('sound-btn'); b.textContent = soundOn ? '알림음 켜짐' : '알림음 꺼짐'; b.setAttribute('aria-pressed', soundOn); }
$('sound-btn').onclick = () => {
  soundOn = !soundOn; localStorage.setItem('sound', soundOn ? 'on' : 'off'); renderSound();
  if (soundOn) { unlockAudio(); setTimeout(pop, 30); if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); }
};
renderSound();
// 컴퓨터 알림 허용 묻기: 알림음은 처음부터 켜져 있어서, 따로 '켜기' 버튼을 보여 줍니다 (마우스 쓰는 컴퓨터에서만)
function renderNotiAsk() {
  $('noti-ask').hidden = !('Notification' in window) || Notification.permission !== 'default' || !matchMedia('(pointer: fine)').matches || localStorage.getItem('notiAsk') === 'no';
}
$('noti-yes').onclick = async () => {
  try { await Notification.requestPermission(); } catch {}
  if (Notification.permission === 'granted') { try { new Notification('LINC', { body: '이제 새 메시지가 오면 여기에 알려 드립니다.', icon: '/icon-180.png' }); } catch {} }
  renderNotiAsk();
};
$('noti-no').onclick = () => { localStorage.setItem('notiAsk', 'no'); renderNotiAsk(); };
renderNotiAsk();

window.App = {
  get me() { return me; }, get users() { return users; }, get stickers() { return stickers; },
  $, esc, avatar, nick, api, toJpeg, openPicker, othersSorted, openCard, openDM, openProfile, setView,
};

// 시작: 이미 로그인되어 있으면 바로 채팅으로
// 처음 화면: 로그인 확인이 끝나고 최소 0.8초 뒤에 LINC 화면을 걷어요
const splashUntil = Date.now() + 800;
function hideSplash() {
  setTimeout(() => {
    const sp = $('splash'); sp.classList.add('out');
    sp.addEventListener('transitionend', () => sp.remove(), { once: true });
    setTimeout(() => sp.remove(), 800);
  }, Math.max(0, splashUntil - Date.now()));
}
fetch('/api/me').then(r => r.ok ? r.json() : null).then(d => {
  if (d?.user) startChat(d.user); else { $('auth').hidden = false; loadConfig(); $('username').focus(); }
}).catch(() => { $('auth').hidden = false; }).finally(hideSplash);
}
