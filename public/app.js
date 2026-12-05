{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#ff5a4e', '#2f80ed', '#f2994a', '#9b51e0', '#219653', '#eb5757', '#2d9cdb', '#bb6bd9', '#d4a20b', '#56677a'];
const colorOf = id => COLORS[Math.abs(Number(id) * 7919) % COLORS.length];
const fmtTime = ts => new Date(ts).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const fmtDay = ts => new Date(ts).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
const dayKey = ts => new Date(ts).toDateString();

let me = null, socket = null, channels = [], cur = null, msgs = [], online = [], fresh = new Set();
const typers = new Map(); // userId -> { nickname, until }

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
    const r = await fetch('/api/' + mode, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || '문제가 생겼어요. 다시 시도해 주세요.');
    $('password').value = ''; $('password2').value = '';
    startChat(data.user);
  } catch (err) {
    $('autherr').textContent = err.message;
  } finally { $('authbtn').disabled = false; }
});

$('logout').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  socket?.disconnect(); socket = null; me = null;
  $('app').hidden = true; $('auth').hidden = false; setMode('login'); $('username').focus();
};

// ---------- 채팅 ----------
const banner = t => { $('banner').textContent = t || ''; };

function startChat(user) {
  me = user;
  $('auth').hidden = true; $('app').hidden = false;
  $('my-nick').textContent = me.nickname; $('my-id').textContent = '@' + me.username;
  $('my-av').textContent = me.nickname.slice(0, 1); $('my-av').style.background = colorOf(me.id);
  socket = io();
  socket.on('connect', () => { banner(''); if (cur) join(cur); });
  socket.on('disconnect', reason => { if (reason !== 'io client disconnect') banner('연결이 끊겼어요. 다시 연결하는 중…'); });
  socket.on('connect_error', err => {
    if (err.message === 'unauthorized') { socket.disconnect(); $('logout').onclick(); }
    else banner('서버에 연결할 수 없어요. 다시 시도하는 중…');
  });
  socket.on('channels', list => {
    channels = list;
    const want = Number(location.hash.slice(1));
    if (!cur) join(channels.some(c => c.id === want) ? want : channels[0]?.id);
    else renderChannels();
  });
  socket.on('online', list => { online = list; renderPeople(); });
  socket.on('message', m => {
    if (m.channel_id !== cur) return;
    fresh.add(m.id); msgs.push(m); typers.delete(m.user_id); renderLog(); renderTyping();
  });
  socket.on('deleted', id => { msgs = msgs.filter(m => m.id !== id); renderLog(); });
  socket.on('typing', t => { typers.set(t.userId, { nickname: t.nickname, until: Date.now() + 4000 }); renderTyping(); });
  $('msg').focus();
}

function join(id) {
  if (!id || !socket) return;
  cur = id; msgs = []; fresh.clear(); typers.clear();
  renderChannels(); renderTyping();
  $('log').innerHTML = '<p class="empty">불러오는 중…</p>';
  history.replaceState(null, '', '#' + id);
  $('app').classList.remove('open');
  socket.emit('join', id, res => {
    if (res?.error) return banner(res.error);
    if (id !== cur) return;
    msgs = res.messages; renderLog(true); renderPeople();
  });
}

function renderChannels() {
  $('chs').innerHTML = channels.map(c =>
    `<li><button data-ch="${c.id}" class="${c.id === cur ? 'on' : ''}"><span class="chav" style="background:${colorOf(c.id + 3)}">${esc(c.name.slice(0, 1))}</span><span class="chn">${esc(c.name)}</span></button></li>`).join('');
  const c = channels.find(c => c.id === cur);
  $('title').textContent = '# ' + (c?.name || '');
  $('sub').textContent = c && !c.created_by ? '모두가 함께 쓰는 기본 채널' : '';
}

function renderLog(jump) {
  const log = $('log');
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  if (!msgs.length) {
    log.innerHTML = `<div class="empty"><svg width="72" height="60" viewBox="0 0 72 60"><rect x="4" y="6" width="44" height="30" rx="12" fill="var(--line)"/><rect x="24" y="22" width="44" height="30" rx="12" fill="#06c755"/><circle cx="38" cy="37" r="2.4" fill="#fff"/><circle cx="46" cy="37" r="2.4" fill="#fff"/><circle cx="54" cy="37" r="2.4" fill="#fff"/></svg>아직 메시지가 없어요.<br>첫 인사를 남겨 보세요!</div>`;
    return;
  }
  let html = '', lastDay = '', lastBy = null, lastTs = 0;
  for (const m of msgs) {
    const d = dayKey(m.ts);
    if (d !== lastDay) { html += `<div class="day">${esc(fmtDay(m.ts))}</div>`; lastDay = d; lastBy = null; }
    const mine = m.user_id === me.id, cont = m.user_id === lastBy && m.ts - lastTs < 5 * 60e3;
    html += `<div class="row${mine ? ' me' : ''}${cont ? '' : ' first'}${fresh.has(m.id) ? ' new' : ''}">` +
      (mine ? '' : `<div class="av${cont ? ' gap' : ''}" style="background:${colorOf(m.user_id)}">${esc(m.nickname.slice(0, 1))}</div>`) +
      `<div class="col">${!mine && !cont ? `<div class="who">${esc(m.nickname)}</div>` : ''}` +
      `<div class="line"><div class="b">${esc(m.text)}</div><span class="meta">` +
      (mine ? `<button class="del" data-del="${m.id}" aria-label="메시지 삭제">삭제</button>` : '') +
      `<span class="t">${esc(fmtTime(m.ts))}</span></span>` +
      `</div></div></div>`;
    lastBy = m.user_id; lastTs = m.ts;
  }
  fresh.clear();
  log.innerHTML = html;
  if (jump || near || msgs.at(-1)?.user_id === me.id) log.scrollTop = log.scrollHeight;
}

function renderPeople() {
  $('ppl-h').textContent = `지금 접속 중 · ${online.length}명`;
  $('ppl').innerHTML = online.map(p => {
    const ch = channels.find(c => c.id === p.channel);
    return `<li><span class="pav" style="background:${colorOf(p.id)}">${esc(p.nickname.slice(0, 1))}<i></i></span><span class="pn">${esc(p.nickname)}${p.id === me?.id ? ' (나)' : ''}${ch ? `<small>#${esc(ch.name)}에 있어요</small>` : ''}</span></li>`;
  }).join('');
}

function renderTyping() {
  const now = Date.now();
  for (const [k, v] of typers) if (v.until < now) typers.delete(k);
  const names = [...typers.values()].map(v => v.nickname);
  $('typing').textContent = names.length ? `${names.slice(0, 3).join(', ')} 님이 입력하고 있어요…` : '';
}
setInterval(renderTyping, 1500);

$('chs').addEventListener('click', e => { const b = e.target.closest('[data-ch]'); if (b) join(Number(b.dataset.ch)); });
$('menu').onclick = () => $('app').classList.toggle('open');
$('log').addEventListener('click', e => {
  $('app').classList.remove('open');
  const b = e.target.closest('[data-del]');
  if (b) socket.emit('delete', Number(b.dataset.del), r => r?.error && banner(r.error));
});
window.addEventListener('hashchange', () => { const id = Number(location.hash.slice(1)); if (id && id !== cur && channels.some(c => c.id === id)) join(id); });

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

const msgEl = $('msg');
const grow = () => { msgEl.style.height = 'auto'; msgEl.style.height = Math.min(msgEl.scrollHeight, 160) + 'px'; $('send').disabled = !msgEl.value.trim(); };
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

// 시작: 이미 로그인되어 있으면 바로 채팅으로
fetch('/api/me').then(r => r.ok ? r.json() : null).then(d => {
  if (d?.user) startChat(d.user); else { $('auth').hidden = false; $('username').focus(); }
}).catch(() => { $('auth').hidden = false; });
}
