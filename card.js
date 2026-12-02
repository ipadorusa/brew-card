// 브루 카드: 주소 # 뒤의 레시피(FORMAT.md v1)를 풀어 폰용 카드로 보여준다. index.html이 읽는다.

import { isNum as num, cardOf, scaleCard, zp6Of, dripperLabel } from './brew-core.js';
import { registerSW } from './pwa.js';

const $ = (id) => document.getElementById(id);
const KEY = 'brewcard.recent';
const MAX_RECENT = 10;
const DOSE_KEY = 'brewcard.doses';

function savedDose(hash, original) {
  if (!num(original) || original <= 0) return original;
  try {
    const g = JSON.parse(localStorage.getItem(DOSE_KEY) || '{}')?.[hash]?.g;
    return num(g) && g >= Math.min(8, original) && g <= Math.max(20, original) ? g : original;
  } catch { return original; }
}

function rememberDose(hash, original, g) {
  if (!hash || !num(original) || original <= 0 || !num(g)) return;
  try {
    const stored = JSON.parse(localStorage.getItem(DOSE_KEY) || '{}');
    const entries = Object.entries(stored && typeof stored === 'object' ? stored : {})
      .filter(([key, value]) => key !== hash && num(value?.g) && num(value?.at))
      .sort((a, b) => b[1].at - a[1].at).slice(0, 49);
    if (g !== original) entries.unshift([hash, { g, at: Date.now() }]);
    localStorage.setItem(DOSE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* 저장할 수 없어도 카드는 사용할 수 있다 */ }
}

// ---------- 디코드 (FORMAT.md v1) ----------
function b64urlBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
// 주소 상한(620자)보다 한참 넉넉하게 잡은 한도. 이보다 크면 잘못되었거나 악의적으로 부풀린 주소로 보고 읽지 않는다.
const MAX_PAYLOAD_CHARS = 4000, MAX_JSON_CHARS = 64 * 1024;
async function decodePayload(p) {
  if (p.length > MAX_PAYLOAD_CHARS) throw new Error('payload too long');
  const reader = new Blob([b64urlBytes(p)]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const dec = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += dec.decode(value, { stream: true });
    if (text.length > MAX_JSON_CHARS) { await reader.cancel(); throw new Error('payload too large'); }
  }
  return JSON.parse(text + dec.decode());
}
const str = (v) => (v == null ? '' : String(v));

// ---------- 표기 ----------
const r1 = (x) => String(Math.round(x * 10) / 10);
function grindText(c, z) {
  const a = Array.isArray(c) ? c : [c, c];
  if (!num(a[0]) || !num(a[1])) return '';
  const f = (fn) => (a[0] === a[1] ? fn(a[0]) : fn(a[0]) + '~' + fn(a[1]));
  return `코만단테 ${f(String)}클릭 ≈ ${f((x) => r1(x * 30))}µm (ZP6\u00a0${z || f(zp6Of)})`; // \u00a0: 이름과 값 사이에서 줄이 안 바뀌게
}
function waterText(o) {
  const parts = [];
  if (num(o.w)) parts.push((num(o.i) || o.t === 'ICE' ? '뜨거운 물 ' : '물 ') + o.w + 'g');
  if (num(o.i)) parts.push('얼음 ' + o.i + 'g');
  if (num(o.p)) parts.push('바이패스 ' + o.p + 'g');
  return parts.join(' + ');
}
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
const join = (a, sep) => a.filter(Boolean).join(sep);

// ---------- 최근 카드 ----------
function loadRecent() { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
// 최근 카드 행에 쓰는 d는 화면에 보이는 이름이다(SOLO SPIN은 QR의 d가 SOLO이므로 카드에서 가려 저장한다). 옛 저장분은 카드를 다시 열 때 고쳐진다.
function saveRecent(h, c) {
  const o = c.o;
  try {
    const list = loadRecent().filter((x) => x && x.h !== h);
    list.unshift({ h, b: str(o.b), r: str(o.r), d: dripperLabel(c), t: str(o.t), ts: Date.now() });
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch (e) { /* 저장 불가(사생활 보호 모드 등) */ }
}

// ---------- 화면 ----------
let card = null, cur = -1, routeToken = 0, cardHash = '';
function show(id) { for (const s of ['home', 'err', 'card']) $(s).hidden = s !== id; window.scrollTo(0, 0); }

async function route() {
  const token = ++routeToken;
  const h = location.hash.replace(/^#/, '').replace(/\s+/g, '');
  if (!h) { card = null; renderHome(); return; }
  const dot = h.indexOf('.');
  const ver = dot > 0 ? h.slice(0, dot) : '';
  if (ver !== '1') {
    return showErr(/^\d+$/.test(ver)
      ? `이 카드는 새 형식(v${ver})이라 지금 화면에서는 열 수 없어요. 인터넷에 연결된 상태에서 잠시 뒤 다시 열어 주세요.`
      : '주소 형식이 맞지 않아요. QR을 다시 스캔해 주세요.');
  }
  if (typeof DecompressionStream === 'undefined') {
    return showErr('이 브라우저에서는 브루 카드를 열 수 없어요. Safari나 브라우저를 최신 버전으로 업데이트한 뒤 다시 열어 주세요.');
  }
  let c;
  try { c = cardOf(await decodePayload(h.slice(dot + 1))); }
  catch (e) { if (token === routeToken) showErr('카드를 읽지 못했어요. 주소가 잘렸을 수 있어요. QR을 다시 스캔해 주세요.'); return; }
  if (token !== routeToken) return;
  try { saveRecent(h, c); openCard(c, h); }
  catch (e) { showErr('카드를 열지 못했어요. 카드 내용이 잘못됐을 수 있어요. QR을 다시 스캔해 주세요.'); } // 형식이 틀린 값 때문에 화면이 비어 버리지 않게
}
function showErr(msg) { card = null; $('errMsg').textContent = msg; document.title = '브루 카드'; show('err'); }

function renderHome() {
  document.title = '브루 카드';
  const list = loadRecent(), ul = $('recent');
  ul.textContent = '';
  for (const x of list) {
    const li = el('li'), a = el('a');
    a.href = '#' + x.h;
    a.append(el('b', null, join([x.b, x.r], ' · ') || '이름 없는 카드'), el('span', null, join([x.d, x.t], ' · ')));
    li.append(a); ul.append(li);
  }
  $('homeEmpty').hidden = list.length > 0;
  $('homeList').hidden = list.length === 0;
  show('home');
}

// "← 원두 노트" 링크: 원두 노트(library.js)가 카드로 넘기기 직전 sessionStorage 'fromLib'에 남긴 그 화면의 주소를 읽는다.
// 같은 origin의 http(s) 주소이고 경로가 /library.html로 끝날 때만 링크로 보인다. 값은 지우지 않아(최근 카드로 옮겨도 같은 링크) history.back()은 쓰지 않는다.
// 읽기 실패·값 없음·검증 실패는 모두 링크 숨김이고, 어떤 경우에도 카드 열기를 막지 않는다.
function libBackHref() {
  try {
    const v = sessionStorage.getItem('fromLib');
    if (!v) return '';
    const u = new URL(v, location.href);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === location.origin && /\/library\.html$/.test(u.pathname) ? u.href : '';
  } catch (e) { return ''; }
}
function showLibBack() {
  try {
    const a = $('libBack'), href = libBackHref();
    if (href) a.href = href;
    a.hidden = !href;
  } catch (e) { /* 링크 없이도 카드는 쓸 수 있다 */ }
}

// 제목 아래 줄: 드리퍼 이름은 크게, ICE/HOT은 색 칩으로, 레시피 번호는 작게. 값이 비면 그 부분만 뺀다(FORMAT.md의 d·t·id는 선택). 값은 모두 textContent로만 넣는다.
function renderSub(d, o) {
  const sub = $('hSub'), t = str(o.t), id = str(o.id), kids = [];
  if (d) kids.push(el('span', 'dr', d));
  if (t === 'ICE' || t === 'HOT') kids.push(el('span', 'badge ' + (t === 'ICE' ? 'ice' : 'hot'), t));
  else if (t) kids.push(el('span', null, t)); // ICE·HOT이 아닌 값도 예전처럼 글자로는 보인다
  if (id) kids.push(el('span', 'rid', '레시피 ' + id));
  sub.textContent = '';
  kids.forEach((k, i) => { if (i) sub.append(' '); sub.append(k); });
  sub.hidden = !kids.length;
}

function openCard(c, hash) {
  // 카드가 이미 열려 있다가(첫 열기가 아니라) 다른 카드로 바뀐 경우: 같은 문서 안 링크(형제 레시피)·뒤로 가기. 눌린 링크가 사라져 포커스가 body로 가므로 새 카드의 제목으로 옮긴다.
  const moved = !!cardHash && cardHash !== hash && !$('card').hidden;
  card = c; cardHash = hash; cur = -1; dose = savedDose(hash, c.o.g);
  const o = c.o, d = dripperLabel(c);
  document.title = join([o.b, join([d, o.t], ' ')], ' · ') || '브루 카드';
  $('hTitle').textContent = join([o.b, o.r], ' · ');
  renderSub(d, o);
  showLibBack();
  renderSibs(hash);
  $('tt').textContent = o.tt ? '총 시간 ' + o.tt : '';
  $('tt').hidden = !o.tt;
  $('adj').textContent = o.a ? '첫 잔 후 조정: ' + o.a : '';
  $('live').textContent = '';
  draw();
  show('card');
  mark(-1);
  if (moved) focusTitle();
}
function focusTitle() {
  try { const t = $('hTitle'); t.setAttribute('tabindex', '-1'); t.focus(); } catch (e) { /* 포커스를 못 옮겨도 카드는 열려 있다 */ }
}

// ---------- 같은 원두의 다른 레시피 ----------
// 원두 노트(library.js openCard)가 카드로 넘기기 직전 sessionStorage 'sibs'에 남긴 "그 원두의 모든 레시피" 목록(행 이름·ICE/HOT·원두 g·총 시간·구분 태그·카드 주소)을 읽는다.
// 지금 카드의 주소가 목록 어느 항목의 hash와 같을 때만 보인다(QR로 직접 연 카드·다른 원두의 카드에는 안 나온다. fromLib와 같은 구조).
// 값은 지우지 않아(다른 레시피로 옮겨도 같은 목록) 읽기 실패·값 없음·깨진 JSON·모양이 다른 항목은 조용히 건너뛰고, 어떤 경우에도 카드 열기를 막지 않는다.
const SIB_HASH = /^#1\.[\w-]+$/; // 카드 주소(#1.<base64url>)만 링크로 만든다
const MAX_SIBS = 40;
function sibsOf(hash) {
  try {
    const list = JSON.parse(sessionStorage.getItem('sibs') || 'null');
    if (!Array.isArray(list)) return null;
    const items = list
      .filter((x) => x && typeof x === 'object' && typeof x.row === 'string' && x.row && (x.t === 'ICE' || x.t === 'HOT') && typeof x.hash === 'string' && SIB_HASH.test(x.hash))
      .slice(0, MAX_SIBS)
      .map((x) => ({ row: x.row.slice(0, 40), t: x.t, g: num(x.g) ? x.g : null, tt: str(x.tt).slice(0, 30), tag: str(x.tag).slice(0, 40), hash: x.hash }));
    const here = items.find((x) => x.hash === '#' + hash);
    return here ? { here, items: items.filter((x) => x.hash !== here.hash) } : null;
  } catch (e) { return null; }
}
// 링크 글자: "ICE 19g · 2:30 · 구분 태그"
const sibText = (x) => join([x.t + (x.g != null ? ' ' + x.g + 'g' : ''), x.tt, x.tag], ' · ');
// 링크 주소는 '#1.…' 그대로다: 문서 경로가 /index.html이든 /이든 같은 문서 안 해시 이동이라 hashchange → route()가 이어 받는다.
function sibRow(label, items) {
  const row = el('div', 'sib-row');
  row.append(el('span', 'sib-lbl', label));
  for (const x of items) { const a = el('a', null, sibText(x)); a.href = x.hash; row.append(a); }
  return row;
}
function renderSibs(hash) {
  const box = $('sibs');
  if (!box) return; // 옛 index.html(#sibs 없음)과 새 card.js가 섞여도 카드는 열린다
  try {
    box.textContent = '';
    const s = sibsOf(hash);
    box.hidden = !s || !s.items.length;
    if (box.hidden) return;
    box.append(el('h2', null, '같은 원두의 다른 레시피'));
    // 같은 드리퍼: 반대 음료(ICE↔HOT)가 먼저, 같은 음료의 다른 레시피(같은 칸에 둘 이상일 때)가 뒤에
    const same = s.items.filter((x) => x.row === s.here.row).sort((a, b) => (a.t === s.here.t) - (b.t === s.here.t));
    if (same.length) box.append(sibRow('같은 드리퍼', same));
    const others = new Map();
    for (const x of s.items) if (x.row !== s.here.row) others.set(x.row, [...(others.get(x.row) || []), x]);
    if (others.size) {
      const more = el('details', 'sib-more');
      more.append(el('summary', null, '다른 드리퍼'));
      for (const [row, xs] of others) more.append(sibRow(row, xs));
      box.append(more);
    }
  } catch (e) { box.textContent = ''; box.hidden = true; } // 목록 때문에 카드가 비면 안 된다
}

// ---------- 원두량 바꾸기 (계산은 brew-core.js scaleCard) ----------
const G_MIN = 8, G_MAX = 20;
let dose = null, shown = null;
function setDose(g) {
  if (!card || !num(g) || g === dose) return;
  dose = g;
  rememberDose(cardHash, card.o.g, g);
  const k = cur;
  draw();
  mark(k);
  $('live').textContent = `원두 ${g}g 기준으로 바꿨어요.`;
}
// 14.5g 같은 원래 값에서도 정수 g으로 움직이고, 범위(8~20g, 원래 값이 밖이면 그 값까지)를 넘지 않는다.
const gLo = () => Math.min(G_MIN, card.o.g), gHi = () => Math.max(G_MAX, card.o.g);
$('bMinus').addEventListener('click', () => card && setDose(Math.max(gLo(), Math.ceil(dose) - 1)));
$('bPlus').addEventListener('click', () => card && setDose(Math.min(gHi(), Math.floor(dose) + 1)));
$('bReset').addEventListener('click', () => setDose(card && card.o.g));

function draw() {
  const c = shown = scaleCard(card, dose), o = c.o, g0 = card.o.g, changed = num(g0) && dose !== g0;
  const sc = $('scale');
  sc.hidden = !num(g0);
  if (num(g0)) {
    $('gOut').textContent = dose + 'g';
    $('bMinus').disabled = dose <= gLo();
    $('bPlus').disabled = dose >= gHi();
    $('bReset').hidden = !changed;
  }
  const sn = $('scaleNote');
  sn.hidden = !changed;
  sn.textContent = changed
    ? `원래 ${g0}g 레시피를 ${dose}g에 맞춰 물${num(o.i) ? '·얼음' : ''}을 비율대로 ${dose < g0 ? '줄였어요' : '늘렸어요'}. 시각·분쇄·온도는 그대로예요.`
      + (Math.abs(dose - g0) >= 3 ? ' 3g 넘게 바꾸면 추출 시간이 달라질 수 있어요. 맛을 보고 분쇄를 1클릭씩 고쳐 주세요.' : '')
    : '';

  const spec = $('spec'); spec.textContent = '';
  const doseEl = el('div', 'dose' + (changed ? ' chg' : ''), num(o.g) ? o.g + 'g' : '—'); doseEl.append(el('small', null, '원두'));
  const gp = el('p', 'grind');
  const gt = (o.c != null && grindText(o.c, o.z)) || '분쇄 정보 없음', cut = gt.indexOf(' (');
  if (cut > 0) gp.append(el('span', null, gt.slice(0, cut)), ' ', el('span', 'zp', gt.slice(cut + 1))); else gp.textContent = gt;
  // 온도는 따로 감싸 크고 굵게 보이게 한다(index.html .spec .temp b). 비율 표기는 보통 크기.
  const tp = el('p', 'temp');
  if (num(o.T)) tp.append(el('b', null, o.T + '℃'));
  if (o.ra) tp.append((num(o.T) ? ' · ' : '') + '비율 ' + o.ra);
  spec.append(doseEl, gp, tp);
  const row = el('div', 'row'), wt = waterText(o);
  if (wt) { const s = el('span'); s.append(el('b', null, wt)); row.append(s); }
  if (o.f) row.append(el('span', null, '필터 ' + o.f));
  if (row.childNodes.length) spec.append(row);

  const ol = $('steps'); ol.textContent = '';
  let prev = 0;
  c.steps.forEach((s, k) => {
    const li = el('li'), b = el('button', 'step');
    b.type = 'button'; b.dataset.k = k;
    b.append(el('span', 'tm', s.label || '—'));
    if (s.valve != null) b.append(el('span', 'badge vb ' + (s.valve ? 'o' : 'c'), s.valve ? '열림' : '닫힘'));
    b.append(el('span', 'act', s.act));
    const g = el('span', 'g', s.g == null ? '' : s.g + 'g');
    if (s.g != null && prev != null && s.g > prev && k > 0) g.append(el('small', null, '+' + (s.g - prev) + 'g'));
    b.append(g);
    b.setAttribute('aria-label', join([s.label, s.valve === 0 ? '밸브 닫힘' : s.valve === 1 ? '밸브 열림' : '', s.g != null ? '누적 ' + s.g + 'g' : '', s.act], ', '));
    li.append(b); ol.append(li);
    prev = s.g;
  });
}

// 단계 표시: 다른 단계를 누르면 그 단계로, 지금 단계를 다시 누르면 다음 단계로 (마지막이면 해제)
function mark(k) {
  cur = k;
  document.querySelectorAll('#steps .step').forEach((b, i) => {
    b.classList.toggle('cur', i === cur);
    if (i === cur) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
  });
  const s = shown && shown.steps[cur];
  $('live').textContent = s ? `${cur + 1}단계: ${join([s.label, s.g != null ? s.g + 'g' : '', s.act], ', ')}` : '';
}
$('steps').addEventListener('click', (e) => {
  const b = e.target.closest('.step');
  if (!b || !card) return;
  const k = +b.dataset.k;
  if (k !== cur) mark(k);
  else {
    const n = k + 1 < card.steps.length ? k + 1 : -1;
    mark(n);
    if (n >= 0) document.querySelectorAll('#steps .step')[n].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
});

// ---------- 화면 켜두기 (선택) ----------
let wl = null, wantWake = false;
function note(msg) { const n = $('note'); n.textContent = msg; n.hidden = !msg; }
async function wake() {
  try {
    if (!wl || wl.released) wl = await navigator.wakeLock.request('screen');
    if (!wantWake) { releaseWake(); return; }
    note('');
  } catch (e) { note('화면 켜두기를 켜지 못했어요. 저전력 모드라면 꺼 주세요.'); }
}
function releaseWake() { const w = wl; wl = null; if (w && !w.released) w.release().catch(() => {}); }
if ('wakeLock' in navigator) {
  const bw = $('bWake');
  bw.hidden = false;
  bw.addEventListener('click', () => {
    wantWake = !wantWake;
    bw.setAttribute('aria-pressed', String(wantWake));
    if (wantWake) wake(); else { releaseWake(); note(''); }
  });
  document.addEventListener('visibilitychange', () => { if (wantWake && document.visibilityState === 'visible') wake(); });
}

// ---------- 연결 ----------
$('bClear').addEventListener('click', () => { try { localStorage.removeItem(KEY); } catch (e) {} renderHome(); });
document.querySelectorAll('a.home').forEach((a) => a.addEventListener('click', (e) => {
  e.preventDefault(); history.pushState(null, '', location.pathname + location.search); route();
}));
window.addEventListener('hashchange', route);
registerSW();
route();
