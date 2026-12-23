// film.json 在页面里的一份：读、改、存、等新版。
// 改动先落在本地马上生效，攒四分之一秒一起送出去；服务断了一直重试，恢复后补存。别处改了（Agent 收了新版）自己更新，正在写的不受影响。
export const data = { S: null, waiting: false, offline: false };
const seen = new Set(), empty = () => ({ picks: {}, comments: {}, targets: {} });
let pending = empty(), saving = false, timer = 0, rev = '';

/** 有变化就叫一声：f(原因)，原因是 'edit'、'news'（别处改了，带上以前的样子）、'link'（连上、断开、Agent 来等了）。 */
export const watch = (f) => seen.add(f);
const tell = (why, before) => { for (const f of seen) f(why, before); };
const dirty = () => 'overall' in pending || ['picks', 'comments', 'targets'].some((k) => Object.keys(pending[k]).length);

const post = async (at, body) => {
  const r = await fetch(at, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Film': '1' }, body: JSON.stringify(body) }), j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { refused: true });
  return j;
};
const link = (offline, waiting = data.waiting) => { if (offline !== data.offline || waiting !== data.waiting) { Object.assign(data, { offline, waiting }); tell('link'); } };

function apply(S, p) {
  for (const [id, x] of Object.entries(p.picks)) Object.assign((S.picks[id] ??= {}), x);
  for (const [id, x] of Object.entries(p.comments)) {
    const old = S.comments.find((c) => c.id === id);
    if (x === null) S.comments = S.comments.filter((c) => c !== old);
    else if (old) Object.assign(old, x); else S.comments.push({ ...x, id });
  }
  for (const t of S.targets) Object.assign(t, p.targets[t.id]);
  if ('overall' in p) S.overall = p.overall;
}
function edit(p) {
  apply(data.S, { ...empty(), ...p });
  for (const k of ['picks', 'targets', 'comments']) for (const [id, x] of Object.entries(p[k] ?? {})) pending[k][id] = x && pending[k][id] ? { ...pending[k][id], ...x } : x;
  if ('overall' in p) pending.overall = p.overall;
  clearTimeout(timer); timer = setTimeout(flush, 250);
  tell('edit');
}
export const setPick = (id, x) => edit({ picks: { [id]: x } });
export const setComment = (id, x) => edit({ comments: { [id]: x } });       // x 是 null 就删掉
export const setTarget = (id, x) => edit({ targets: { [id]: x } });
export const setOverall = (text) => edit({ overall: text });
export const newId = () => `c${Math.max(0, ...data.S.comments.map((c) => +c.id.slice(1) || 0)) + 1}`;

export async function flush() {
  clearTimeout(timer);
  if (saving) { timer = setTimeout(flush, 100); return; }
  if (!dirty()) return;
  const body = pending;
  pending = empty(); saving = true;
  try { rev = (await post('/api/save', body)).rev; link(false); } catch (e) {
    if (e.refused) { console.error('没有保存成功', e); return; }              // 服务说内容不对：重试也一样，别挡住后面的
    const later = pending;                                                    // 放回去，后来又改过的以后来的为准
    pending = body;
    for (const k of ['picks', 'comments', 'targets']) for (const [id, x] of Object.entries(later[k])) pending[k][id] = x && pending[k][id] ? { ...pending[k][id], ...x } : x;
    if ('overall' in later) pending.overall = later.overall;
    link(true);
    timer = setTimeout(flush, 2000);
  } finally { saving = false; }
}
/** 提交这一轮：先把手上的存完。 */
export async function submit(v, approve_rest) {
  for (let k = 0; dirty() || saving; k++) { if (k > 50) throw new Error('与本机服务的连接已中断'); await flush(); if (dirty() || saving) await new Promise((r) => setTimeout(r, 100)); }
  const r = await post('/api/submit', { v, approve_rest });
  await load();
  return r;
}

async function load() {
  const before = data.S, S = await (await fetch('/api/state', { cache: 'no-store' })).json();
  if (S.error) throw new Error(S.error);
  rev = S.rev;
  apply(S, pending);
  data.S = S;
  link(false, S.waiting);
  tell('news', before);
}
async function poll() {
  try {
    const r = await (await fetch('/api/rev', { cache: 'no-store' })).json();
    link(false, r.waiting);
    if (r.rev !== rev && !saving) await load();
  } catch { link(true); }
  setTimeout(poll, 1200);                                                     // 本机的服务，隔一会儿问一次文件改过没有
}
export async function start() { await load(); poll(); }
window.addEventListener('beforeunload', (e) => { if (dirty()) { flush(); e.preventDefault(); } });
