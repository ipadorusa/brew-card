// 원두 노트: 비공개 저장소(my-coffe-recipe)의 beans/·recipes/를 GitHub API로 읽어 보여준다.
// 이 파일과 페이지는 공개 저장소에 올라가지만 내용은 없다. 내용은 이 기기에 저장한 읽기 전용 토큰으로만 읽는다.
// 개발용: library.html?local=../ 이면 GitHub 대신 같은 서버의 ../beans/, ../recipes/를 읽는다.

import { tablesIn, splitRow, clean, parseBeanText, NON_BEAN, roastAge, saleStatus, zp6Of } from './brew-core.js';
import { registerSW } from './pwa.js';
import { recipeEvidence, bagHistory, bagAge, dripperChoice } from './bean-details.js';

const KEY = 'coffee-lib:';
const DEFAULT_REPO = 'ipadorusa/my-coffe-recipe';
const DOC_NAMES = {
  'recipes/v60-switch.md': 'V60 Switch 레시피',
  'recipes/orea.md': 'OREA O1 레시피',
  'recipes/graycano.md': '그레이카노 레시피',
  'recipes/v60.md': 'V60 레시피',
  'recipes/solo.md': 'SOLO 레시피',
  'recipes/blends-and-bean-guide.md': '블렌드 · 원두 가이드',
  'recipes/REVIEW.md': '브루잉 챔피언 검토',
  'beans/TEMPLATE.md': '원두 파일 양식',
};

const $ = (id) => document.getElementById(id);
const view = $('view');

// ---------- 저장 ----------

function load(k, fallback = null) {
  try { const v = localStorage.getItem(KEY + k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}
function save(k, v) {
  try { localStorage.setItem(KEY + k, JSON.stringify(v)); return true; } catch { return false; }
}
function drop(k) { try { localStorage.removeItem(KEY + k); } catch { /* 없음 */ } }
// 저장된 키 중 KEY + prefix 로 시작하는 것(전체 키 이름)
function keysWith(prefix) {
  try { return Object.keys(localStorage).filter((k) => k.startsWith(KEY + prefix)); } catch { return []; }
}
function cacheKeys() { return keysWith('blob:'); }
function rm(fullKey) { try { localStorage.removeItem(fullKey); } catch { /* 없음 */ } }

const cfg = () => ({ repo: DEFAULT_REPO, branch: 'main', token: '', ...load('cfg', {}) });

// ---------- 데이터 소스 ----------

// e.kind: 'auth' 401 · 'rate' 요청 한도(429, x-ratelimit-remaining: 0, retry-after) · 'perm' 403(한도 아님)·404 · 'server' 5xx · 'client' 그 밖의 4xx.
// 우선순위는 rate → auth → perm → server → client. HTTP가 아닌 예외에는 kind가 없다.
function kindOf(status, rateLimited) {
  if (rateLimited || status === 429) return 'rate';
  if (status === 401) return 'auth';
  if (status === 403 || status === 404) return 'perm';
  if (status >= 500) return 'server';
  return 'client';
}

class HttpError extends Error {
  constructor(status, msg, { rateLimited = false, kind } = {}) {
    super(msg);
    this.status = status;
    this.rateLimited = !!rateLimited || status === 429;
    this.kind = kind ?? kindOf(status, this.rateLimited);
  }
}

// 응답은 왔지만 읽을 수 없는 경우(JSON·base64 해독 실패, 모양이 다름). 인터넷 연결 문제와 구분해 보여 준다.
class ResponseError extends Error {}

function httpMessage(status, kind) {
  if (kind === 'rate') return 'GitHub 요청 한도에 걸렸어요. 잠시 뒤 ↻를 눌러 주세요.';
  if (kind === 'auth') return '토큰이 맞지 않거나 만료됐어요.';
  if (status === 404) return '저장소를 찾을 수 없어요. 토큰에 이 저장소 읽기 권한이 있는지 확인해 주세요.';
  if (kind === 'perm') return 'GitHub이 요청을 막았어요. 토큰에 이 저장소 읽기 권한이 있는지 확인해 주세요.';
  if (kind === 'server') return `GitHub 서버가 응답하지 못했어요(${status}). 잠시 뒤 ↻를 눌러 주세요.`;
  return `GitHub 응답 ${status}`;
}

// 사람이 읽는 일반 글자(호출자가 esc). 설정 링크는 호출자가 따로 그린다.
function plainError(e) {
  if (e instanceof HttpError) return e.message;
  if (e instanceof ResponseError) return '응답을 읽지 못했어요. 잠시 뒤 ↻를 눌러 주세요.';
  return '인터넷에 연결되지 않았어요.';
}

const localBase = (() => {
  const v = new URLSearchParams(location.search).get('local');
  return v && /^(\.\.\/|\.\/|\/)/.test(v) ? (v.endsWith('/') ? v : v + '/') : null;
})();

// 시험용: localhost에서만 ?api=/경로 로 같은 서버의 가짜 API를 쓴다. 공개 사이트에서는 늘 api.github.com.
const apiBase = (() => {
  const v = new URLSearchParams(location.search).get('api');
  return v && v.startsWith('/') && /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? v.replace(/\/$/, '') : 'https://api.github.com';
})();

async function gh(path, body, method = body ? 'POST' : 'GET') {
  const { token } = cfg();
  const res = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (!res.ok) {
    const header = (name) => String(res.headers?.get?.(name) ?? '').trim();
    const rateLimited = res.status === 429 || header('x-ratelimit-remaining') === '0' || header('retry-after') !== '';
    const kind = kindOf(res.status, rateLimited);
    throw new HttpError(res.status, httpMessage(res.status, kind), { rateLimited, kind });
  }
  if (res.status === 204) return null;
  try { return await res.json(); } catch (e) { throw e?.name === 'SyntaxError' ? new ResponseError('json') : e; }
}

// 파일 목록: [{path, sha}] (beans/*.md, recipes/*.md)
async function fetchTree() {
  if (localBase) {
    const files = [];
    for (const dir of ['beans', 'recipes']) {
      const html = await (await fetch(`${localBase}${dir}/`, { cache: 'no-store' })).text();
      for (const m of html.matchAll(/href="([^"?#/]+\.md)"/g)) {
        const name = decodeURIComponent(m[1]);
        files.push({ path: `${dir}/${name}`, sha: `local:${dir}/${name}` });
      }
    }
    return { sha: `local:${Date.now()}`, files };
  }
  const { repo, branch } = cfg();
  const t = await gh(`/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  if (!Array.isArray(t?.tree)) throw new ResponseError('tree');
  const files = t.tree
    .filter((x) => x.type === 'blob' && /^(beans|recipes)\/[^/]+\.md$/.test(x.path))
    .map((x) => ({ path: x.path, sha: x.sha }));
  return { sha: t.sha, files };
}

function b64ToText(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
  return new TextDecoder().decode(bytes);
}

// ---------- 오프라인 사본 ----------
// blob:<sha> 는 파일 내용, latest:<저장소>@<브랜치>:<경로> 는 그 경로에 마지막으로 받아 둔 sha다.
// 새 blob을 받지 못해도(오프라인·한도·서버 오류) 그 경로의 마지막 blob으로 연다.

const blobStored = (sha) => { try { return localStorage.getItem(KEY + 'blob:' + sha) !== null; } catch { return false; } };
const latestKey = (path, c = cfg()) => `latest:${c.repo}@${c.branch}:${path}`;

// 새 sha의 blob이 없을 때 쓸 이 경로의 이전 내용 { sha: 이전 sha, text }. 없으면 null.
function oldCopy(path, sha, c = cfg()) {
  const prev = load(latestKey(path, c));
  if (typeof prev !== 'string' || prev === sha) return null;
  const text = load(`blob:${prev}`);
  return typeof text === 'string' ? { sha: prev, text } : null;
}
function hasOldCopy(path, sha) {
  const prev = load(latestKey(path));
  return typeof prev === 'string' && prev !== sha && blobStored(prev);
}
function rememberLatest(path, sha, c = cfg()) {
  const k = latestKey(path, c);
  if (load(k) !== sha) save(k, sha);
}

// latest를 두기 전의 판이 tree·blob만 남긴 기기: 그 목록의 경로→sha 쌍으로 빠진 latest를 채운다(blob이 실제로 있는 것만).
// 그래야 목록이 새 sha로 바뀐 뒤 새 파일을 못 받아도 이미 받아 둔 blob으로 열 수 있다. 이미 있는 latest는 건드리지 않는다.
function migrateLatest(tree, c = cfg()) {
  for (const f of Array.isArray(tree?.files) ? tree.files : []) {
    if (typeof f?.path !== 'string' || typeof f?.sha !== 'string') continue;
    const k = latestKey(f.path, c);
    if (load(k) == null && blobStored(f.sha)) save(k, f.sha);
  }
}

// 새 목록에 없고 어느 경로의 latest도 아닌 blob을 지운다(저장 공간이 모자랄 때). 지운 개수를 돌려준다.
function evictUnused() {
  const keep = new Set((state.tree?.files || []).map((f) => KEY + 'blob:' + f.sha));
  for (const k of keysWith('latest:')) {
    const sha = load(k.slice(KEY.length));
    if (typeof sha === 'string') keep.add(KEY + 'blob:' + sha);
  }
  let n = 0;
  for (const k of cacheKeys()) if (!keep.has(k)) { rm(k); n++; }
  return n;
}

// blob과 경로별 latest를 저장한다. 공간이 모자라 실패하면 쓸모없는 blob을 지우고 한 번만 다시 시도한다.
function storeBlob(path, sha, text, c) {
  let ok = save(`blob:${sha}`, text);
  if (!ok) { evictUnused(); ok = save(`blob:${sha}`, text); }
  if (ok) save(latestKey(path, c), sha);
  return ok;
}

// 새 목록의 모든 파일이 실제로 저장된 것을 확인한 뒤에만, 목록에 없는 blob·latest를 지운다. 하나라도 비면 건너뛴다(다음 동기화 때 다시).
function pruneBlobs(tree) {
  if (!tree.files.length || !tree.files.every((f) => typeof load(`blob:${f.sha}`) === 'string')) return false;
  const keepBlob = new Set(tree.files.map((f) => KEY + 'blob:' + f.sha));
  for (const k of cacheKeys()) if (!keepBlob.has(k)) rm(k);
  const c = cfg();
  const keepLatest = new Set(tree.files.map((f) => KEY + latestKey(f.path, c)));
  for (const k of keysWith('latest:')) if (!keepLatest.has(k)) rm(k);
  return true;
}

// 토큰 지우기: blob·latest 모두. 저장소 변경: latest만(옛 blob은 새 목록을 다 받은 뒤 pruneBlobs가 지운다).
function dropCopies({ blobs = true } = {}) {
  for (const k of keysWith('latest:')) rm(k);
  if (blobs) for (const k of cacheKeys()) rm(k);
}

// 원두 추가 화면의 임시 저장은 저장소·브랜치마다 따로 둔다(draft:<저장소>@<브랜치>). repo를 주면 그 저장소 것만,
// 없으면 전부 지운다. 임시 저장이 저장소별로 나뉘기 전의 전역 draft 키는 어느 쪽이든 지운다(읽지는 않는다).
const draftKeyOf = (c = cfg()) => `draft:${c.repo}@${c.branch}`;
function dropDrafts(repo) {
  drop('draft');
  for (const k of keysWith(repo ? `draft:${repo}@` : 'draft:')) rm(k);
}

// 경로마다 readFile이 마지막으로 돌려준 사본 { sha, text, fallback(이전에 받아 둔 내용인가) }.
// 화면은 그린 직후 noteRendered로 자기가 그린 것만 rendered(지금 화면에 실제로 그려진 사본)에 옮긴다. 미리 받기·나이 계산 같은
// 화면 밖 읽기는 rendered를 바꾸지 않으므로, "새 blob은 저장됐지만 화면은 아직 이전 내용"인 때를 저장 상태가 아니라 이 기록으로 알아낸다.
const served = new Map();
const rendered = new Map();
// gen: 읽기를 시작한 때의 설정 세대. 그 사이 설정이 바뀌었으면(토큰 지우기 포함) 늦게 온 본문을 기록하지 않는다.
const serve = (path, sha, text, fallback, gen = cfgGen) => { if (gen === cfgGen) served.set(path, { sha, text, fallback }); return text; };

const pending = new Map();
async function readFile(path) {
  const f = state.tree?.files.find((x) => x.path === path);
  if (!f) throw new HttpError(404, `파일이 없어요: ${path}`);
  if (localBase) return (await fetch(`${localBase}${path}`, { cache: 'no-store' })).text();
  const gen0 = cfgGen;
  const hit = load(`blob:${f.sha}`);
  if (hit != null) { rememberLatest(path, f.sha); return serve(path, f.sha, hit, false, gen0); }
  // 같은 세대의 같은 파일만 한 요청으로 합친다. 설정(토큰·저장소)이 바뀐 뒤의 읽기는 옛 세대의 요청(옛 토큰, 결과도 저장되지 않는다)에
  // 얹히지 않고 새로 받는다. 끝난 요청은 자기가 등록한 항목만 지운다.
  const id = `${cfgGen}\n${f.sha}\n${path}`;
  let p = pending.get(id);
  if (!p) {
    p = downloadBlob(path, f.sha).finally(() => { if (pending.get(id) === p) pending.delete(id); });
    pending.set(id, p);
  }
  const r = await p;
  return serve(path, r.sha, r.text, r.fallback, gen0);
}

// 화면이 path의 text를 그렸다. readFile이 방금 돌려준 사본과 같은 글자일 때만(그 사이 다른 읽기가 덮었을 수 있다) 기록하고,
// 이전 내용인지 여부가 바뀌었으면 상태줄을 다시 그린다. 시험에서 readFile을 바꿔 끼운 화면은 기록이 없다.
function noteRendered(path, text) {
  const was = !!rendered.get(path)?.fallback;
  const s = served.get(path);
  if (s && s.text === text) rendered.set(path, { sha: s.sha, fallback: s.fallback }); else rendered.delete(path);
  if (was !== !!rendered.get(path)?.fallback) setStatus();
}

// 받은 결과 { text, sha(내용의 sha), fallback }. 새 내용을 못 받아 이전에 받아 둔 내용으로 연 것이면 fallback이다.
async function downloadBlob(path, sha) {
  const asked = cfg(), gen = cfgGen;
  // 받는 사이 토큰·저장소가 바뀌었거나 토큰을 지웠으면 늦게 온 응답은 저장하지 않는다(지운 비공개 내용이 다시 저장되지 않게).
  const same = () => gen === cfgGen && sameCfg(asked, cfg());
  let text;
  try {
    const b = await gh(`/repos/${asked.repo}/git/blobs/${sha}`);
    try { text = b.encoding === 'base64' ? b64ToText(b.content) : b.content; } catch { throw new ResponseError('blob'); }
    if (typeof text !== 'string') throw new ResponseError('blob');
  } catch (e) {
    const old = same() ? oldCopy(path, sha, asked) : null;
    if (old == null) throw e;
    setStatus(); // 이전에 받아 둔 내용으로 연다는 표시
    return { text: old.text, sha: old.sha, fallback: true };
  }
  if (same()) { storeBlob(path, sha, text, asked); setStatus(); }
  return { text, sha, fallback: false };
}

// ---------- 상태와 동기화 ----------

const state = { tree: load('tree'), syncing: false, caching: false, error: null, errorKind: null, restore: null };
if (!localBase) migrateLatest(state.tree); // 시작할 때: 옛 판이 남긴 저장 상태의 빠진 latest를 채운다
let prefetchRun = 0;
// route()가 화면을 바꿀 때마다 올린다. 파일을 기다리는 사이 다른 화면으로 옮겼으면 늦게 온 결과는 버린다.
let screen = 0;
// 설정 저장·토큰 지우기·저장소 변경 때마다 올린다. 동기화·받기·설정 화면의 늦은 결과는 세대가 같을 때만 반영한다.
let cfgGen = 0;
// 동기화 실행 번호(마지막 실행만 결과를 반영한다)와 진행 중인 실행(같은 세대의 중복 호출은 하나로 합친다).
let syncRun = 0;
let inflight = null;
const sameCfg = (a, b) => a.token === b.token && a.repo === b.repo && a.branch === b.branch;

// 설정이 바뀌었다: 진행 중이던 동기화·미리 받기는 옛 것이 된다.
function bumpCfg() {
  cfgGen++; syncRun++; inflight = null; prefetchRun++;
  served.clear(); rendered.clear(); // 지운 연결의 본문을 메모리에도 남기지 않는다(늦게 끝나는 읽기는 serve가 세대로 거른다)
  state.syncing = false; state.caching = false;
  setStatus();
}

// 상태줄: 글자는 textContent(낭독 영역). 설정 링크는 따로 덧붙이고, 진행 숫자는 aria-hidden 스팬에만 둬서 파일마다 낭독되지 않게 한다.
// 글자가 그대로면 다시 그리지 않아 live 영역이 다시 낭독되지 않는다.
let painted = '';
function paintStatus(cls, text, { link = false, progress = '' } = {}) {
  const s = $('status');
  s.className = cls;
  const sig = `${text}\n${link ? 'L' : ''}${progress ? 'P' : ''}`;
  if (sig !== painted) {
    painted = sig;
    s.innerHTML = '';
    s.textContent = text;
    if (link) s.insertAdjacentHTML('beforeend', ' <a href="#/settings">⚙ 설정에서 새 토큰 넣기</a>');
    if (progress) s.insertAdjacentHTML('beforeend', ' <span id="statusProg" aria-hidden="true"></span>');
  }
  if (progress) $('statusProg').textContent = progress;
}

function setStatus() {
  if (localBase) { paintStatus('status', `개발 모드: ${localBase} 에서 읽는 중`); return; }
  if (state.syncing) { paintStatus('status', 'GitHub에서 받는 중…'); return; }
  const at = state.tree?.at ? new Date(state.tree.at) : null;
  const when = at ? at.toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const progress = state.caching && state.tree ? `${blobCounts(state.tree).stored}/${state.tree.files.length}` : '';
  if (state.error) {
    paintStatus('status warn', (at ? `${state.error} ${when}에 받은 내용을 보여줘요.` : state.error) + offlineStatus(), { link: state.errorKind === 'auth', progress });
    return;
  }
  paintStatus('status', (at ? `GitHub ${cfg().branch} · ${when} 기준` : '') + offlineStatus(), { progress });
}

function blobCounts(tree) {
  let stored = 0;
  for (const f of tree.files) if (blobStored(f.sha)) stored++;
  return { total: tree.files.length, stored };
}

function offlineStatus() {
  if (!state.tree) return '';
  if (state.caching) return ' · 오프라인 자료 저장 중'; // 진행 숫자는 setStatus가 aria-hidden 스팬에 따로 둔다
  const { total, stored } = blobCounts(state.tree);
  const treeStored = load('tree')?.sha === state.tree.sha;
  const old = oldCopyCount(state.tree);
  const oldNote = old ? ` · ${old}개 파일은 이전에 받아 둔 내용` : '';
  if (stored === total && total > 0 && treeStored) return ' · 오프라인 자료 모두 저장됨' + oldNote;
  return ` · 오프라인 자료 일부 저장됨 ${stored}/${total}${treeStored ? '' : ' (목록 저장 안 됨)'}${oldNote}`;
}

// 이전에 받아 둔 내용으로 열리거나 열려 있는 파일 수: 새 blob은 없고 이전 사본이 있는 파일(열면 이전 내용이 나온다)과,
// 지금 화면이 이전 내용으로 그린 파일(새 blob이 나중에 저장됐어도 화면이 다시 그려질 때까지는 이전 내용이 보인다).
function oldCopyCount(tree) {
  let n = 0;
  for (const f of tree.files) {
    const shown = rendered.get(f.path);
    if ((!blobStored(f.sha) && hasOldCopy(f.path, f.sha)) || (shown?.fallback && shown.sha !== f.sha)) n++;
  }
  return n;
}

// 지금 화면이 보여 주는 파일(원두 상세·문서). 아니면 null.
function viewedPath() {
  const m = /^#\/(bean|doc)\/(.+)$/.exec(location.hash);
  if (!m) return null;
  try { const arg = decodeURIComponent(m[2]); return m[1] === 'bean' ? `beans/${arg}` : arg; } catch { return null; }
}

// 지금 화면의 모양을 정하는 파일들: 원두 상세·문서는 그 파일, 원두 목록은 INDEX.md, 구매 후보는 WISHLIST.md, 그 밖은 없음.
function screenFiles() {
  const path = viewedPath();
  if (path !== null) return [path];
  const kind = location.hash.replace(/^#\/?/, '').split('/')[0];
  if (kind === 'wish') return ['beans/WISHLIST.md'];
  return ['docs', 'settings', 'add'].includes(kind) ? [] : ['beans/INDEX.md'];
}

// 화면이 이 목록의 새 사본이 아니라 이전에 받아 둔 사본으로 그려져 있나(새 사본이 이제 들어왔다면 다시 그려 바꿀 수 있다).
// 화면이 그린 사본의 기록(rendered)이 있으면 그것으로, 없으면(그리기 전·기록을 못 남긴 화면) 저장 상태로 본다: 새 blob은 없고 이전 사본이 있다.
function showsOldCopy(next, path) {
  const file = next.files.find((f) => f.path === path);
  if (!file || localBase) return false;
  const shown = rendered.get(path);
  // 기록이 있으면: 그린 사본이 새 사본이 아니고, 그 새 사본이 이제 저장돼 있을 때만 다시 그린다. 아직 못 받았다면 다시 그려도 같은
  // 이전 내용이 나올 뿐이라 동기화마다 화면(펼친 목록·입력 중인 검색)만 흐트러진다. 받기는 미리 받기가 이어서 시도한다.
  return shown ? shown.sha !== file.sha && blobStored(file.sha) : !blobStored(file.sha) && hasOldCopy(path, file.sha);
}

// 동기화가 끝난 뒤 지금 화면을 다시 그려야 하나. 입력 중인 폼(추가·설정)은 다시 그리지 않는다.
// 목록·가이드 화면은 목록이 바뀌었을 때, 원두 상세·문서는 그 파일의 sha가 바뀌었거나 목록에서 사라졌을 때.
// 이전에 받아 둔 내용으로 그린 화면은 sha가 그대로여도 그 새 blob이 이제 저장돼 있으면 다시 그린다(아직 못 받았으면 force일 때만).
// 이전 그리기가 오류·불러오는 중이었다면 force 동기화는 sha가 같아도 다시 그려 복구한다.
function needsRedraw(prev, next, force) {
  if (/^#\/(add|settings)\b/.test(location.hash)) return false;
  if (!prev) return true;
  if (force && view.innerHTML.includes('class="empty"')) return true;
  // 사용자가 ↻로 다시 받으라고 했다: 이전 내용으로 그린 화면은 새 blob이 아직 없어도 다시 그려 받기를 시도한다.
  if (force && screenFiles().some((p) => rendered.get(p)?.fallback)) return true;
  const path = viewedPath();
  if (path === null) return prev.sha !== next.sha || screenFiles().some((p) => showsOldCopy(next, p));
  const before = prev.files.find((f) => f.path === path)?.sha;
  const file = next.files.find((f) => f.path === path);
  return before !== file?.sha || showsOldCopy(next, path);
}

// 같은 세대의 중복 호출은 하나로 합치고 force는 OR로 합친다. 세대가 바뀌었으면 새 실행을 보장한다.
function sync({ force = false } = {}) {
  if (!localBase && !cfg().token) return Promise.resolve();
  if (inflight && inflight.gen === cfgGen) {
    inflight.force = inflight.force || force;
    return inflight.promise;
  }
  const run = { id: ++syncRun, gen: cfgGen, force, asked: cfg(), promise: null };
  inflight = run;
  state.syncing = true; setStatus();
  run.promise = syncOnce(run);
  return run.promise;
}

async function syncOnce(run) {
  // 요청한 뒤 토큰·저장소·브랜치가 바뀌었거나 연결을 지웠거나 더 새 실행이 있으면 옛 응답은 버린다(지운 비공개 목록이 다시 저장되지 않게).
  const live = () => run.id === syncRun && run.gen === cfgGen && sameCfg(run.asked, cfg());
  try {
    const t = await fetchTree();
    if (!live()) return;
    const prev = state.tree;
    if (!localBase) migrateLatest(prev); // 이전 목록을 새 목록으로 바꾸기 전에: 새 파일을 못 받을 때 쓸 이전 사본의 latest를 채워 둔다
    state.tree = { ...t, at: Date.now() };
    state.error = null; state.errorKind = null;
    if (!localBase) save('tree', state.tree);
    if (needsRedraw(prev, state.tree, run.force)) {
      state.restore = { hash: location.hash, y: window.scrollY || 0 }; // showBean·showDoc가 같은 화면일 때 스크롤을 되돌린다
      route({ background: true });
    } else if (/^#\/add\b/.test(location.hash)) state.fillBeans?.(); // 추가 화면은 다시 그리지 않고 기존 원두 목록만 채운다
    Promise.resolve(prefetch()).catch(() => {});
  } catch (e) {
    if (!live()) return;
    state.error = plainError(e);
    state.errorKind = e instanceof HttpError ? e.kind : null;
    if (!state.tree) {
      if (e?.status === 401 || e?.status === 404) location.hash = '#/settings';
      else route({ background: true });
    }
  } finally {
    if (inflight === run) inflight = null;
    if (run.id === syncRun) { state.syncing = false; setStatus(); }
  }
}

// 백그라운드 다시 그리기가 두고 간 스크롤 위치. 같은 화면(해시)일 때만 쓰고, 읽는 즉시 비운다.
function restoreY() {
  const r = state.restore;
  state.restore = null;
  return r && r.hash === location.hash && Number.isFinite(r.y) ? r.y : 0;
}

// 오프라인에서도 열리게 원두 파일을 먼저, 가이드를 다음으로 모두 받아 둔다. 바뀐 파일만 새로 받는다.
// 다 받아 저장한 것을 확인한 뒤에만 목록에 없는 옛 blob을 지운다.
async function prefetch() {
  if (localBase || !state.tree) return;
  const run = ++prefetchRun, tree = state.tree, gen = cfgGen;
  const want = tree.files.map((f) => f.path).sort((a, b) => b.startsWith('beans/') - a.startsWith('beans/'));
  state.caching = true; setStatus();
  let done = false;
  try {
    for (const p of want) {
      if (run !== prefetchRun || state.tree !== tree) return;
      try { await readFile(p); } catch { /* 다른 자료는 계속 저장한다 */ }
      if (run !== prefetchRun || state.tree !== tree) return;
      setStatus();
    }
    done = true;
  } finally {
    if (run === prefetchRun) {
      state.caching = false;
      if (done && gen === cfgGen) pruneBlobs(tree);
      setStatus();
    }
  }
}

// ---------- 마크다운 (HTML은 모두 이스케이프한다) ----------

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function normPath(dir, href) {
  const out = dir ? dir.split('/') : [];
  for (const part of href.split('/')) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return out.join('/');
}

function linkHref(raw, dir) {
  const href = raw.replace(/&amp;/g, '&');
  if (/^https?:\/\//i.test(href)) return { url: href, ext: true };
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
  const [p] = href.split('#');
  if (!p) return null;
  let decoded;
  try { decoded = decodeURIComponent(p); } catch { return null; } // 잘못된 % 표기 하나가 문서 전체를 막지 않게 링크만 글자로 둔다
  const path = normPath(dir, decoded);
  if (/^beans\/[^/]+\.md$/.test(path) && !NON_BEAN.has(path.slice(6))) return { url: `#/bean/${encodeURIComponent(path.slice(6))}` };
  if (/\.md$/.test(path) && state.tree?.files.some((f) => f.path === path)) return { url: `#/doc/${encodeURIComponent(path)}` };
  const { repo, branch } = cfg();
  return { url: `https://github.com/${repo}/blob/${branch}/${path}`, ext: true };
}

const aTag = (l, text) => `<a href="${esc(l.url)}"${l.ext ? ' target="_blank" rel="noopener noreferrer"' : ''}>${text}</a>`;

function inline(src, dir) {
  const slots = [];
  const put = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  let s = src.replace(/`([^`]+)`/g, (_, c) => put(`<code>${esc(c)}</code>`));
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, href) => {
    const l = linkHref(href, dir);
    return l ? put(aTag(l, text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>'))) : text;
  });
  s = s.replace(/https?:\/\/(?:(?!&(?:lt|gt|quot|#39);)[^\s<>"'\u0000])+/g, (u) => {
    const tail = /[.,;:!?)\]]+$/.exec(u);
    const url = tail ? u.slice(0, -tail[0].length) : u;
    return put(aTag({ url: url.replace(/&amp;/g, '&'), ext: true }, url)) + (tail ? tail[0] : '');
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, k) => slots[k]);
}

function cellsOf(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

const LIST_RE = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
const isSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

function md(text, dir) {
  const lines = text.split(/\r?\n/);
  let out = '';
  let k = 0;
  const startsBlock = (l, next) => /^```/.test(l) || /^#{1,6}\s/.test(l) || /^\s*>/.test(l) || LIST_RE.test(l)
    || /^\s*(-{3,}|\*{3,})\s*$/.test(l) || (/^\s*\|/.test(l) && next !== undefined && isSep(next));
  while (k < lines.length) {
    const l = lines[k];
    if (!l.trim()) { k++; continue; }
    let m;
    if (/^```/.test(l)) {
      const body = [];
      for (k++; k < lines.length && !/^```/.test(lines[k]); k++) body.push(lines[k]);
      k++;
      out += `<pre><code>${esc(body.join('\n'))}</code></pre>`;
    } else if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l))) {
      const n = m[1].length;
      out += `<h${n}>${inline(m[2], dir)}</h${n}>`;
      k++;
    } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) {
      out += '<hr>'; k++;
    } else if (/^\s*>/.test(l)) {
      const body = [];
      while (k < lines.length && /^\s*>/.test(lines[k])) body.push(lines[k++].replace(/^\s*>\s?/, ''));
      out += `<blockquote>${md(body.join('\n'), dir)}</blockquote>`;
    } else if (/^\s*\|/.test(l) && k + 1 < lines.length && isSep(lines[k + 1])) {
      const head = cellsOf(l);
      k += 2;
      let rows = '';
      while (k < lines.length && /^\s*\|/.test(lines[k])) {
        rows += `<tr>${cellsOf(lines[k++]).map((c) => `<td>${inline(c, dir)}</td>`).join('')}</tr>`;
      }
      out += `<div class="tw"><table><thead><tr>${head.map((c) => `<th>${inline(c, dir)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
    } else if (LIST_RE.test(l)) {
      const items = [];
      while (k < lines.length) {
        const x = LIST_RE.exec(lines[k]);
        if (x) { items.push({ indent: x[1].length, tag: /\d/.test(x[2]) ? 'ol' : 'ul', text: x[3] }); k++; continue; }
        if (lines[k].trim() && /^\s{2,}/.test(lines[k]) && items.length) { items[items.length - 1].text += ' ' + lines[k++].trim(); continue; }
        break;
      }
      const stack = [];
      for (const it of items) {
        const top = stack[stack.length - 1];
        if (!top || it.indent > top.indent) { out += `<${it.tag}>`; stack.push(it); }
        else {
          while (stack.length > 1 && it.indent < stack[stack.length - 1].indent) out += `</li></${stack.pop().tag}>`;
          out += '</li>';
        }
        out += `<li>${inline(it.text, dir)}`;
      }
      while (stack.length) out += `</li></${stack.pop().tag}>`;
    } else {
      const body = [l];
      for (k++; k < lines.length && lines[k].trim() && !startsBlock(lines[k], lines[k + 1]); k++) body.push(lines[k]);
      out += `<p>${inline(body.join(' '), dir)}</p>`;
    }
  }
  return out;
}

// ## 단위로 접는 섹션을 만든다. section(제목, 본문 줄들)은 펼침 여부(true/false)나 { open, title, note }를 돌려준다.
// title은 접힌 줄에 보일 제목(없으면 원래 제목), note는 펼쳤을 때 본문 맨 앞에 작은 글씨로 보일 한 줄이다.
// data-key(원래 제목)는 다시 그릴 때 사용자가 펼치거나 접은 섹션을 되살리는 열쇠, data-default(1|0)는 그릴 때의 기본 열림이다.
function mdSections(text, dir, section, afterIntro = '') {
  const lines = text.split(/\r?\n/);
  const parts = [{ head: null, body: [] }];
  for (const l of lines) {
    if (/^##\s/.test(l)) parts.push({ head: l.replace(/^##\s+/, ''), body: [] });
    else parts[parts.length - 1].body.push(l);
  }
  return parts.map((p) => {
    if (p.head == null) return md(p.body.join('\n'), dir) + afterIntro;
    const r = section(p.head, p.body);
    const o = r && typeof r === 'object' ? r : { open: !!r };
    const note = o.note ? `<p class="sec-note">${inline(o.note, dir)}</p>` : '';
    return `<details class="sec" data-key="${esc(p.head)}" data-default="${o.open ? 1 : 0}"${o.open ? ' open' : ''}><summary><h2>${inline(o.title || p.head, dir)}</h2></summary>${note}${md(p.body.join('\n'), dir)}</details>`;
  }).join('');
}

// 원두 상세의 섹션 접기. 브루 카드가 위에 있으니 아래 "레시피"는 자세히 볼 때만 펴고, 기록이 없는 "추출 기록"은 접는다.
// 레시피 섹션: 접힌 제목은 "자세한 레시피 N개", 제목의 괄호 설명(… 기반: …)은 본문 첫 줄 작은 글씨로. 카드가 하나도 없거나(0장) 못 읽은 블록이 있으면(skips) 카드가 대신 보여 주지 못하니 펴 둔다.
const RECIPE_HEAD = /^(?:\d+\.\s*)?레시피/;
const LOG_HEAD = /^(?:\d+\.\s*)?추출 기록/;
function beanSection(head, lines, bean) {
  if (RECIPE_HEAD.test(head)) {
    const open = !bean.recipes.length || bean.skips.length > 0;
    const count = lines.filter((l) => /^###\s+\d+-\d+\./.test(l)).length;
    const m = /^(?:\d+\.\s*)?레시피\s*(?:[(（](.*)[)）])?\s*$/.exec(head);
    return m && count ? { open, title: `자세한 레시피 ${count}개`, note: m[1] || '' } : { open };
  }
  // 추출 기록: 내용이 있는 표 행이 하나라도 있을 때만 펴 둔다(머리글만 있는 빈 표는 접는다).
  if (LOG_HEAD.test(head)) return { open: tablesIn(lines).some((t) => t.rows.some((r) => r.some((c) => c.replace(/[-—–\s]/g, '')))) };
  return false;
}

// 다시 그리기 전후로 사용자가 펼치거나 접은 섹션을 이어 간다: 그리기 전에 열쇠(제목) → 열림을 모아 두고, 그린 뒤 같은 열쇠에 되돌린다.
// 사용자가 바꾼 것(지금 열림이 그릴 때의 기본값 data-default와 다른 섹션)만 모은다. 건드리지 않은 섹션은 새 기본값을 따라, 동기화로 추출 기록에 첫 행이 생기거나 skips가 생기면 그에 맞게 열린다.
function sectionStates() {
  const states = new Map();
  try {
    for (const d of view.querySelectorAll('details.sec')) {
      const def = d.dataset.default;
      if (def !== undefined && !!d.open !== (def === '1')) states.set(d.dataset.key, !!d.open);
    }
  } catch { /* 없으면 기본값 */ }
  return states;
}
function restoreSections(states) {
  if (!states?.size) return;
  for (const d of view.querySelectorAll('details.sec')) if (states.has(d.dataset.key)) d.open = states.get(d.dataset.key);
}

// ---------- 브루 카드 ----------

async function cardUrl(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const buf = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = '';
  for (const b of buf) bin += String.fromCharCode(b);
  return `./#1.${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

async function openCard(obj) {
  if (typeof CompressionStream === 'undefined') { alert('이 브라우저에서는 브루 카드를 만들 수 없어요. Safari나 브라우저를 최신 버전으로 업데이트한 뒤 다시 열어 주세요.'); return; }
  const url = await cardUrl(obj);
  // 카드 화면의 "← 원두 노트" 링크가 쓴다(card.js). 저장하지 못해도 이동은 막지 않는다.
  try { sessionStorage.setItem('fromLib', location.href); } catch { /* 없음 */ }
  location.href = url;
}

// 분쇄 표기: card.js grindText와 같은 모양("코만단테 N클릭 ≈ Mµm (ZP6 x.y)"). brew-core.js에 새로 내보내지 않고 이 파일 안에 둔다
// (첫 방문 때 새 library.js와 옛 brew-core.js가 섞여도 가져오기 오류로 화면이 비지 않게).
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const r1 = (x) => String(Math.round(x * 10) / 10);
function grind(c, z) {
  const a = Array.isArray(c) ? [c[0], c.length > 1 ? c[1] : c[0]] : [c, c];
  if (!isNumber(a[0]) || !isNumber(a[1])) return '분쇄 정보 없음';
  const f = (fn) => (a[0] === a[1] ? fn(a[0]) : fn(a[0]) + '~' + fn(a[1]));
  return `코만단테 ${f(String)}클릭 ≈ ${f((x) => r1(x * 30))}µm (ZP6\u00a0${z || f(zp6Of)})`; // \u00a0: 이름과 값 사이에서 줄이 안 바뀌게
}

// 브루 카드 묶음(드리퍼 family)을 보이는 순서. 목록에 없는 묶음은 처음 나온 순서로 뒤에 둔다. dripperChoice의 반환값은 그대로 두고 화면에서만 정렬한다.
const FAMILY_ORDER = ['V60', 'OREA O1', '그레이카노', 'SOLO'];
const familyRank = (family) => { const k = FAMILY_ORDER.indexOf(family); return k < 0 ? FAMILY_ORDER.length : k; };

// 종류 select에 보이는 글자(value·저장값·카드 표기는 그대로). 밸브가 있는지 한눈에 알 수 있게 한다.
const VARIANT_LABELS = new Map([['V60 Switch', 'V60 Switch · 밸브'], ['V60 네오 스위치', 'V60 네오 스위치 · 밸브'], ['V60', 'V60 · 드립'], ['SOLO SPIN', 'SOLO SPIN · 밸브']]);
const variantLabel = (variant) => VARIANT_LABELS.get(variant) || variant;

// "카드로 보기" 버튼은 이름이 모두 같으니, 소리로 들을 이름에 번호·드리퍼·음료(와 같은 이름 카드의 구분 태그)를 넣는다.
const cardButtonLabel = (r, variant, tag = '') => ['레시피', r.id, variant, r.t, tag, '카드로 보기'].filter(Boolean).join(' ');

// ---------- 로스팅 후 경과일 (계산은 brew-core.js roastAge) ----------

const AGE_GUIDE = 'recipes/blends-and-bean-guide.md';

const ageBadge = (a) => `<span class="badge">로스팅 후 ${a.days}일${a.guess ? ' (추정)' : ''}</span>`;

// 파일 버전(sha)마다 한 번만 읽는다. 받아 둔 파일은 이 기기 저장소에서 바로 나온다.
const ages = new Map();
function selectedBag(text, file) {
  const history = bagHistory(text);
  const id = load(`bag:${cfg().repo}:${file}`, history.current);
  return { ...history, bag: history.bags.find((b) => b.id === id) || history.bags.find((b) => b.id === history.current) };
}

function ageOf(file) {
  const k = `${cfg().repo}/${file}@${state.tree?.files.find((f) => f.path === `beans/${file}`)?.sha || ''}@${load(`bag:${cfg().repo}:${file}`, '')}@${new Date().toLocaleDateString('sv-SE')}`;
  if (!ages.has(k)) ages.set(k, readFile(`beans/${file}`).then((text) => { const h = selectedBag(text, file); return h.errors.length ? null : bagAge(h.bag); }, () => null));
  return ages.get(k);
}

// ---------- 화면 ----------

function setTab(tab) {
  for (const a of $('tabs').querySelectorAll('a')) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

function empty(title, msg) {
  return `<div class="empty"><div aria-hidden="true" style="font-size:40px">☕</div><b>${esc(title)}</b><p>${msg}</p></div>`;
}

// 화면에 쓰는 일반 글자(호출자가 esc). 설정 링크는 호출자가 따로 그린다. 응답을 읽지 못한 경우는 인터넷 연결 문제와 구분한다.
const errText = (e) => (e instanceof HttpError ? e.message
  : e instanceof ResponseError ? plainError(e)
  : '인터넷에 연결되지 않았어요. 아직 받아 두지 않은 내용은 연결된 뒤에 열 수 있어요.');

function loading() {
  return state.error ? empty('불러오지 못했어요', `${esc(state.error)} 위의 ↻ 를 눌러 다시 받아 주세요.`) : empty('불러오는 중', 'GitHub에서 받고 있어요.');
}

function needSetup() {
  if (localBase || cfg().token) return false;
  location.replace('#/settings');
  return true;
}

function rowsOf(text) {
  const t = tablesIn(text.split(/\r?\n/))[0];
  if (!t) return [];
  return t.rows.map((r) => Object.fromEntries(t.header.map((h, k) => [h, r[k] ?? ''])));
}

// INDEX.md 의 [이름](파일) 링크에서 파일 이름만 꺼낸다. tablesIn 은 ** 와 ` 만 지운다.
const fileOf = (cell) => (/\(([^)]+\.md)\)/.exec(cell) || /([\w.-]+\.md)/.exec(cell) || [])[1];
const plain = (cell) => cell.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

// 검색: 공백으로 나눈 말을 모두 포함해야 한다(AND). 찾는 열은 아래 여섯 개뿐이다(드리퍼·파일·상태·날짜는 제외).
const SEARCH_COLS = ['로스터리', '원두', '농장/생산자', '품종', '가공', '로스팅'];
// 같은 말의 한글·영어 표기. 어느 쪽으로 찾아도 서로 찾는다.
const SEARCH_ALIASES = [['게이샤', 'geisha', 'gesha'], ['워시드', 'washed'], ['내추럴', 'natural'], ['허니', 'honey']];
const aliasesOf = (token) => SEARCH_ALIASES.find((g) => g.includes(token)) || [token];

function matchesQuery(row, query) {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const hay = SEARCH_COLS.map((c) => plain(row[c] || '')).join(' ').toLowerCase();
  return tokens.every((t) => aliasesOf(t).some((a) => hay.includes(a)));
}

// 갱신일이 같으면 색인에서 나중에 추가된 행이 먼저
function sortRows(rows) {
  const order = new Map(rows.map((r, k) => [r, k]));
  return rows.sort((a, b) => (b['갱신일'] || '').localeCompare(a['갱신일'] || '') || order.get(b) - order.get(a));
}

// 다섯 드리퍼를 모두 안내하는 원두는 목록 줄에 드리퍼를 또 쓰지 않는다(전부 같은 글이라 정보가 없다).
const ALL_DRIPPERS = ['V60 Switch', 'V60', 'OREA O1', '그레이카노', 'SOLO'];
function hasAllDrippers(cell) {
  const names = new Set(plain(cell || '').replace(/\([^)]*\)/g, '').split(',').map((e) => e.trim().replace(/\s*(ICE\/HOT|HOT\/ICE|ICE|HOT)$/, '').trim()));
  return ALL_DRIPPERS.every((d) => names.has(d));
}

async function showBeans() {
  setTab('beans');
  if (needSetup()) return;
  if (!state.tree) { view.innerHTML = loading(); return; }
  let rows = [], indexText = '';
  const seq = screen;
  try { indexText = await readFile('beans/INDEX.md'); rows = rowsOf(indexText); } catch (e) { if (seq === screen) { rendered.delete('beans/INDEX.md'); view.innerHTML = empty('원두 색인을 못 읽었어요', esc(errText(e))); } return; }
  if (seq !== screen) return;
  const listed = new Set(rows.map((r) => fileOf(r['파일'] || '')).filter(Boolean));
  for (const f of state.tree.files) {
    const name = f.path.slice(6);
    if (f.path.startsWith('beans/') && !NON_BEAN.has(name) && !listed.has(name)) rows.push({ '원두': name.replace(/\.md$/, ''), '파일': name, '로스터리': '색인에 없음' });
  }
  sortRows(rows);

  view.innerHTML = `<input class="search" id="q" type="search" placeholder="로스터리, 원두, 농장, 품종, 가공으로 찾기" aria-label="원두 찾기" value="${esc(load('q', '') || '')}"><p class="filter-result" id="qresult" role="status" hidden><span id="qcount"></span> · <button type="button" class="linkbtn" id="qclear" aria-label="검색어 지우기">지우기</button></p><ul class="cards" id="list"></ul>`;
  noteRendered('beans/INDEX.md', indexText);
  const list = $('list');
  const done = (r) => /다 마심/.test(r['상태'] || '');
  const item = (r) => {
    const file = fileOf(r['파일'] || '');
    const meta = [r['농장/생산자'], r['품종'], r['가공']].filter((x) => x && x !== '-').map(plain).join(' · ');
    const star = r['최근 평가'] && r['최근 평가'] !== '-' ? `<span>${esc(r['최근 평가'])}</span>` : '';
    return `<li><a class="bean" href="#/bean/${encodeURIComponent(file || '')}">
      <span class="ro">${esc(plain(r['로스터리'] || ''))}${done(r) ? ' <span class="badge">다 마심</span>' : ''}</span>
      <span class="nm">${esc(plain(r['원두'] || ''))}</span>
      ${meta ? `<p class="meta">${esc(meta)}</p>` : ''}
      ${r['로스팅'] ? `<p class="meta">로스팅 ${esc(plain(r['로스팅']))} <span class="age" data-file="${esc(file || '')}"></span></p>` : `<p class="meta age" data-file="${esc(file || '')}"></p>`}
      <span class="foot"><span>${hasAllDrippers(r['드리퍼 · 음료']) ? '' : esc(plain(r['드리퍼 · 음료'] || ''))}</span><span>${star} ${esc(r['갱신일'] || '')}</span></span>
    </a></li>`;
  };
  const draw = () => {
    const q = $('q').value.trim();
    save('q', $('q').value);
    const hits = rows.filter((r) => matchesQuery(r, q));
    // 검색어가 있으면 몇 개 중 몇 개인지와 지우기 버튼을 보여 준다
    $('qresult').hidden = !q;
    $('qcount').textContent = `${rows.length}개 중 ${hits.length}개`;
    // 찾을 때는 다 마신 원두도 한 목록에, 평소에는 마시는 원두 먼저 보이고 다 마신 원두는 아래에 접어 둔다
    const now = q ? hits : hits.filter((r) => !done(r)), past = q ? [] : hits.filter(done);
    list.innerHTML = hits.length ? now.map(item).join('')
      + (past.length ? `<li><details class="sec"><summary><h2>다 마신 원두 ${past.length}개</h2></summary><ul class="cards">${past.map(item).join('')}</ul></details></li>` : '')
      : `<li>${empty('찾는 원두가 없어요', '다른 말로 찾아 보세요.')}</li>`;
    for (const s of list.querySelectorAll('.age[data-file]')) {
      if (s.dataset.file) ageOf(s.dataset.file).then((a) => { if (a) s.innerHTML = ageBadge(a); });
    }
  };
  $('q').addEventListener('input', draw);
  $('qclear').addEventListener('click', () => { $('q').value = ''; draw(); $('q').focus(); });
  draw();
}

// 원두 파일 머리의 작성 기록(첫 ## 앞의 > 줄: 작성일·사용자 원문·요청 범위·추가 이력)은 화면에서 뺀다. 파일에는 남는다.
function withoutHeaderNote(text) {
  const lines = text.split(/\r?\n/);
  const end = lines.findIndex((l) => /^##\s/.test(l));
  if (end < 0) return text;
  return [...lines.slice(0, end).filter((l) => !/^>/.test(l)), ...lines.slice(end)].join('\n');
}

// 출처 섹션은 바깥 링크만 한 줄씩: "- 이름 (설명): https://… (열람일)" → "- [이름](https://…)". 링크 없는 기반 문서 줄은 화면에서 뺀다(파일에는 남는다).
function compactSources(text) {
  const out = [], seen = new Set();
  let inSrc = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^##\s/.test(l)) { inSrc = /^##\s+(\d+\.\s*)?(참고\s*)?출처/.test(l); out.push(l); continue; }
    if (!inSrc) { out.push(l); continue; }
    const url = (/^\s*-\s.*?(https?:\/\/[^\s)>\]`]+)/.exec(l) || [])[1];
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const label = l.replace(/^\s*-\s*/, '').split(/:\s|\s*\(|https?:\/\//)[0].replace(/[`*[\]"]/g, '').trim().slice(0, 40);
    out.push(`- [${label || new URL(url).hostname}](${url})`);
  }
  return out.join('\n');
}

async function showBean(name, opts = {}) {
  setTab('beans');
  if (needSetup()) return;
  if (!state.tree) { view.innerHTML = loading(); return; }
  const path = `beans/${name}`;
  let text;
  const seq = screen;
  try { text = await readFile(path); } catch (e) { if (seq === screen) { rendered.delete(path); view.innerHTML = `<a class="back" href="#/">← 원두</a>${empty('원두 파일을 못 읽었어요', esc(errText(e)))}`; } return; }
  if (seq !== screen) return;
  const bean = parseBeanText(text);
  const byId = new Map(bean.recipes.map((r) => [r.id, r]));
  const evidence = recipeEvidence(text);
  // 드리퍼 묶음(V60 · SOLO 등)과 그 안의 종류(V60 / V60 Switch, SOLO / SOLO SPIN). 묶음 안은 종류가 처음 나온 순서 → ICE 먼저.
  const choice = new Map(bean.recipes.map((r) => [r.id, dripperChoice(r, evidence[r.id]?.basis)]));
  const byFamily = new Map(); // 묶음 → { variants: 종류(처음 나온 순서), items: 카드 }
  for (const r of bean.recipes) {
    const { family, variant } = choice.get(r.id);
    if (!byFamily.has(family)) byFamily.set(family, { variants: [], items: [] });
    const g = byFamily.get(family);
    if (!g.variants.includes(variant)) g.variants.push(variant);
    g.items.push(r);
  }
  for (const g of byFamily.values()) {
    g.items.sort((a, b) => g.variants.indexOf(choice.get(a.id).variant) - g.variants.indexOf(choice.get(b.id).variant) || (a.t === b.t ? 0 : a.t === 'ICE' ? -1 : 1));
  }
  // 묶음은 정해진 순서(V60 → OREA O1 → 그레이카노 → SOLO), 목록에 없는 묶음은 처음 나온 순서로 뒤에(정렬은 안정적이다). 드리퍼 select도 같은 순서다.
  const families = [...byFamily.keys()].sort((a, b) => familyRank(a) - familyRank(b));
  const variantsOf = (family) => byFamily.get(family)?.variants || [];
  const groups = families.map((family) => ({ family, items: byFamily.get(family).items }));
  // 한 원두 안에서 (종류, ICE/HOT)이 같은 카드가 둘 이상일 때만 제목 대괄호 앞머리 태그를 보여 가른다.
  const nameKey = (r) => `${choice.get(r.id).variant}\u0000${r.t}`;
  const nameCount = new Map();
  for (const r of bean.recipes) nameCount.set(nameKey(r), (nameCount.get(nameKey(r)) || 0) + 1);
  const variantTag = (r) => (nameCount.get(nameKey(r)) > 1 ? evidence[r.id]?.tag || '' : '');
  // 기본 레시피 큰 버튼: 필터와 무관하게 늘 기본 카드를 연다. 카드가 하나도 없으면 만들지 않는다.
  const def = byId.get(bean.default);
  const defaultButton = def ? `<button type="button" class="btn block" id="defaultCard">${esc(`기본 레시피 열기 · ${choice.get(def.id).variant} ${def.t} ${def.g}g`)}</button>` : '';
  const history = selectedBag(text, name);
  const age = history.errors.length ? null : bagAge(history.bag);
  const sale = saleStatus(text);
  const ageMsg = age ? `<p class="msg"><b>로스팅 후 ${age.days}일${age.guess ? ' (추정)' : ''}</b> · 로스팅일 ${esc(age.date)} · ${esc(age.range)}: ${esc(age.tip)}. ${aTag({ url: `#/doc/${encodeURIComponent(AGE_GUIDE)}` }, '경과일별 조정표')}</p>` : '';
  const saleMsg = sale ? `<p class="msg"><b>${esc(sale.status)}</b> · ${esc(sale.date)} 확인</p>` : '';
  // 재구매·정보 보완 요청 링크는 봉투 이력이 없는 원두에도 늘 보인다
  const reorder = `<a href="#/add/${encodeURIComponent(name)}">이 원두 재구매·정보 보완 요청 →</a>`;
  const bags = history.start < 0 ? `<section class="bag-choice" aria-label="재구매·정보 보완">${reorder}</section>` : `<section class="bag-choice" aria-label="마시는 봉투">
    ${history.errors.length ? `<p class="msg">봉투 이력을 읽지 못했어요. ${esc(history.errors.join(' '))}</p>` : `<label for="bagSelect">지금 마시는 봉투</label><select id="bagSelect">${history.bags.map((b) => `<option value="${esc(b.id)}"${b.id === history.bag.id ? ' selected' : ''}>${esc(b.id)} · 로스팅 ${esc(b.roast)}${b.weight !== '-' ? ` · ${esc(b.weight)}g` : ''}</option>`).join('')}</select><p class="filter-result">이 기기에서 고른 봉투의 로스팅일로 경과일을 계산해요.</p>`}
    <details><summary>봉투 이력 ${history.bags.length}개 보기</summary><div class="tw"><table><thead><tr>${['봉투', '구매일', '로스팅일', '중량(g)', '가격(원)', '구매처', '메모'].map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${history.bags.map((b) => `<tr>${['id', 'purchased', 'roast', 'weight', 'price', 'shop', 'note'].map((k) => `<td>${esc(b[k] || '-')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>
    ${reorder}
  </section>`;
  const quick = bags + ageMsg + saleMsg + (bean.recipes.length ? `
    ${defaultButton}
    <div class="qhead"><h2>브루 카드</h2><span>눌러서 폰용 카드로 열어요</span></div>
    <div class="recipe-filters" role="group" aria-label="브루 카드 필터">
      <label>드리퍼<select id="recipeDripper"><option value="">전체 드리퍼</option>${families.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('')}</select></label>
      <label id="recipeVariantBox" hidden>종류<select id="recipeVariant"></select></label>
      <label>음료<select id="recipeType"><option value="">ICE · HOT 전체</option><option value="HOT">HOT</option><option value="ICE">ICE</option></select></label>
    </div>
    <p class="filter-result" id="recipeCount" aria-live="polite"></p>
    ${groups.map((g) => `<section class="qgroup" data-family="${esc(g.family)}">
    <div class="qgroup-title" role="heading" aria-level="3">${esc(g.family)}</div>
    <div class="qcards">${g.items.map((r) => `
      <div class="recipe-choice">
      <button type="button" class="qcard" data-id="${esc(r.id)}">
        <span class="g">${esc(String(r.g))}g</span>
        <span class="t">${esc(choice.get(r.id).variant)} <span class="badge ${r.t === 'ICE' ? 'ice' : 'hot'}">${esc(r.t)}</span>${r.id === bean.default ? ' <span class="badge ok">기본</span>' : ''}</span>
        <span class="s">${esc(r.id)} · ${esc(grind(r.c, r.z))} · ${esc(String(r.T))}℃${r.ra ? ' · ' + esc(r.ra) : ''}</span>
        ${variantTag(r) ? `<span class="vtag">${esc(variantTag(r))}</span>` : ''}
        <span class="evidence-label">${esc(evidence[r.id]?.label || '근거 구분 미기재')}</span>
      </button>
      <details class="recipe-evidence"><summary>근거 보기</summary>${md([evidence[r.id]?.basis || '레시피에 근거 구분이 적혀 있지 않아요.', evidence[r.id]?.reason || '', ...(evidence[r.id]?.sources || [])].join('\n\n'), 'beans')}</details>
      </div>`).join('')}</div>
    </section>`).join('')}` : '');
  const bodyText = history.start < 0 ? text : text.split(/\r?\n/).filter((_, k) => k < history.start || k >= history.end).join('\n');
  // 같은 화면을 다시 그리는 것이면(동기화·봉투 바꾸기) 그리기 전에 사용자가 펼치거나 접은 섹션을 모아 둔다.
  const states = state.restore?.hash === location.hash ? sectionStates() : null;
  view.innerHTML = `<a class="back" href="#/">← 원두</a><article class="doc">${mdSections(compactSources(withoutHeaderNote(bodyText)), 'beans', (h, lines) => beanSection(h, lines, bean), quick)}</article>`;
  restoreSections(states); // 스크롤 복원(restoreY)보다 먼저: 접힘이 같아야 쪽 높이가 그대로라 위치가 잘리지 않는다
  noteRendered(path, text);
  // 원두 이름이 정해졌으니 탭 제목에 쓴다(다시 그리기만 하는 background면 건너뛴다)
  const headline = /^#\s+(.+?)\s*#*\s*$/m.exec(text);
  if (headline && !opts.background) document.title = `${clean(headline[1])} · 원두 노트`;
  if (history.start >= 0 && !history.errors.length) $('bagSelect').addEventListener('change', async (e) => {
    if (seq !== screen) return; // 다른 화면으로 옮겨 가는 중이면 이 원두를 다시 그리지 않는다
    save(`bag:${cfg().repo}:${name}`, e.target.value);
    state.restore = { hash: location.hash, y: 0 }; // 펼쳐 둔 섹션은 그대로 두고 위치는 예전처럼 맨 위
    await showBean(name);
    if (seq === screen) $('bagSelect')?.focus();
  });
  if (bean.recipes.length) {
    const dripper = $('recipeDripper'), variant = $('recipeVariant'), variantBox = $('recipeVariantBox'), type = $('recipeType');
    const pref = load('recipe-filter', {});
    // 종류 칸은 고른 드리퍼 묶음에 종류가 둘 이상일 때만 보인다(V60 → V60 / V60 Switch, SOLO → SOLO / SOLO SPIN).
    const fillVariants = () => {
      const vs = dripper.value ? variantsOf(dripper.value) : [];
      variantBox.hidden = vs.length < 2;
      variant.innerHTML = vs.length < 2 ? '' : `<option value="">${esc(dripper.value)} 전체</option>${vs.map((v) => `<option value="${esc(v)}">${esc(variantLabel(v))}</option>`).join('')}`;
      variant.value = '';
    };
    // 예전 형식(variant 키 없음)의 저장값은 카드의 드리퍼 표기(d)와 같은 카드만 보여 줬다. 같은 카드가 한 종류뿐이면 그 종류로, 여러 종류(SOLO와 SPIN)면 묶음 전체로 옮긴다. 이 원두에 없으면 전체로 되돌린다.
    const oldFormat = !!pref && typeof pref === 'object' && !('variant' in pref);
    const oldHits = oldFormat ? bean.recipes.filter((r) => r.d === pref.dripper) : [];
    const oldVariants = [...new Set(oldHits.map((r) => choice.get(r.id).variant))];
    dripper.value = oldFormat ? (oldHits.length ? choice.get(oldHits[0].id).family : '') : families.includes(pref?.dripper) ? pref.dripper : '';
    fillVariants();
    const wantVariant = oldFormat ? (oldVariants.length === 1 ? oldVariants[0] : '') : pref?.variant;
    if (dripper.value && variantsOf(dripper.value).length > 1 && variantsOf(dripper.value).includes(wantVariant)) variant.value = wantVariant;
    type.value = ['HOT', 'ICE'].includes(pref?.type) ? pref.type : '';
    const filter = () => {
      let count = 0;
      for (const b of view.querySelectorAll('.qcard')) {
        const r = byId.get(b.dataset.id), c = choice.get(r.id);
        b.hidden = !!((dripper.value && c.family !== dripper.value) || (variant.value && c.variant !== variant.value) || (type.value && r.t !== type.value));
        const wrap = b.closest('.recipe-choice');
        if (wrap) wrap.hidden = b.hidden;
        if (!b.hidden) count++;
      }
      for (const g of view.querySelectorAll('.qgroup')) g.hidden = ![...g.querySelectorAll('.qcard')].some((b) => !b.hidden);
      $('recipeCount').textContent = count ? `${bean.recipes.length}개 중 ${count}개를 보여줘요.` : '이 조건의 레시피가 없어요. 필터를 바꿔 주세요.';
    };
    const remember = () => save('recipe-filter', { dripper: dripper.value, variant: variant.value, type: type.value });
    dripper.addEventListener('change', () => { fillVariants(); remember(); filter(); });
    for (const input of [variant, type]) input.addEventListener('change', () => { remember(); filter(); });
    filter();
  }
  for (const b of view.querySelectorAll('.qcard')) b.addEventListener('click', () => openCard(byId.get(b.dataset.id)));
  $('defaultCard')?.addEventListener('click', () => openCard(byId.get(bean.default)));
  for (const h of view.querySelectorAll('.doc h3')) {
    const id = (/^(\d+-\d+)\./.exec(h.textContent.trim()) || [])[1];
    if (!id || !byId.has(id)) continue;
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'cardbtn'; btn.textContent = '카드로 보기';
    btn.setAttribute('aria-label', cardButtonLabel(byId.get(id), choice.get(id).variant, variantTag(byId.get(id))));
    btn.addEventListener('click', () => openCard(byId.get(id)));
    h.append(btn);
  }
  scrollTo(0, restoreY());
}

async function showWish() {
  setTab('wish');
  if (needSetup()) return;
  if (!state.tree) { view.innerHTML = loading(); return; }
  let rows = [], wishText = '';
  const seq = screen;
  try { wishText = await readFile('beans/WISHLIST.md'); rows = rowsOf(wishText); } catch (e) { if (seq === screen) { rendered.delete('beans/WISHLIST.md'); view.innerHTML = empty('구매 후보를 못 읽었어요', esc(errText(e))); } return; }
  if (seq !== screen) return;
  noteRendered('beans/WISHLIST.md', wishText);
  if (!rows.length) {
    view.innerHTML = empty('아직 저장한 후보가 없어요', 'Aside나 Claude Code에서 원두를 찾은 뒤 "1번 저장해"라고 하면 여기에 보여요.');
    return;
  }
  rows.reverse();
  view.innerHTML = `<ul class="cards">${rows.map((r) => {
    const link = /https?:\/\/[^\s)]+/.exec(r['링크'] || '');
    const st = r['상태'] || '';
    const bought = fileOf(st);
    const shown = (x) => x && !/^(미확인|미표기)/.test(x);
    const meta = [r['농장/생산자'], r['품종'], r['가공'], r['구분']].filter(shown).map(plain).join(' · ');
    // 로스팅·컵노트 칸은 2026-11-17부터 있다. 예전 행에는 없다.
    const taste = [shown(r['로스팅']) && `로스팅 ${plain(r['로스팅'])}`, shown(r['컵노트']) && `컵노트 ${plain(r['컵노트'])}`].filter(Boolean).join(' · ');
    return `<li><div class="bean">
      <span class="ro">${esc(plain(r['로스터리'] || ''))}</span>
      <span class="nm">${esc(plain(r['상품명'] || ''))}</span>
      ${meta ? `<p class="meta">${esc(meta)}</p>` : ''}
      ${taste ? `<p class="meta">${esc(taste)}</p>` : ''}
      <p class="meta">${esc(plain(r['가격 · 중량'] || ''))}</p>
      <span class="foot"><span>${bought ? `<a href="#/bean/${encodeURIComponent(bought)}">구매함 → 레시피</a>` : `<span class="badge${/제외/.test(st) ? '' : ' ok'}">${esc(st || '후보')}</span>`}</span>
      <span>${link ? aTag({ url: link[0], ext: true }, '상품 페이지') + ' · ' : ''}${esc(r['확인일 · 판매 상태'] || r['저장일'] || '')}</span></span>
    </div></li>`;
  }).join('')}</ul>`;
}

function showDocs() {
  setTab('docs');
  if (needSetup()) return;
  if (!state.tree) { view.innerHTML = loading(); return; }
  const docs = state.tree.files.filter((f) => f.path.startsWith('recipes/') || f.path === 'beans/TEMPLATE.md');
  const order = Object.keys(DOC_NAMES);
  docs.sort((a, b) => ((order.indexOf(a.path) + 1) || 99) - ((order.indexOf(b.path) + 1) || 99) || a.path.localeCompare(b.path));
  view.innerHTML = `<ul class="cards">${docs.map((f) => `<li><a class="bean" href="#/doc/${encodeURIComponent(f.path)}">
    <span class="nm" data-path="${esc(f.path)}">${esc(DOC_NAMES[f.path] || f.path.replace(/^.*\//, '').replace(/\.md$/, ''))}</span>
    <p class="meta">${esc(f.path)}</p></a></li>`).join('')}</ul>`;
  // DOC_NAMES에 없는 문서는 첫 제목(# …)을 이름으로 쓴다. 못 읽으면 파일 이름 그대로 둔다.
  for (const s of view.querySelectorAll('.nm[data-path]')) {
    if (DOC_NAMES[s.dataset.path]) continue;
    readFile(s.dataset.path).then((text) => {
      const h = /^#\s+(.+?)\s*#*\s*$/m.exec(text);
      if (h) s.textContent = clean(h[1]);
    }, () => {});
  }
}

async function showDoc(path) {
  setTab('docs');
  if (needSetup()) return;
  if (!state.tree) { view.innerHTML = loading(); return; }
  view.innerHTML = `<a class="back" href="#/docs">← 가이드</a>${empty('불러오는 중', '')}`;
  let text;
  const seq = screen;
  try { text = await readFile(path); } catch (e) { if (seq === screen) { rendered.delete(path); view.innerHTML = `<a class="back" href="#/docs">← 가이드</a>${empty('문서를 못 읽었어요', esc(errText(e)))}`; } return; }
  if (seq !== screen) return;
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  view.innerHTML = `<a class="back" href="#/docs">← 가이드</a><article class="doc">${mdSections(text, dir, () => false)}</article>`;
  noteRendered(path, text);
  scrollTo(0, restoreY());
}

const FORGET_LABEL = '이 기기에서 토큰 지우기';
const FORGET_ARMED = '한 번 더 누르면 지워요';
const FORGET_HINT = '토큰과 받아 둔 내용을 지우려면 4초 안에 한 번 더 눌러 주세요.';
let forgetArmed = false;
let forgetTimer;

function showSettings() {
  setTab('');
  if (forgetArmed) { clearTimeout(forgetTimer); forgetArmed = false; } // 다시 그리면 두 번 누르기는 처음부터
  const c = cfg();
  view.innerHTML = `
    <h2 style="font-size:19px;margin:4px 0 6px">GitHub 연결</h2>
    <p>원두 기록은 비공개 저장소에 있어서, 이 기기에서 한 번만 <b>읽기 전용 토큰</b>을 넣어 주세요. 토큰은 이 기기 브라우저에만 저장돼요.</p>
    <ol class="steps">
      <li><a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">GitHub 토큰 만들기 페이지</a>를 열어요. (Fine-grained token)</li>
      <li><b>Repository access</b>: Only select repositories → <code>${esc(c.repo.split('/')[1] || c.repo)}</code></li>
      <li><b>Permissions → Repository permissions → Contents</b>: Read-only. 원두·가이드를 읽을 때는 이 권한만 있으면 돼요. (추가 탭에서 원두 요청을 버튼 한 번으로 보내고 봉투 사진을 올리려면 <b>Issues</b>: Read and write도 줘요. 링크만이면 안 줘도 GitHub 화면을 거쳐 보낼 수 있어요.)</li>
      <li>추가 탭에서 요청 처리 상태도 보려면 <b>Issues: Read-only</b> 이상, PR 머지 여부까지 확인하려면 <b>Pull requests: Read-only</b>를 더 주세요.</li>
      <li>만든 토큰(<code>github_pat_…</code>)을 아래에 붙여 넣어요.</li>
    </ol>
    <form class="form" id="f">
      <label for="tok">토큰</label>
      <input id="tok" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${c.token ? '저장됨 (바꾸려면 새로 붙여 넣기)' : 'github_pat_…'}">
      <label for="repo">저장소</label>
      <input id="repo" autocapitalize="off" spellcheck="false" value="${esc(c.repo)}">
      <p class="help">기본값 그대로 두면 돼요.</p>
      <div class="row">
        <button class="btn" type="submit">저장하고 연결</button>
        ${c.token ? `<button class="btn ghost" type="button" id="forget">${FORGET_LABEL}</button>` : ''}
      </div>
    </form>
    <div id="fmsg" role="status"></div>
    <p style="margin-top:24px"><a href="./">브루 카드 (최근 카드) 열기</a></p>`;
  // 알림은 #fmsg(role=status)에 넣고, 오류는 role=alert로 바로 읽히게 한다. 화면을 떠났으면 쓰지 않는다.
  const say = (html, kind) => {
    const box = $('fmsg');
    if (box) box.innerHTML = kind === 'error' ? `<p class="msg" role="alert">${html}</p>` : `<p class="msg${kind === 'ok' ? ' ok' : ''}">${html}</p>`;
  };
  $('f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = $('tok').value.trim() || c.token;
    const repo = $('repo').value.trim() || DEFAULT_REPO;
    if (!token) { say('토큰을 붙여 넣어 주세요.', 'error'); return; }
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { say('저장소는 <code>소유자/이름</code> 형식이에요.', 'error'); return; }
    const prev = load('cfg', {});
    const oldRepo = cfg().repo; // 저장된 값에 repo가 없으면 기본 저장소다
    if (!save('cfg', { ...prev, token, repo })) {
      say('이 기기에 설정을 저장하지 못했어요. 저장 공간이나 사생활 보호 모드를 확인해 주세요.', 'error');
      return;
    }
    bumpCfg(); // 이 저장 이전에 시작한 동기화·받기 결과는 모두 옛 것이다
    const gen = cfgGen;
    say('연결하는 중…');
    try {
      await fetchTree();
      if (gen !== cfgGen) return; // 그 사이 토큰을 지우거나 다시 저장했다
      // 옛 저장소의 목록은 새 저장소에 연결된 것이 확인된 뒤에 버린다(연결에 실패하면 옛 목록과 설정을 그대로 둔다).
      if (oldRepo !== repo) { drop('tree'); dropCopies({ blobs: false }); dropDrafts(oldRepo); state.tree = null; }
      say('연결됐어요.', 'ok');
      await sync({ force: true });
      if (gen !== cfgGen) return;
      location.hash = '#/';
    } catch (err) {
      if (gen !== cfgGen) return; // 더 새 설정이 있으면 옛 설정으로 되돌리지 않는다
      save('cfg', prev);
      bumpCfg();
      say(esc(plainError(err)), 'error');
    }
  });
  // 되돌릴 수 없어서 두 번 눌러야 지운다(confirm() 대신 버튼 글자를 바꾸고 4초 뒤 원래대로).
  $('forget')?.addEventListener('click', () => {
    const btn = $('forget');
    if (!forgetArmed) {
      forgetArmed = true;
      btn.textContent = FORGET_ARMED;
      say(FORGET_HINT);
      forgetTimer = setTimeout(() => {
        forgetArmed = false;
        btn.textContent = FORGET_LABEL;
        const box = $('fmsg');
        if (box && box.innerHTML === `<p class="msg">${FORGET_HINT}</p>`) box.innerHTML = '';
      }, 4000);
      return;
    }
    clearTimeout(forgetTimer); forgetArmed = false;
    bumpCfg(); // 진행 중인 동기화·받기 응답이 지운 뒤에 도착해도 저장하지 않는다
    drop('cfg'); drop('tree'); drop('q');
    dropDrafts(); // 보내지 않은 요청 글도 이 기기에서 지운다
    dropCopies();
    state.tree = null; state.error = null; state.errorKind = null; state.restore = null; setStatus();
    showSettings();
    say('토큰과 받아 둔 내용을 지웠어요.', 'ok');
  });
}

// ---------- 원두 추가 (요청 이슈) ----------

// 상품 링크·봉투 사진을 '원두 요청' 이슈로 남긴다. Claude Code에서 "원두 요청 처리해줘"라고 하면 스킬 §9가 원두 파일을 만들어 PR로 올린다.
// 토큰에 Issues 쓰기 권한이 있으면 바로 만들고, 없으면(읽기 전용) 링크만 내용을 채운 GitHub 이슈 양식으로 보낸다.
// 사진은 긴 변 PHOTO_MAX로 줄인 JPEG(캔버스로 다시 그려 위치 정보는 남지 않는다)를 base64로 이슈 댓글 여러 개에 나눠 붙이고,
// 스킬이 읽은 뒤 그 댓글을 지운다(scripts/bean-requests.mjs photos·purge, 형식은 같은 파일의 photosOf).
const REQUEST_LABEL = '원두 요청';
// 사진이 있는 요청은 사진을 모두 올릴 때까지 제목 앞에 이 표식을 붙여 두고(공백 하나 포함), 다 올리면 뗀다.
// scripts/bean-requests.mjs list는 표식이 붙은 요청을 건너뛴다(올리다 만 요청을 처리하지 않게).
const UPLOADING = '[업로드 중] ';
const PHOTO_MAX = 1400, PHOTO_CHUNK = 60000, PHOTO_LIMIT = 4, PHOTO_RETRIES = 2;
const SS_LINK = /^https?:\/\/(?:m\.)?smartstore\.naver\.com\/([^/?#\s]+)\/products\/(\d+)/;
// 결제·광고 추적값(NaPm, utm_*, fbclid, gclid)만 뗀다. 스마트스토어 상품은 상품 주소만 남긴다. scripts/bean-requests.mjs cleanLink와 같은 결과(tests/viewer-add.test.mjs의 표).
const cleanLink = (u) => {
  const s = u.replace(/[)\],.;]+$/, '');
  const m = SS_LINK.exec(s);
  if (m) return `https://smartstore.naver.com/${m[1]}/products/${m[2]}`;
  try {
    const x = new URL(s);
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|NaPm$|fbclid$|gclid$)/.test(k)) x.searchParams.delete(k);
    return x.toString();
  } catch {
    return s;
  }
};
const linkKey = (u) => { const m = SS_LINK.exec(u); return m ? `ss:${m[1]}/${m[2]}` : cleanLink(u); };
const linksIn = (text) => [...new Set((text.match(/https?:\/\/[^\s<>"']+/g) || []).map(cleanLink))];

function requestStatusOf(issue, pr) {
  if (pr?.merged_at && pr.base?.ref === cfg().branch) return '반영 완료';
  if (issue.state === 'closed') return '닫힘';
  if (pr?.state === 'open') return 'PR 열림';
  if (pr?.state === 'closed') return 'PR 닫힘 · 미반영';
  return issue.labels?.some((l) => (l.name || l) === '처리 중') ? '처리 중' : '접수';
}

// bean-pr.sh가 남긴 "PR: ..." 댓글의 같은 저장소 PR만 확인한다.
async function requestPR(issue, repo) {
  if (!issue.comments) return null;
  let number = null;
  for (let page = 1; ; page++) {
    const comments = await gh(`/repos/${repo}/issues/${issue.number}/comments?per_page=100&page=${page}`);
    for (const c of comments) {
      for (const m of (c.body || '').matchAll(/PR:\s*(https:\/\/github\.com\/[^\s<>]+)/g)) {
        try {
          const u = new URL(m[1]);
          const prefix = `/${repo}/pull/`;
          if (u.pathname.startsWith(prefix) && /^\d+$/.test(u.pathname.slice(prefix.length))) number = u.pathname.slice(prefix.length);
        } catch { /* PR 링크가 아니면 건너뛴다 */ }
      }
    }
    if (comments.length < 100) break;
  }
  return number ? gh(`/repos/${repo}/pulls/${number}`) : null;
}

const requestRuns = new WeakMap();
async function showRequests(panel, repo) {
  if (!panel.isConnected) return;
  const run = (requestRuns.get(panel) || 0) + 1;
  requestRuns.set(panel, run);
  if (localBase || !cfg().token) {
    panel.textContent = 'GitHub을 연결하면 최근 원두 요청의 처리 상태를 볼 수 있어요.';
    return;
  }
  panel.textContent = '최근 요청을 확인하는 중…';
  const current = () => panel.isConnected && cfg().repo === repo && requestRuns.get(panel) === run;
  try {
    const issues = await gh(`/repos/${repo}/issues?labels=${encodeURIComponent(REQUEST_LABEL)}&state=all&sort=created&direction=desc&per_page=10`);
    if (!current()) return;
    // 이슈마다 PR 확인을 동시에 한다(라벨이 없어도 bean-pr.sh가 PR 댓글을 남길 수 있어 건너뛰지 않는다).
    const rows = await Promise.all(issues.filter((i) => !i.pull_request).map(async (issue) => {
      let pr = null, unknown = false;
      try { pr = await requestPR(issue, repo); } catch { unknown = true; }
      const status = requestStatusOf(issue, pr);
      return `<li><span class="badge${status === '반영 완료' ? ' ok' : ''}">${esc(status)}</span> ${aTag({ url: issue.html_url, ext: true }, `#${issue.number} ${esc(issue.title)}`)}${pr ? ` · ${aTag({ url: pr.html_url, ext: true }, 'PR 보기')}` : ''}${unknown ? '<span class="request-note">PR 상태를 확인하지 못했어요. 연결과 토큰의 Pull requests 읽기 권한을 확인해 주세요.</span>' : ''}</li>`;
    }));
    if (!current()) return;
    panel.innerHTML = rows.length ? `<ul class="request-list">${rows.join('')}</ul>` : '<p>아직 보낸 요청이 없어요.</p>';
  } catch (e) {
    if (current()) panel.textContent = e instanceof HttpError && [401, 403, 404].includes(e.status)
      ? '요청을 읽을 수 없어요. 토큰에 Issues 읽기 권한이 있는지 확인해 주세요.'
      : '요청 상태를 불러오지 못했어요. 인터넷 연결을 확인하고 다시 확인해 주세요.';
  }
}

function requestOf({ links, photos, roast, bean, memo, bagAction = '', purchased = '', weight = '', price = '', shop = '', bagId = '' }) {
  const host = (u) => { try { return new URL(u).pathname.split('/')[1] || new URL(u).hostname; } catch { return u; } };
  const what = links.length ? `${host(links[0])}${links.length > 1 ? ` 외 ${links.length - 1}개` : ''}` : `사진 ${photos}장`;
  const title = bean ? `원두 요청: ${bean.replace(/\.md$/, '')} ${bagAction === 'add' ? '재구매' : '보완'}` : `원두 요청: ${what}`;
  const sec = (h, v) => `### ${h}\n\n${v || '_No response_'}`;
  return {
    title,
    body: [sec('상품 링크', links.join('\n')), sec('사진', photos ? `${photos}장 (댓글로 붙임. Claude Code가 읽은 뒤 지워요)` : ''),
      sec('로스팅일', roast), sec('기존 원두', bean), sec('메모', memo),
      ...(bean || purchased || weight || price || shop ? [sec('봉투 작업', bagAction === 'add' ? '재구매' : '정보 보완'), sec('봉투 ID', bagAction === 'add' ? '' : bagId), sec('구매일', purchased), sec('중량(g)', weight), sec('가격(원)', price), sec('구매처', shop)] : [])].join('\n\n'),
  };
}

async function photoData(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, PHOTO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const d = c.toDataURL('image/jpeg', 0.8);
    c.width = c.height = 0;
    return d.slice(d.indexOf(',') + 1);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// 사진 조각 댓글의 머리 표식. 올리다 실패했을 때 이슈 댓글에서 이 표식으로 올리다 만 조각을 찾아 지운다.
const PHOTO_MARK = '<!-- bean-photo';

// 댓글 하나에 65,536자까지라 PHOTO_CHUNK자씩 나눈다.
const photoComments = (name, data) => {
  const n = Math.ceil(data.length / PHOTO_CHUNK);
  return Array.from({ length: n }, (_, k) => `${PHOTO_MARK} name=${name} part=${k + 1}/${n} -->\n<details><summary>사진 ${name} (${k + 1}/${n}) · 읽은 뒤 지워져요</summary>\n\n\`\`\`\n${data.slice(k * PHOTO_CHUNK, (k + 1) * PHOTO_CHUNK)}\n\`\`\`\n</details>`);
};

// 오류 종류(C-4). gh()가 던진 오류의 kind('auth'|'rate'|'perm'|'server'|'client')를 읽는다. HTTP 오류가 아니면 빈 문자열.
// kind가 없는 옛 오류 객체도 상태 코드로 같은 분류를 한다.
const sendKindOf = (e) => {
  if (typeof e?.kind === 'string') return e.kind;
  const s = e?.status;
  if (typeof s !== 'number') return '';
  return e.rateLimited || s === 429 ? 'rate' : s === 401 ? 'auth' : s === 403 || s === 404 ? 'perm' : s >= 500 ? 'server' : 'client';
};
const SEND_RATE = '요청이 많아 GitHub이 잠시 막았어요. 잠시 뒤 다시 보내 주세요.';
const SEND_AUTH = '토큰이 만료되었거나 맞지 않아요. ⚙ 설정에서 새 토큰을 넣어 주세요.';
const SEND_READONLY = '토큰이 읽기 전용이라 사진을 보낼 수 없어요. ⚙ 설정의 안내대로 토큰에 <b>Issues: Read and write</b> 권한을 더 주세요.';
// 보내기·업로드 오류 문구(HTML). 한도·토큰 문제만 따로 말하고, 읽기 전용 문구는 사진을 보낼 때만. 그 밖은 null(일반 오류).
function sendErrorHtml(err, photos) {
  const k = sendKindOf(err);
  if (k === 'rate') return SEND_RATE;
  if (k === 'auth') return SEND_AUTH;
  if (k === 'perm' && photos) return SEND_READONLY;
  return null;
}

// 일시적인 실패(네트워크·5xx)는 두 번까지 다시 해 본다. 토큰·권한·한도 문제는 다시 해도 소용없다.
const sendWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function sendRetry(fn) {
  for (let n = 0; ; n++) {
    try { return await fn(); } catch (e) {
      if (n >= PHOTO_RETRIES || ['auth', 'perm', 'rate'].includes(sendKindOf(e))) throw e;
      await sendWait(800 * (n + 1));
    }
  }
}

// 사진을 올리는 동안 화면이 꺼지지 않게 한다. 지원하지 않거나 거절돼도 올리기는 계속한다.
async function keepScreenAwake() {
  try { return (await navigator.wakeLock?.request('screen')) || null; } catch { return null; }
}

// 요청에 넣을 봉투 ID: 이 기기에서 고른 봉투가 있으면 그것, 없으면 그 원두 파일의 공용 현재 봉투. 파일을 못 읽으면 빈 값.
async function bagIdFor(repo, bean) {
  const saved = load(`bag:${repo}:${bean}`, '');
  if (saved) return saved;
  try { return bagHistory(await readFile(`beans/${bean}`)).current || ''; } catch { return ''; }
}

// 중복 확인: 이미 저장된 원두의 상품 링크(받아 둔 원두 파일만 본다)와 아직 열린 요청의 링크(토큰에 Issues 읽기 권한이 있을 때만).
async function dupsOf(links, bean) {
  const want = new Map(links.map((u) => [linkKey(u), u]));
  const out = [];
  const files = (state.tree?.files || []).filter((f) => f.path.startsWith('beans/') && !NON_BEAN.has(f.path.slice(6)) && f.path.slice(6) !== bean);
  // 열린 요청 조회와 원두 파일 읽기를 동시에 시작한다(결과 순서는 그대로: 저장된 원두 → 보낸 요청).
  const requests = !localBase && cfg().token
    ? Promise.resolve().then(() => gh(`/repos/${cfg().repo}/issues?labels=${encodeURIComponent(REQUEST_LABEL)}&state=open&per_page=100`)).catch(() => null) // Issues 읽기 권한이 없으면 건너뛴다
    : Promise.resolve(null);
  const texts = await Promise.all(files.map((f) => Promise.resolve().then(() => readFile(f.path)).catch(() => null)));
  files.forEach((f, k) => {
    if (texts[k] == null) return;
    const name = f.path.slice(6);
    const row = texts[k].split(/\r?\n/).map(splitRow).find((c) => c && c[0] === '상품 링크');
    for (const u of row ? linksIn(row[1]) : []) if (want.has(linkKey(u))) out.push(`이미 저장된 원두예요: <a href="#/bean/${encodeURIComponent(name)}">${esc(name.replace(/\.md$/, ''))}</a>`);
  });
  for (const i of (await requests) || []) if (linksIn(i.body || '').some((u) => want.has(linkKey(u)))) out.push(`이미 보낸 요청에 있어요: ${aTag({ url: i.html_url, ext: true }, `#${i.number}`)}`);
  return out;
}

function showAdd(target = '') {
  setTab('add');
  const { repo } = cfg();
  view.innerHTML = `
    <h2 style="font-size:19px;margin:4px 0 6px">원두 추가</h2>
    <p>산 원두의 상품 링크나 봉투·원두카드 사진을 보내면 저장소에 <b>원두 요청</b>이 생겨요. Claude Code에서 "원두 요청 처리해줘"라고 하면 사진에서 원두 이름·로스팅일을 읽고 레시피를 만들어 PR로 올려요. PR을 머지하면 원두 목록에 나와요. 사진은 읽은 뒤 지워요.</p>
    <form class="form" id="af">
      <label for="bean">어느 원두</label>
      <select id="bean"><option value="">새 원두</option></select>
      <p class="help">이미 저장한 원두에 상품 링크나 사진을 더 보낼 때 고르세요.</p>
      <label for="bagAction">기존 원두 작업</label>
      <select id="bagAction"><option value="update">정보 보완</option><option value="add">재구매 · 새 봉투 추가</option></select>
      <p class="help">재구매는 위에서 기존 원두를 골라 주세요. 이전 봉투와 레시피는 보존해요.</p>
      <label for="urls">상품 링크 (없으면 비워 두기)</label>
      <textarea id="urls" rows="3" autocapitalize="off" spellcheck="false" placeholder="https://smartstore.naver.com/…&#10;한 줄에 하나씩"></textarea>
      <label for="photos">봉투·원두카드 사진 (${PHOTO_LIMIT}장까지)</label>
      <input id="photos" type="file" accept="image/*" multiple>
      <div class="thumbs" id="thumbs"></div>
      <label for="roast">로스팅일 (알면)</label>
      <input id="roast" type="date">
      <details class="bag-choice"><summary>구매 정보 (선택)</summary>
        <label for="purchased">구매일</label><input id="purchased" type="date">
        <label for="weight">중량(g)</label><input id="weight" type="number" min="0.1" step="any" inputmode="decimal">
        <label for="price">가격(원)</label><input id="price" type="number" min="0" step="1" inputmode="numeric">
        <label for="shop">구매처</label><input id="shop" placeholder="예: 로스터리 온라인몰">
      </details>
      <label for="memo">메모</label>
      <input id="memo" placeholder="예: 아이스만, 500g 샀어요">
      <div class="row"><button class="btn" type="submit" id="send">요청 보내기</button></div>
    </form>
    <div id="amsg" aria-live="polite"></div>
    <section class="requests" aria-labelledby="requestHeading">
      <div class="qhead"><h2 id="requestHeading">최근 원두 요청 10개</h2><button type="button" class="cardbtn" id="refreshRequests">다시 확인</button></div>
      <div id="requests" aria-live="polite"></div>
    </section>`;
  const panel = $('requests'), form = $('af'), message = $('amsg'), send = $('send'), thumbs = $('thumbs'), selectBean = $('bean');
  const refresh = $('refreshRequests');
  let refreshing = 0;
  const refreshRequests = async () => {
    const run = ++refreshing;
    refresh.disabled = true;
    try { await showRequests(panel, repo); } finally { if (run === refreshing) refresh.disabled = false; }
  };
  refresh.addEventListener('click', refreshRequests);
  refreshRequests();
  const msg = (html, ok) => { message.innerHTML = `<p class="msg${ok ? ' ok' : ''}">${html}</p>`; };
  // 임시 저장: 입력하는 대로 이 기기에 남겨 두고(사진 제외), 화면을 다시 열면 되살린다. 보내기에 성공하면(그 사이 더 새로 저장한 게 없을 때만) 지운다.
  // 저장소·브랜치마다 따로 저장한다(화면을 연 시점의 연결 기준. 보내는 중에 화면을 떠나도 같은 키를 쓴다).
  const DRAFT_KEY = draftKeyOf();
  const DRAFT_FIELDS = ['urls', 'roast', 'purchased', 'weight', 'price', 'shop', 'memo'];
  const bagAction = $('bagAction');
  const draft = load(DRAFT_KEY, null);
  const mine = draft && typeof draft === 'object' && (draft.target || '') === target ? draft : null;
  if (mine) for (const id of DRAFT_FIELDS) if (typeof mine[id] === 'string') $(id).value = mine[id];
  // 어느 원두·어떤 작업(정보 보완·재구매)인지는 원두 목록(fillBeans)이 옵션을 채운 뒤에야 되살릴 수 있다. 목록이 오기 전에 저장해도
  // 잃지 않게 쥐고 있다가(saveDraft가 이 값을 쓴다) 처음 채울 때 쓴다. 그 사이 사용자가 작업을 바꿨으면 바꾼 값이 이긴다.
  let wanted = mine && typeof mine.bean === 'string' ? { bean: mine.bean, bagAction: mine.bagAction === 'add' ? 'add' : 'update' } : null;
  bagAction.addEventListener('change', () => { if (wanted) wanted.bagAction = bagAction.value; });
  const draftNow = () => {
    const d = Object.fromEntries(DRAFT_FIELDS.map((id) => [id, $(id).value]));
    if (!Object.values(d).some((v) => v.trim())) return null;
    const b = wanted || { bean: selectBean.value, bagAction: bagAction.value };
    return { target, bean: b.bean, bagAction: b.bagAction, ...d };
  };
  const saveDraft = () => { const d = draftNow(); if (d) save(DRAFT_KEY, d); else drop(DRAFT_KEY); };
  const storedDraft = () => { try { return localStorage.getItem(KEY + DRAFT_KEY); } catch { return null; } }; // 저장된 글자 그대로(보낸 뒤 바뀌었는지 비교)

  // 기존 원두 목록. 목록 캐시 없이 열었다면 sync()가 목록을 받은 뒤 다시 불러 채운다(여러 번 불려도 옵션이 겹치지 않는다).
  let filled = false;
  // 임시 저장한 원두를 되살리려는데 목록을 못 읽었다(restoreFailed). 그때는 새 원두로 보내도 되는지 한 번 물어본다.
  let restoreFailed = false, restoreAcked = false;
  const fillBeans = async () => {
    if (!state.tree || !selectBean.isConnected) return;
    try {
      const rows = rowsOf(await readFile('beans/INDEX.md'));
      const files = rows.map((r) => fileOf(r['파일'] || ''));
      // 처음 채울 때만: 임시 저장한 원두(목록에 있을 때)가 주소로 받은 대상보다 앞선다. 그 뒤에 사용자가 고른 "새 원두"(빈 값)는 그대로 둔다.
      const first = !filled;
      const keep = first && wanted && (wanted.bean === '' || files.includes(wanted.bean)) ? wanted : null;
      const chosen = first ? (keep ? keep.bean : target) : selectBean.value;
      filled = true;
      for (const o of selectBean.querySelectorAll('option[data-row]')) o.remove();
      selectBean.insertAdjacentHTML('beforeend', rows.map((r, k) => {
        const f = files[k];
        return f ? `<option data-row="1" value="${esc(f)}">${esc(plain(`${r['로스터리'] || ''} · ${r['원두'] || ''}`))}</option>` : '';
      }).join(''));
      selectBean.value = chosen;
      if (keep) bagAction.value = keep.bagAction; // 원두 다음에 작업(재구매면 새 봉투를 만든다)
      if (first) wanted = null;
    } catch { restoreFailed = true; /* 목록 없이 새 원두만 */ }
  };
  state.fillBeans = fillBeans;
  fillBeans();
  const clearPreviews = () => {
    for (const img of thumbs.querySelectorAll('img')) URL.revokeObjectURL(img.src);
    thumbs.innerHTML = '';
  };
  form.addEventListener('input', saveDraft);
  form.addEventListener('change', saveDraft);
  $('photos').addEventListener('change', () => {
    clearPreviews();
    $('thumbs').innerHTML = [...$('photos').files].slice(0, PHOTO_LIMIT).map((f) => `<img alt="" src="${URL.createObjectURL(f)}">`).join('');
    for (const img of $('thumbs').querySelectorAll('img')) img.addEventListener('load', () => URL.revokeObjectURL(img.src), { once: true });
  });

  let confirmed = false, busy = false;
  $('af').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    // 임시 저장한 원두·작업(예: 재구매)을 아직 되살리지 못했다. 이때 보내면 폼의 기본값(새 원두·정보 보완)으로 요청이 만들어져
    // 재구매가 새 원두 요청이 되고 임시 저장도 지워진다. 목록이 와서 되살릴 때까지(또는 못 읽었다고 알려 줄 때까지) 막는다.
    if (wanted && wanted.bean) {
      if (!restoreFailed) return msg('저장해 둔 원두를 불러오는 중이에요. 잠시 뒤 요청 보내기를 다시 눌러 주세요.');
      if (!restoreAcked) { restoreAcked = true; return msg('저장해 둔 원두를 목록에서 불러오지 못했어요. 이대로 새 원두로 보내려면 요청 보내기를 한 번 더 눌러 주세요.'); }
    }
    const links = linksIn($('urls').value);
    const files = [...$('photos').files];
    const req = { links, photos: files.length, roast: $('roast').value, bean: $('bean').value, memo: $('memo').value.trim(), bagAction: $('bagAction').value, purchased: $('purchased').value, weight: $('weight').value, price: $('price').value, shop: $('shop').value.trim() };
    if (req.bagAction === 'add' && !req.bean) return msg('재구매할 기존 원두를 골라 주세요.');
    if (!links.length && !files.length && !(req.bean && (req.roast || req.memo || req.bagAction === 'add' || req.purchased || req.weight || req.price || req.shop))) return msg('상품 링크나 사진을 넣어 주세요.');
    if (files.length > PHOTO_LIMIT) return msg(`사진은 ${PHOTO_LIMIT}장까지 보낼 수 있어요.`);
    if (files.length && (localBase || !cfg().token)) return msg('사진은 이 화면에서 바로 보내야 해요. ⚙ 설정에서 토큰을 넣어 주세요.');
    busy = true;
    send.disabled = true;
    const sentDraft = storedDraft(); // 지금 보내는 임시 저장. 사진을 올리는 사이 다른 화면에서 새로 쓴 글을 지우지 않게 기억해 둔다.
    let awake = null;
    try {
      if (!confirmed && links.length) {
        msg('같은 원두가 이미 있는지 보는 중…');
        const dups = await dupsOf(links, req.bean);
        if (dups.length) {
          confirmed = true;
          return msg(`${dups.join('<br>')}<br>그래도 보내려면 <b>요청 보내기</b>를 한 번 더 눌러 주세요. 있는 원두에 붙이려면 위에서 그 원두를 고르세요.`);
        }
      }
      // 기기에서 고른 봉투가 없으면 그 원두 파일의 현재 봉투 ID를 확정해 보낸다
      req.bagId = req.bean && req.bagAction !== 'add' ? await bagIdFor(repo, req.bean) : '';
      const { title, body } = requestOf(req);
      let issue;
      try {
        msg('보내는 중…');
        if (files.length) awake = await keepScreenAwake();
        // 사진이 있으면 제목에 표식을 붙여 만들고, 사진을 모두 올린 뒤 뗀다(올리다 만 요청이 처리 대상이 되지 않게)
        issue = await gh(`/repos/${repo}/issues`, { title: files.length ? UPLOADING + title : title, body, labels: [REQUEST_LABEL] });
      } catch (err) {
        const k = sendKindOf(err);
        const why = sendErrorHtml(err, files.length);
        if (files.length || k === 'rate') return msg(why || esc(errText(err)));
        if (!(k === 'auth' || k === 'perm' || (k === 'client' && err.status === 422))) return msg(esc(errText(err)));
        const form = `https://github.com/${repo}/issues/new?` + new URLSearchParams({ template: 'bean-request.yml', title, urls: links.join('\n'), roast: req.roast, bean: req.bean, memo: req.memo, kind: req.bagAction === 'add' ? '재구매' : '정보 보완', bagid: req.bagId, purchased: req.purchased, weight: req.weight, price: req.price, shop: req.shop });
        return msg(`${k === 'auth' ? `${SEND_AUTH} 링크만 보내는 거라면 GitHub 화면에서 바로 보낼 수 있어요.` : '토큰이 읽기 전용이라 여기서 바로 보낼 수 없어요.'} GitHub 화면에서 <b>Create</b>를 눌러 주세요.<br><a class="btn" href="${esc(form)}" target="_blank" rel="noopener noreferrer">GitHub에서 요청 보내기</a>`);
      }
      const commentIds = [];
      try {
        for (let k = 0; k < files.length; k++) {
          msg(`사진 ${k + 1}/${files.length} 줄이는 중…`);
          const parts = photoComments(`photo-${k + 1}.jpg`, await photoData(files[k]));
          for (let i = 0; i < parts.length; i++) {
            msg(`사진 ${k + 1}/${files.length} · 조각 ${i + 1}/${parts.length} 올리는 중…`);
            const comment = await sendRetry(() => gh(`/repos/${repo}/issues/${issue.number}/comments`, { body: parts[i] }));
            commentIds.push(comment.id);
          }
        }
        if (files.length) await sendRetry(() => gh(`/repos/${repo}/issues/${issue.number}`, { title }, 'PATCH')); // 표식 떼기
      } catch (err) {
        // 올리다 만 사진 조각을 지운다. 서버에는 저장됐는데 응답만 사라져 다시 보낸 조각은 commentIds에 없으므로,
        // 이슈의 댓글을 직접 읽어 사진 표식이 붙은 것을 모두 지운다. 목록을 못 읽으면 아는 것만 지우고 안내를 보인다.
        let cleanupFailed = false;
        const ids = new Set(commentIds);
        try {
          for (let page = 1; ; page++) {
            const comments = await gh(`/repos/${repo}/issues/${issue.number}/comments?per_page=100&page=${page}`);
            if (!Array.isArray(comments)) throw new ResponseError('comments');
            for (const c of comments) if (typeof c?.body === 'string' && c.body.includes(PHOTO_MARK)) ids.add(c.id);
            if (comments.length < 100) break;
          }
        } catch { cleanupFailed = true; }
        for (const id of ids) {
          try { await gh(`/repos/${repo}/issues/comments/${id}`, undefined, 'DELETE'); } catch { cleanupFailed = true; }
        }
        try { await gh(`/repos/${repo}/issues/${issue.number}`, { state: 'closed', state_reason: 'not_planned' }, 'PATCH'); } catch { cleanupFailed = true; }
        const why = sendErrorHtml(err, true);
        return msg((why ? `${why}<br>` : '') + (cleanupFailed
          ? `#${issue.number}에 사진 일부가 남았어요. Claude Code에서 '원두 요청 사진 정리해줘'라고 하면 지워요.`
          : `사진을 올리지 못해 요청 #${issue.number}을 닫았어요. 다시 보내 주세요.`));
      }
      form.reset();
      clearPreviews();
      if (storedDraft() === sentDraft) drop(DRAFT_KEY); // 그 사이 더 새로 저장된 글이 있으면 남긴다
      confirmed = false;
      msg(`요청을 보냈어요. ${aTag({ url: issue.html_url, ext: true }, `#${issue.number} 보기`)}<br>Claude Code에서 "원두 요청 처리해줘"라고 하면 돼요.`, true);
      if (panel.isConnected) refreshRequests();
    } finally {
      try { await awake?.release(); } catch { /* 이미 풀렸다 */ }
      busy = false;
      send.disabled = false;
    }
  });
  for (const id of ['urls', 'bean']) $(id).addEventListener('input', () => { confirmed = false; });
}

// 화면 이름(탭 제목). 원두 상세는 showBean이 원두 이름으로 다시 정한다.
const TITLE_SUFFIX = ' · 원두 노트';
const screenTitle = (kind, arg) => (kind === 'bean' && arg ? '원두 상세' : kind === 'wish' ? '구매 후보' : kind === 'docs' ? '가이드'
  : kind === 'doc' && arg ? (DOC_NAMES[arg] || '가이드') : kind === 'settings' ? '설정' : kind === 'add' ? '원두 추가' : '원두 목록') + TITLE_SUFFIX;

// 화면을 바꾼 뒤 제목(문서의 h1, 설정·추가 화면의 맨 위 h2. 없으면 화면 영역)으로 포커스를 옮겨, 낭독·키보드 사용자가 바뀐 것을 알게 한다.
// 목록 화면의 h2("다 마신 원두")는 목록 아래에 있어 제목으로 쓰지 않는다.
function focusView() {
  try {
    const target = view.querySelector(':scope > h2, .doc h1') || view;
    target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  } catch { /* 포커스는 편의일 뿐이다 */ }
}

// route({ background: true })는 같은 화면을 조용히 다시 그린다(동기화가 목록·파일 변화를 반영할 때). 제목·포커스는 건드리지 않는다.
function route(opts) {
  const background = opts?.background === true;
  const seq = ++screen;
  if (!background) { rendered.clear(); setStatus(); } // 다른 화면으로 옮겼다: 이전 화면이 그린 사본 기록과 그 표시는 버린다
  const h = location.hash.replace(/^#\/?/, '');
  const [kind, ...rest] = h.split('/');
  let arg;
  try { arg = decodeURIComponent(rest.join('/')); } catch { arg = ''; } // 잘못된 주소는 목록으로 돌아간다
  if (!background) document.title = screenTitle(kind, arg);
  let shown;
  if (kind === 'bean' && arg) shown = showBean(arg, { background });
  else if (kind === 'wish') shown = showWish();
  else if (kind === 'docs') shown = showDocs();
  else if (kind === 'doc' && arg) shown = showDoc(arg);
  else if (kind === 'settings') shown = showSettings();
  else if (kind === 'add') shown = showAdd(arg);
  else shown = showBeans();
  // 화면이 그려진 뒤(그 사이 다른 화면으로 옮겼다면 하지 않는다) 포커스를 옮긴다. 반환값은 그대로 돌려준다.
  if (!background) Promise.resolve(shown).then(() => { if (seq === screen) focusView(); }, () => {});
  return shown;
}

window.addEventListener('hashchange', route);
window.addEventListener('hashchange', () => { state.restore = null; }); // 다른 화면으로 옮기면 남은 스크롤 복원 값은 버린다
window.addEventListener('online', () => sync({ force: true })); // 연결이 돌아오면 바로 다시 받고, 못 읽어 오류로 남은 화면도 복구한다
$('bSync').addEventListener('click', () => sync({ force: true }));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
setStatus();
route();
sync();
if (!localBase) registerSW();
