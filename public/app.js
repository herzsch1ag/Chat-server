{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#ff5a4e', '#2f80ed', '#f2994a', '#9b51e0', '#219653', '#eb5757', '#2d9cdb', '#bb6bd9', '#d4a20b', '#56677a'];
const colorOf = id => COLORS[Math.abs(Number(id) * 7919) % COLORS.length];
const fmtTime = ts => new Date(ts).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const fmtDay = ts => new Date(ts).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
const dayKey = ts => new Date(ts).toDateString();
const LOCK = '<svg class="lock" width="12" height="12" viewBox="0 0 12 12" aria-label="비밀"><rect x="2" y="5" width="8" height="6" rx="1.5" fill="currentColor"/><path d="M4 5V3.6a2 2 0 0 1 4 0V5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';

let me = null, socket = null;
let users = {};          // id -> { id, nickname, avatar }
let channels = [];       // 공개 + 비밀 채널 (비밀 채널은 members 포함)
let dms = [];            // 내 1:1 대화 [{ id, other, last_text }]
let allDms = [];         // 관리자용: 모든 1:1 대화 [{ id, a, b, last_text }]
let stickers = [];       // [{ id, label }]
let cur = null, msgs = [], online = [], fresh = new Set(), readonly = false;
let reads = new Map();   // 지금 대화방: userId -> 마지막으로 읽은 메시지 id
let unread = {};         // channelId -> 안 읽은 수
let myRead = {};         // channelId -> 내가 서버에 알린 마지막 읽음
const typers = new Map();

fetch('/stickers/stickers.json').then(r => r.json()).then(l => { stickers = l; renderStickers(); }).catch(() => {});

const nick = id => users[id]?.nickname || '알 수 없음';
const isOnline = id => online.some(o => o.id === id);
const known = id => channels.some(c => c.id === id) || dms.some(d => d.id === id) || allDms.some(d => d.id === id);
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

// ---------- 로그인 / 회원가입 ----------
let mode = 'login';
function setMode(m) {
  mode = m;
  const signup = m === 'signup';
  $('tab-login').classList.toggle('on', !signup); $('tab-login').setAttribute('aria-selected', !signup);
  $('tab-signup').classList.toggle('on', signup); $('tab-signup').setAttribute('aria-selected', signup);
  $('nick-wrap').hidden = !signup; $('pw2-wrap').hidden = !signup; $('signup-note').hidden = !signup;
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
  socket?.disconnect(); socket = null; me = null; cur = null; started = false; allDms = [];
  $('app').hidden = true; $('auth').hidden = false; setMode('login'); $('username').focus();
};

// ---------- 채팅 ----------
const banner = t => { $('banner').textContent = t || ''; };

function startChat(user) {
  me = user; users[me.id] = me;
  $('auth').hidden = true; $('app').hidden = false;
  $('admin-sec').hidden = !me.isAdmin;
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
  socket.on('channels', list => {
    channels = list;
    // 비밀 채널에서 나갔거나 내보내졌으면 기본 채널로
    if (cur && started && !known(cur)) join(channels[0]?.id);
    pickStart(); renderSide(); renderHeader();
  });
  socket.on('dms', list => { dms = list; pickStart(); renderSide(); renderHeader(); });
  socket.on('allDms', list => { allDms = list; renderSide(); renderHeader(); });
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
  join(known(want) ? want : channels[0].id);
}

function join(id) {
  if (!id || !socket) return;
  cur = id; msgs = []; fresh.clear(); typers.clear(); reads = new Map();
  unread[id] = 0;
  closeStickers();
  renderSide(); renderHeader(); renderTyping();
  $('log').innerHTML = '<p class="empty">불러오는 중…</p>';
  history.replaceState(null, '', '#' + id);
  $('app').classList.remove('open');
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
  if (!socket || !cur || readonly || document.hidden || !msgs.length) return;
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
  $('my-nick').textContent = me.nickname + (me.isAdmin ? ' · 관리자' : '');
  $('my-id').textContent = '@' + me.username;
}

function renderSide() {
  if (!me) return;
  $('chs').innerHTML = channels.map(c => {
    const priv = c.type === 'private', mine = !priv || c.members?.includes(me.id);
    return `<li><button data-ch="${c.id}" class="${c.id === cur ? 'on' : ''}"><span class="chav${priv ? ' priv' : ''}" style="background:${priv ? '#3b4252' : colorOf(c.id + 3)}">${esc(c.name.slice(0, 1))}</span>` +
      `<span class="chn">${esc(c.name)} ${priv ? LOCK : ''}${priv && !mine ? '<small class="tag">열람</small>' : ''}</span>${badge(c.id)}</button></li>`;
  }).join('');
  $('dms').innerHTML = dms.map(d =>
    `<li><button data-ch="${d.id}" class="${d.id === cur ? 'on' : ''}"><span class="pwrap">${avatar(d.other, 'chav round')}${isOnline(d.other) ? '<i class="on-dot"></i>' : ''}</span>` +
    `<span class="chn2"><span class="chn">${esc(nick(d.other))}</span><small>${esc(d.last_text || '대화를 시작해 보세요')}</small></span>${badge(d.id)}</button></li>`).join('');
  $('dm-hint').hidden = dms.length > 0;
  if (me.isAdmin) {
    $('alldms').innerHTML = allDms.map(d =>
      `<li><button data-ch="${d.id}" class="${d.id === cur ? 'on' : ''}"><span class="pair">${avatar(d.a, 'chav round sm')}${avatar(d.b, 'chav round sm')}</span>` +
      `<span class="chn2"><span class="chn">${esc(nick(d.a))} ↔ ${esc(nick(d.b))}</span><small>${esc(d.last_text || '아직 메시지 없음')}</small></span></button></li>`).join('');
    $('alldms-hint').hidden = allDms.length > 0;
  }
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
  let acts = '';
  if (r.type === 'dm') {
    $('head-av').innerHTML = avatar(r.other, 'hav');
    $('title').textContent = nick(r.other);
    $('sub').textContent = isOnline(r.other) ? '접속 중 · 1:1 대화' : '1:1 대화';
  } else if (r.type === 'admin-dm') {
    $('head-av').innerHTML = '';
    $('title').textContent = `${nick(r.a)} ↔ ${nick(r.b)}`;
    $('sub').textContent = '관리자 열람 · 읽기 전용';
  } else if (r.type === 'private') {
    $('head-av').innerHTML = '';
    $('title').innerHTML = `${esc(r.name)} ${LOCK}`;
    const member = r.members?.includes(me.id);
    $('sub').textContent = `비밀 채널 · ${r.members?.length || 0}명` + (member ? '' : ' · 관리자 열람');
    acts = `<button class="hbtn" id="h-invite">초대</button>` + (member ? `<button class="hbtn" id="h-leave">나가기</button>` : '');
  } else {
    $('head-av').innerHTML = '';
    $('title').textContent = '# ' + r.name;
    $('sub').textContent = !r.created_by ? '모두가 함께 쓰는 기본 채널' : `${nick(r.created_by)} 님이 만든 채널`;
  }
  $('hact').innerHTML = acts;
}

// 내 메시지를 읽은 사람 수 (나 빼고)
function readCount(m) {
  let n = 0;
  for (const [uid, last] of reads) if (uid !== m.user_id && last >= m.id) n++;
  return n;
}

function stickerImg(id) {
  const s = stickers.find(s => s.id === id);
  return `<img class="stk" src="/stickers/${encodeURIComponent(id)}.svg" alt="스티커: ${esc(s?.label || id)}" width="140" height="140">`;
}

function renderLog(jump) {
  if (!me || !cur) return;
  const log = $('log');
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  const r = curRoom();
  const watched = r && r.type !== 'public';
  const notice = watched ? `<p class="watch">이 대화는 운영을 위해 관리자가 볼 수 있어요.</p>` : '';
  if (!msgs.length) {
    log.innerHTML = notice + `<div class="empty"><img src="/stickers/hello.svg" width="120" height="120" alt="">` +
      (r?.type === 'dm' ? `${esc(nick(r.other))} 님과의 1:1 대화예요.<br>먼저 인사해 보세요!` : '아직 메시지가 없어요.<br>첫 인사를 남겨 보세요!') + '</div>';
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
    const body = m.kind === 'sticker' ? stickerImg(m.text) : `<div class="b">${esc(m.text)}</div>`;
    html += `<div class="row${mine ? ' me' : ''}${cont ? '' : ' first'}${m.kind === 'sticker' ? ' sticker' : ''}${fresh.has(m.id) ? ' new' : ''}">` +
      (mine ? '' : `<button class="avbtn${cont ? ' gap' : ''}" data-user="${m.user_id}" tabindex="${cont ? -1 : 0}" aria-label="${esc(nick(m.user_id))} 님과 1:1 대화">${avatar(m.user_id)}</button>`) +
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
    // 스티커 그림이 늦게 뜨면 다시 맨 아래로
    log.querySelectorAll('img.stk').forEach(i => i.complete || i.addEventListener('load', () => { log.scrollTop = log.scrollHeight; }, { once: true }));
  }
}

function renderTyping() {
  const now = Date.now();
  for (const [k, until] of typers) if (until < now) typers.delete(k);
  const names = [...typers.keys()].map(nick);
  $('typing').textContent = names.length ? `${names.slice(0, 3).join(', ')} 님이 입력하고 있어요…` : '';
}
setInterval(renderTyping, 1500);

// ---------- 스티커 ----------
function renderStickers() {
  $('stk-panel').innerHTML = stickers.map(s =>
    `<button type="button" data-stk="${esc(s.id)}" aria-label="${esc(s.label)} 스티커 보내기"><img src="/stickers/${encodeURIComponent(s.id)}.svg" alt="" width="80" height="80" loading="lazy"></button>`).join('');
}
function closeStickers() { $('stk-panel').hidden = true; $('stk-btn').setAttribute('aria-expanded', 'false'); $('stk-btn').classList.remove('on'); }
$('stk-btn').onclick = () => {
  const open = $('stk-panel').hidden;
  $('stk-panel').hidden = !open; $('stk-btn').setAttribute('aria-expanded', String(open)); $('stk-btn').classList.toggle('on', open);
};
$('stk-panel').addEventListener('click', e => {
  const b = e.target.closest('[data-stk]');
  if (!b || !socket || readonly) return;
  socket.emit('sticker', { channelId: cur, sticker: b.dataset.stk }, r => { if (r?.error) banner(r.error); else closeStickers(); });
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('stk-panel').hidden) closeStickers(); });

// ---------- 클릭 ----------
$('app').addEventListener('click', e => {
  if (e.target.closest('#h-invite')) return openInvite();
  if (e.target.closest('#h-leave')) return leaveChannel();
  const del = e.target.closest('[data-del]');
  if (del) return socket.emit('delete', Number(del.dataset.del), r => r?.error && banner(r.error));
  const ch = e.target.closest('[data-ch]');
  if (ch) return join(Number(ch.dataset.ch));
  const u = e.target.closest('[data-user]');
  if (u) return openDM(Number(u.dataset.user));
  if (e.target.closest('#log')) { $('app').classList.remove('open'); closeStickers(); }
});
$('menu').onclick = () => $('app').classList.toggle('open');
window.addEventListener('hashchange', () => {
  const id = Number(location.hash.slice(1));
  if (id && id !== cur && known(id)) join(id);
});

$('newch').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('chname').value.trim();
  if (!name || !socket) return;
  socket.emit('createChannel', { name, private: $('chprivate').checked }, r => {
    if (r?.error) return banner(r.error);
    $('chname').value = ''; $('chprivate').checked = false;
    setTimeout(() => join(r.id), 50);
  });
});

function leaveChannel() {
  const r = curRoom();
  if (!r || r.type !== 'private') return;
  if (!window.confirm(`'${r.name}' 비밀 채널에서 나갈까요? 다시 들어오려면 초대를 받아야 해요.`)) return;
  socket.emit('leave', r.id, res => { if (res?.error) banner(res.error); else join(channels.find(c => c.type === 'public')?.id); });
}

// ---------- 비밀 채널 초대 ----------
const inv = $('invite');
function openInvite() {
  const r = curRoom();
  if (!r || r.type !== 'private') return;
  const others = Object.values(users).filter(u => !r.members?.includes(u.id)).sort((a, b) => a.nickname.localeCompare(b.nickname, 'ko'));
  $('invite-h').textContent = `'${r.name}'에 친구 초대`;
  $('invite-list').innerHTML = others.length ? others.map(u =>
    `<li><label><input type="checkbox" value="${u.id}">${avatar(u.id, 'pav')}<span>${esc(u.nickname)}</span></label></li>`).join('')
    : '<li class="hint">초대할 수 있는 친구가 없어요. 모두 이미 들어와 있어요.</li>';
  $('invite-err').textContent = '';
  inv.showModal();
}
$('invite-cancel').onclick = () => inv.close();
inv.addEventListener('click', e => { if (e.target === inv) inv.close(); });
$('invite-form').addEventListener('submit', e => {
  e.preventDefault();
  const userIds = [...$('invite-list').querySelectorAll('input:checked')].map(i => Number(i.value));
  if (!userIds.length) return ($('invite-err').textContent = '초대할 친구를 골라 주세요.');
  socket.emit('invite', { channelId: cur, userIds }, r => { if (r?.error) $('invite-err').textContent = r.error; else inv.close(); });
});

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
