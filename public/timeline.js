// 타임라인: 전체 소식 / 한 사람의 타임라인, 글쓰기(사진·공개 범위), 좋아요, 댓글
{
const A = window.App;
const { $, esc } = A;
let who = null;          // null = 전체 소식, 숫자 = 그 사람 타임라인
let posts = [];
let done = false, loading = false;
let draftImg = null;     // 올릴 사진 (JPEG data URL)
let audience = [];       // 일부 공개일 때 볼 친구 id

const VIS = { all: '전체 공개', some: '일부 공개', me: '나만 보기' };
const VIS_ICON = {
  all: '<svg width="12" height="12" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M1 6h10M6 1q-3 5 0 10M6 1q3 5 0 10" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  some: '<svg width="12" height="12" viewBox="0 0 12 12"><circle cx="4.2" cy="4" r="2" fill="currentColor"/><circle cx="8.6" cy="4.6" r="1.6" fill="currentColor"/><path d="M0.6 11q0-4 3.6-4t3.6 4zM7.4 11q0-3 1.2-3.6 2.8 0 2.8 3.6z" fill="currentColor"/></svg>',
  me: '<svg width="12" height="12" viewBox="0 0 12 12"><rect x="2" y="5" width="8" height="6" rx="1.5" fill="currentColor"/><path d="M4 5V3.6a2 2 0 0 1 4 0V5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
};
const HEART = '<svg width="18" height="18" viewBox="0 0 20 20"><path d="M10 17s-7-4.4-7-9.2A3.8 3.8 0 0 1 10 5.6a3.8 3.8 0 0 1 7 2.2C17 12.6 10 17 10 17z" fill="var(--hf,none)" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const BUBBLE = '<svg width="18" height="18" viewBox="0 0 20 20"><path d="M3 9a7 6 0 1 1 3.6 5.2L3 16l1-3.4A6 6 0 0 1 3 9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';

function ago(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}일 전`;
  return new Date(ts).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
}

// ---------- 보여주기 ----------
function show(userId) {
  who = userId;
  posts = []; done = false;
  const mine = who === A.me.id;
  $('tl-back').hidden = who == null;
  $('tl-mine').hidden = who != null;
  $('tl-title').textContent = who == null ? '타임라인' : mine ? '내 타임라인' : `${A.nick(who)}의 타임라인`;
  $('tl-sub').textContent = who == null ? '친구들의 소식' : '';
  document.title = $('tl-title').textContent + ' · LINC';
  $('compose').hidden = !(who == null || mine);
  renderHead(); renderCompose();
  $('feed').innerHTML = '<p class="tl-empty">불러오는 중…</p>';
  $('tl-scroll').scrollTop = 0;
  load();
}

function renderHead() {
  if (who == null) { $('tl-head').innerHTML = ''; return; }
  const u = A.users[who] || {};
  const mine = who === A.me.id;
  $('tl-head').innerHTML = `<div class="tl-prof">${A.avatar(who, 'big')}<div class="tl-pt"><h2>${esc(A.nick(who))}</h2>` +
    `${u.bio ? `<p>${esc(u.bio)}</p>` : ''}</div>` +
    `<div class="tl-pb">${mine ? '<button class="ghost" data-tl="edit">프로필 편집</button>' : '<button class="primary small" data-tl="dm">1:1 대화</button>'}</div></div>`;
}

function refreshNames() {
  if ($('tl-view').hidden) return;
  if (who != null) { $('tl-title').textContent = who === A.me.id ? '내 타임라인' : `${A.nick(who)}의 타임라인`; renderHead(); }
  $('c-av').innerHTML = A.avatar(A.me.id);
  renderFeed();
}

async function load() {
  if (loading || done) return;
  loading = true;
  const before = posts.length ? posts.at(-1).id : '';
  try {
    const d = await A.api(`/api/posts?${who != null ? 'user=' + who + '&' : ''}before=${before}`);
    posts = posts.concat(d.posts);
    if (d.posts.length < 20) done = true;
    renderFeed();
  } catch (err) {
    $('feed').innerHTML = `<p class="tl-empty">${esc(err.message)}</p>`;
  } finally { loading = false; }
}

function renderFeed() {
  $('tl-more').hidden = done || !posts.length;
  if (!posts.length) {
    const mine = who === A.me.id;
    $('feed').innerHTML = `<div class="tl-empty">` +
      (who == null ? '아직 소식이 없습니다.' : mine ? '아직 올린 글이 없습니다.' : '아직 볼 수 있는 글이 없습니다.') + '</div>';
    return;
  }
  $('feed').innerHTML = posts.map(postHTML).join('');
}

function postHTML(p) {
  const me = A.me, mine = p.user_id === me.id;
  const canDel = mine || me.isAdmin;
  const visLabel = p.visibility === 'some' && p.audience ? `일부 공개 · ${p.audience.length}명` : VIS[p.visibility];
  const audTitle = p.audience ? p.audience.map(A.nick).join(', ') : '';
  return `<article class="post" data-post="${p.id}">
  <div class="p-head">
    <button class="avbtn" data-user="${p.user_id}" aria-label="${esc(A.nick(p.user_id))} 프로필">${A.avatar(p.user_id)}</button>
    <div class="p-who"><button class="p-name" data-user="${p.user_id}">${esc(A.nick(p.user_id))}</button>
      <span class="p-meta">${esc(ago(p.created_at))} · <span class="vis vis-${esc(p.visibility)}"${audTitle ? ` title="${esc(audTitle)}"` : ''}>${VIS_ICON[p.visibility] || ''}${esc(visLabel)}</span></span></div>
    ${canDel ? `<button class="p-del" data-pdel="${p.id}">삭제</button>` : ''}
  </div>
  ${p.text ? `<p class="p-text">${esc(p.text)}</p>` : ''}
  ${p.image ? `<img class="p-img" src="${esc(p.image)}" alt="${esc(A.nick(p.user_id))} 님이 올린 사진" loading="lazy">` : ''}
  <div class="p-acts">
    <button class="p-like${p.liked ? ' on' : ''}" data-like="${p.id}" aria-pressed="${p.liked}">${HEART}<span>좋아요${p.likes ? ' ' + p.likes : ''}</span></button>
    <button class="p-cbtn" data-cfocus="${p.id}">${BUBBLE}<span>댓글${p.comments.length ? ' ' + p.comments.length : ''}</span></button>
  </div>
  ${p.comments.length > PREVIEW ? `<button type="button" class="c-more" data-cmore="${p.id}">${openComments.has(p.id) ? '댓글 접기' : `이전 댓글 ${p.comments.length - PREVIEW}개 더 보기`}</button>` : ''}
  ${p.comments.length ? `<ul class="p-comments">${(openComments.has(p.id) ? p.comments : p.comments.slice(-PREVIEW)).map(c => {
    const cd = c.user_id === me.id || mine || me.isAdmin;
    return `<li><button class="avbtn" data-user="${c.user_id}" aria-label="${esc(A.nick(c.user_id))} 프로필">${A.avatar(c.user_id, 'cav')}</button>` +
      `<div class="c-body${c.kind === 'sticker' ? ' c-stk' : ''}"><b>${esc(A.nick(c.user_id))}</b> ${commentBody(c)}<span class="c-meta">${esc(ago(c.ts))}${cd ? ` · <button class="c-del" data-cdel="${c.id}">삭제</button>` : ''}</span></div></li>`;
  }).join('')}</ul>` : ''}
  <form class="p-cform" data-cform="${p.id}">${A.stickers.length ? `<button type="button" class="c-stkbtn" data-cstk="${p.id}" aria-label="이모티콘" aria-expanded="false">${SMILE}</button>` : ''}<input maxlength="300" placeholder="댓글 달기" aria-label="댓글"><button class="primary small">등록</button></form>
  <div class="c-stkpanel" data-cstkpanel="${p.id}" hidden></div>
</article>`;
}

// 댓글 접기: 평소에는 최근 댓글 4개만, '더 보기'를 누른 글만 전부 보여요
const PREVIEW = 4;
const openComments = new Set();
// 댓글 내용: 글 또는 이모티콘 그림
function commentBody(c) {
  if (c.kind !== 'sticker') return esc(c.text);
  const st = A.stickers.find(s => s.id === c.text);
  return st ? `<img class="c-stkimg" src="/stickers/${encodeURIComponent(st.file)}" alt="이모티콘: ${esc(st.label)}" width="110" height="110" loading="lazy">` : '(이모티콘)';
}
const SMILE = '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="10" r="1.2" fill="currentColor"/><circle cx="15" cy="10" r="1.2" fill="currentColor"/><path d="M8.5 14.2c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
// 댓글 이모티콘 고르는 창 (대화방과 같은 캐릭터 탭, 마지막 탭도 같이 기억해요)
function renderCStk(panel) {
  const all = A.stickers, packs = [...new Set(all.map(s => s.pack || 'etc'))];
  let pack = localStorage.getItem('stkPack'); if (!packs.includes(pack)) pack = packs[0];
  const tabs = packs.length > 1 ? `<div class="stk-tabs">` + packs.map((pk, i) => {
    const inPack = all.filter(s => (s.pack || 'etc') === pk), t = inPack.find(s => s.tab);
    const img = t ? `<img class="face" src="/stickers/${encodeURIComponent(t.tab)}" alt="">` : `<img src="/stickers/${encodeURIComponent(inPack[0].file)}" alt="">`;
    return `<button type="button" data-cpack="${esc(pk)}" class="${pk === pack ? 'on' : ''}" aria-label="캐릭터 ${i + 1}">${img}</button>`;
  }).join('') + `</div>` : '';
  panel.innerHTML = tabs + `<div class="stk-grid">` + all.filter(s => (s.pack || 'etc') === pack).map(s =>
    `<button type="button" data-csend="${esc(s.id)}" title="${esc(s.label)}" aria-label="${esc(s.label)} 이모티콘 달기"><img src="/stickers/${encodeURIComponent(s.file)}" alt="" width="88" height="88" loading="lazy"></button>`).join('') + `</div>`;
}
function closeCStk() {
  for (const pnl of $('feed').querySelectorAll('.c-stkpanel:not([hidden])')) pnl.hidden = true;
  for (const b of $('feed').querySelectorAll('.c-stkbtn[aria-expanded="true"]')) b.setAttribute('aria-expanded', 'false');
}

function upsert(p, { top = false } = {}) {
  const i = posts.findIndex(x => x.id === p.id);
  if (i >= 0) posts[i] = p; else if (top) posts.unshift(p); else return;
  const el = $('feed').querySelector(`[data-post="${p.id}"]`);
  if (el && i >= 0) {
    // 입력 중인 댓글은 지켜 줍니다
    const input = el.querySelector('.p-cform input'), val = input.value, focused = document.activeElement === input;
    el.outerHTML = postHTML(p);
    const ni = $('feed').querySelector(`[data-post="${p.id}"] .p-cform input`);
    ni.value = val; if (focused) ni.focus();
  } else renderFeed();
}

// 다른 사람이 글을 올리거나 좋아요·댓글을 달면
async function onFeed(ev) {
  if (ev.kind === 'deleted') { posts = posts.filter(p => p.id !== ev.postId); return renderFeed(); }
  const have = posts.some(p => p.id === ev.postId);
  if (ev.kind === 'new' && !(who == null || who === ev.userId)) return;
  if (ev.kind !== 'new' && !have) return;
  try {
    const d = await A.api('/api/posts/' + ev.postId);
    upsert(d.post, { top: ev.kind === 'new' });
  } catch { posts = posts.filter(p => p.id !== ev.postId); renderFeed(); }
}

// ---------- 글쓰기 ----------
function renderCompose() {
  $('c-av').innerHTML = A.avatar(A.me.id);
  const v = $('c-vis').value;
  $('c-aud').hidden = v !== 'some';
  $('c-aud').textContent = audience.length ? `볼 친구 ${audience.length}명 ✓` : '볼 친구 고르기';
  $('c-img').hidden = !draftImg;
  $('c-img').innerHTML = draftImg ? `<img src="${draftImg}" alt="올릴 사진 미리보기"><button type="button" class="c-x" id="c-x" aria-label="사진 빼기">✕</button>` : '';
  $('c-post').disabled = !$('c-text').value.trim() && !draftImg;
}
$('c-text').addEventListener('input', () => {
  const t = $('c-text'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 300) + 'px';
  renderCompose();
});
$('c-vis').addEventListener('change', () => { renderCompose(); if ($('c-vis').value === 'some' && !audience.length) pickAudience(); });
$('c-aud').onclick = pickAudience;
function pickAudience() {
  A.openPicker({
    title: '이 글을 볼 친구', okLabel: '정하기', people: A.othersSorted(), selected: audience,
    onSubmit: async ids => {
      if (!ids.length) throw new Error('한 명 이상 골라 주세요.');
      audience = ids; renderCompose();
    },
  });
}
$('c-file').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  $('c-err').textContent = '사진 준비 중…';
  try { draftImg = await A.toJpeg(f, { max: 1280, quality: 0.85 }); $('c-err').textContent = ''; }
  catch (err) { $('c-err').textContent = err.message; }
  renderCompose();
});
$('c-img').addEventListener('click', e => { if (e.target.closest('#c-x')) { draftImg = null; renderCompose(); } });
$('compose').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('c-text').value.trim(), visibility = $('c-vis').value;
  if (!text && !draftImg) return;
  if (visibility === 'some' && !audience.length) return pickAudience();
  $('c-post').disabled = true; $('c-err').textContent = '';
  try {
    const d = await A.api('/api/posts', 'POST', { text, image: draftImg, visibility, audience: visibility === 'some' ? audience : [] });
    $('c-text').value = ''; $('c-text').style.height = ''; draftImg = null;
    if (!posts.some(p => p.id === d.post.id)) { posts.unshift(d.post); renderFeed(); }
  } catch (err) { $('c-err').textContent = err.message; }
  renderCompose();
});

// ---------- 피드 안의 버튼들 ----------
$('tl-view').addEventListener('click', async e => {
  const t = e.target;
  if (t.closest('#tl-back')) return show(null);
  const act = t.closest('[data-tl]');
  if (act) return act.dataset.tl === 'dm' ? A.openDM(who) : A.openProfile();
  const u = t.closest('[data-user]');
  if (u) return A.openCard(Number(u.dataset.user));
  const like = t.closest('[data-like]');
  if (like) {
    like.disabled = true;
    try { upsert((await A.api(`/api/posts/${like.dataset.like}/like`, 'POST')).post); } catch (err) { alertIn(like, err); }
    return;
  }
  const cm = t.closest('[data-cmore]');
  if (cm) {
    const id = Number(cm.dataset.cmore), p = posts.find(x => x.id === id);
    if (openComments.has(id)) openComments.delete(id); else openComments.add(id);
    if (p) upsert(p);
    return;
  }
  const sb = t.closest('[data-cstk]');
  if (sb) {
    const pnl = $('feed').querySelector(`[data-cstkpanel="${sb.dataset.cstk}"]`), open = pnl.hidden;
    closeCStk();
    if (open) { renderCStk(pnl); pnl.hidden = false; sb.setAttribute('aria-expanded', 'true'); }
    return;
  }
  const cp = t.closest('[data-cpack]');
  if (cp) { localStorage.setItem('stkPack', cp.dataset.cpack); renderCStk(cp.closest('.c-stkpanel')); return; }
  const cs = t.closest('[data-csend]');
  if (cs) {
    const pnl = cs.closest('.c-stkpanel'), postId = pnl.dataset.cstkpanel;
    closeCStk();
    try { upsert((await A.api(`/api/posts/${postId}/comments`, 'POST', { sticker: cs.dataset.csend })).post); } catch (err) { alertIn(pnl, err); }
    return;
  }
  const cf = t.closest('[data-cfocus]');
  if (cf) return $('feed').querySelector(`[data-cform="${cf.dataset.cfocus}"] input`)?.focus();
  const pd = t.closest('[data-pdel]');
  if (pd) {
    if (!window.confirm('이 글을 지우시겠습니까? 사진과 댓글도 함께 지워집니다.')) return;
    try { await A.api('/api/posts/' + pd.dataset.pdel, 'DELETE'); posts = posts.filter(p => p.id !== Number(pd.dataset.pdel)); renderFeed(); }
    catch (err) { alertIn(pd, err); }
    return;
  }
  const cd = t.closest('[data-cdel]');
  if (cd) {
    try { upsert((await A.api('/api/comments/' + cd.dataset.cdel, 'DELETE')).post); } catch (err) { alertIn(cd, err); }
  }
});
$('feed').addEventListener('submit', async e => {
  const f = e.target.closest('[data-cform]');
  if (!f) return;
  e.preventDefault();
  const input = f.querySelector('input'), text = input.value.trim();
  if (!text) return;
  f.querySelector('button').disabled = true;
  try { input.value = ''; upsert((await A.api(`/api/posts/${f.dataset.cform}/comments`, 'POST', { text })).post); }
  catch (err) { input.value = text; alertIn(f, err); f.querySelector('button').disabled = false; }
});
function alertIn(el, err) {
  const post = el.closest('.post');
  let n = post?.querySelector('.p-err');
  if (post && !n) { n = document.createElement('p'); n.className = 'err p-err'; post.append(n); }
  if (n) n.textContent = err.message;
}
$('tl-more').onclick = load;
$('tl-scroll').addEventListener('scroll', () => {
  const s = $('tl-scroll');
  if (s.scrollHeight - s.scrollTop - s.clientHeight < 400) load();
});

// 누군가 탈퇴하면 글·댓글·좋아요가 바뀌니 처음부터 다시 불러와요.
const reload = goneId => show(who === goneId ? null : who);
$('tl-mine').onclick = () => show(A.me.id);
window.Timeline = { show, onFeed, refreshNames, reload };
}
