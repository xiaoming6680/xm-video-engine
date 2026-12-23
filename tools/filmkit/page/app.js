// 审片页的操作。读写在 data.js，播放在 player.js，时间轴在 timeline.js，子选项的水滴在 liquid.js。
// 动效的规矩：播放、认可、写意见、切版本这些常用的即时生效，不加动画；只有子选项展开、内容增减才动，而且随时能打断。
import { data, flush, newId, setComment, setOverall, setPick, setTarget, start, submit, watch } from './data.js';
import { icon } from './icons.js';
import { current, pour, warm } from './liquid.js';
import { Player } from './player.js';
import { Timeline } from './timeline.js';

const $ = (id) => document.getElementById(id), MUTE = new URLSearchParams(location.search).has('mute');      // ?mute：自动测试时不出声
const KEEP = '保留', TAGS = [KEEP, '过快', '过慢', '未卡拍', '看不清', '被遮挡', '生硬', '单调', '杂乱', '粗糙'];
const OPEN = ['draft', 'open', 'done'], near = (x, a, b) => Math.min(b, Math.max(a, x));
const remember = (k, v) => { try { if (v === undefined) return localStorage.getItem(`film.${k}`); localStorage.setItem(`film.${k}`, v); } catch { /* 浏览器不让存就不记 */ } return null; };
const make = (tag, cls, ...kids) => { const x = document.createElement(tag); if (cls) x.className = cls; x.append(...kids); return x; };

const ui = { seg: null, form: null, focus: null, submitted: false, fresh: false, undo: [], redo: [] };
let S, film, player, line;

// ---------------------------------------------------------------- 查
const clock = (t, d = 1) => { const x = Math.max(0, t - film[0]) + 1e-6, m = Math.floor(x / 60); return `${m}:${(Math.floor((x - m * 60) * 10 ** d) / 10 ** d).toFixed(d).padStart(d ? 3 + d : 2, '0')}`; };
const segAt = (t) => S.segments.findLast((s) => t >= s.t0 - 1e-6) ?? S.segments[0];
const segBy = (id) => S.segments.find((s) => s.id === id), named = (s) => s.name || `第 ${S.segments.indexOf(s) + 1} 段`;
const covers = (v, s) => v && v.t0 <= s.t0 + 0.5 && s.t1 - 0.5 <= v.t1;
const newest = () => S.versions.at(-1), pick = (s) => S.picks[s.id] ?? {}, said = (s, kinds = OPEN) => S.comments.filter((c) => kinds.includes(c.state) && segAt(c.t) === s);
const isKeep = (c) => c.tags?.length === 1 && c.tags[0] === KEEP && !c.text;
/** 新版在这一段里改动过的几处。 */
const changes = (s) => (newest()?.changed ?? []).filter(([a, b]) => a < s.t1 - 0.05 && b > s.t0 + 0.05).map(([a, b]) => [Math.max(a, s.t0), Math.min(b, s.t1)]);
/** 这一段现在怎样：颜色、一句话。 */
function status(s) {
  const p = pick(s), v = newest();
  if (p.locked) return v?.touched?.includes(s.id) && p.pick !== v.id ? ['news', `已认可 ${p.pick}，但 ${v.id} 的画面有改动`] : ['good', `已认可（${p.pick}）`];
  if (p.pick === 'none') return ['redo', '需重做'];
  if (said(s, ['done']).length) return ['news', `${said(s, ['done']).length} 条意见待验收`];
  if (said(s).some((c) => !isKeep(c))) return ['note', `${said(s).filter((c) => !isKeep(c)).length} 条意见`];
  if (v?.vs && changes(s).length) return ['news', '新版有改动'];
  return ['', p.plan && !p.plan_ok ? '打算待确认' : S.versions.some((x) => covers(x, s)) ? '未表态' : '尚无画面'];
}
/** 还要看的：上一轮的意见逐条验收，新版改动过的地方；第一次看就是没表态的段落。按时间排。 */
function todo() {
  const v = newest(), out = [];
  for (const s of S.segments) {
    const [state] = status(s), done = said(s, ['done']);
    if (done.length) out.push(...done.map((c) => ({ kind: 'check', id: c.id, t: c.t, loop: [Math.max(film[0], c.t - 1.2), Math.min(film[1], c.t + 2.8)] })));
    else if (state === 'news') out.push(...changes(s).map(([a, b]) => ({ kind: 'change', id: `${s.id}@${a}`, t: a, loop: [Math.max(film[0], a - 0.5), Math.min(film[1], b + 0.5)] })));
    else if (!state && !v?.vs && covers(v, s)) out.push({ kind: 'seg', id: s.id, t: s.t0 });
  }
  if (!out.length) for (const s of S.segments) if (!status(s)[0] && covers(v, s)) out.push({ kind: 'seg', id: s.id, t: s.t0 });
  return out.sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------- 提示
let toastTimer = 0, hudTimer = 0;
function toast(text, action, run, ms = 5000) {
  const box = $('toast');
  box.replaceChildren(make('span', '', text));
  if (action) { const b = make('button', 'fill', action); b.onclick = () => { box.hidden = true; run(); }; box.append(b); }
  box.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { box.hidden = true; }, ms);
}
/** 画面上闪一下的状态：切了版本、改了倍速。 */
function hud(text) { const x = $('hud'); x.textContent = text; x.classList.add('show'); clearTimeout(hudTimer); hudTimer = setTimeout(() => x.classList.remove('show'), 700); }
/** 悬停提示：说明，加快捷键。 */
const hint = (el, text, key = '') => { el.dataset.tip = text; el.dataset.key = key; el.setAttribute('aria-label', text); };
let tipTimer = 0;
addEventListener('pointerover', (e) => {
  const el = e.target.closest?.('[data-tip]'), box = $('tip');
  clearTimeout(tipTimer);
  if (!el || e.pointerType === 'touch') { box.hidden = true; return; }
  const show = () => {
    if (!el.isConnected || el.getAttribute('aria-expanded') === 'true') return;
    box.replaceChildren(make('span', '', el.dataset.tip), ...(el.dataset.key ? [make('kbd', '', el.dataset.key)] : []));
    box.hidden = false;
    const r = el.getBoundingClientRect(), up = r.top > 90;
    box.style.left = `${near(r.x + r.width / 2, box.offsetWidth / 2 + 8, innerWidth - box.offsetWidth / 2 - 8)}px`;
    box.style.top = up ? `${r.top - box.offsetHeight - 9}px` : `${r.bottom + 9}px`;
  };
  if (box.hidden) tipTimer = setTimeout(show, 450); else show();                        // 已经在看提示了，换下一个不用再等
});
addEventListener('pointerdown', () => { clearTimeout(tipTimer); $('tip').hidden = true; }, true);

// ---------------------------------------------------------------- 做一件事：记进撤销
/** 改几处（picks、comments：改完的样子），说得出名字，能撤销、能重做。t 是在哪一刻，撤销时画面跳过去让人看见。 */
function act(name, t, { picks = {}, comments = {} }) {
  const old = { picks: Object.fromEntries(Object.keys(picks).map((id) => [id, { pick: '', locked: false, ...structuredClone(S.picks[id] ?? {}) }])), comments: Object.fromEntries(Object.keys(comments).map((id) => [id, structuredClone(S.comments.find((c) => c.id === id) ?? null)])) };
  put({ picks, comments });
  ui.undo.push({ name, t, old, now: { picks, comments } }); ui.redo.length = 0;
}
const put = ({ picks, comments }) => { for (const [id, x] of Object.entries(picks)) setPick(id, x); for (const [id, x] of Object.entries(comments)) setComment(id, x); };
function undo(back = true) {
  const x = (back ? ui.undo : ui.redo).pop();
  if (!x) { hud(back ? '没有可撤销的操作' : '没有可重做的操作'); return; }
  (back ? ui.redo : ui.undo).push(x);
  put(back ? x.old : x.now);
  if (!player.playing) player.seek(x.t);
  hud(`${back ? '已撤销' : '已重做'}：${x.name}`);
}

// ---------------------------------------------------------------- 认可、重做、验收
function approve(s = ui.seg, stay = false) {
  if (ui.focus?.kind === 'check') { pass(S.comments.find((c) => c.id === ui.focus.id)); return; }
  const v = player.main?.v, p = pick(s), left = said(s).filter((c) => !isKeep(c));
  if (!covers(v, s)) { hud('本段尚无画面'); return; }
  if (left.length) { if (ui.focus && !stay) go(1); else toast(`${named(s)}还有 ${left.length} 条意见未了结，验收或删除后方可认可。`); return; }
  if (p.locked && p.pick === v.id) { act(`撤销认可${named(s)}`, s.t0, { picks: { [s.id]: { pick: '', locked: false } } }); return; }
  act(`认可${named(s)}`, s.t0, { picks: { [s.id]: { pick: v.id, locked: true } } });
  if (!stay && (!player.playing || ui.focus)) go(1);                                      // 正连着看就接着放，不打断
}
function again(s = ui.seg) {
  const on = pick(s).pick === 'none';
  act(on ? `撤销重做${named(s)}` : `重做${named(s)}`, s.t0, { picks: { [s.id]: { pick: on ? '' : 'none', locked: false } } });
  if (!on && (!player.playing || ui.focus)) go(1);
}
/** 这条意见处理得可以。这一段的意见都通过了，就算认可这一段。 */
function pass(c) {
  const s = segAt(c.t), v = newest(), last = said(s).filter((x) => x !== c && !isKeep(x)).length === 0 && covers(v, s) && !pick(s).locked;
  act('通过意见', c.t, { comments: { [c.id]: { state: 'ok' } }, picks: last ? { [s.id]: { pick: v.id, locked: true } } : {} });
  if (last) hud(`${named(s)}的意见均已通过，已认可`);
  go(1);
}

// ---------------------------------------------------------------- 写意见
/** 开始写：画面停住，记下这一刻。x 可以带 id（改已有的）、redo（验收不通过，接着提）、box（框）、tags。 */
function write(x = {}) {
  if (!player.main && !x.v) { hud('尚无可供评论的画面'); return; }
  current()?.close();
  const resume = x.resume ?? player.playing;
  player.pause();
  const c = x.id && S.comments.find((q) => q.id === x.id);
  if (ui.form && !x.id) Object.assign(ui.form, { box: x.box ?? ui.form.box, t: x.t ?? ui.form.t, v: x.v ?? ui.form.v });
  else ui.form = { t: player.now(), v: player.main?.v.id ?? '', tags: [], box: null, ...(c && !x.redo ? { t: c.t, v: c.v, tags: [...(c.tags ?? [])], box: c.box ?? null } : {}), ...x, resume };
  if (c && !x.redo) { $('text').value = c.text ?? ''; player.seek(c.t); }
  renderNote();
  grow(); $('text').focus();
}
function unwrite(resume = ui.form?.resume) {
  ui.form = null; $('text').value = ''; $('text').blur();
  renderNote(); grow(); renderMarks();
  if (resume) player.play();
}
function keepNote() {
  const f = ui.form, text = $('text').value.trim();
  if (!f) return;
  if (!text && !f.tags.length && !f.box) { unwrite(); return; }
  const s = segAt(f.t), p = pick(s), c = f.id && S.comments.find((q) => q.id === f.id), at = new Date().toISOString().slice(0, 19);
  const next = c && f.redo ? { state: 'draft', t: f.t, v: f.v, box: f.box, tags: f.tags, text: c.text, again: [...(c.again ?? []), { v: f.v, text: [f.tags.join('、'), text].filter(Boolean).join('；'), reply: c.reply ?? '' }] }
    : { t: +f.t.toFixed(3), v: f.v, text, tags: f.tags, box: f.box, state: c?.state ?? 'draft', at };
  const open = p.locked && !isKeep(next);                                                // 提了意见就不算认可了
  act(c ? '修改意见' : '写意见', f.t, { comments: { [c?.id ?? newId()]: next }, picks: open ? { [s.id]: { pick: '', locked: false } } : {} });
  if (open) toast(`${named(s)}已改为有意见，不再计入认可。`);
  const moved = !!ui.focus;                                                              // 正逐处看：写完就去下一处
  unwrite(moved ? false : f.resume);
  if (moved) go(1); else if (f.resume) player.seek(Math.max(film[0], f.t - 0.6));         // 退回一点接着放，不丢上下文
}
/** 标签：正在写就贴上去；没在写，点一下就记一条，画面不停。 */
function tag(name) {
  if (ui.form) { const i = ui.form.tags.indexOf(name); if (i >= 0) ui.form.tags.splice(i, 1); else ui.form.tags.push(name); renderNote(); $('text').focus(); return; }
  if (!player.main) return;
  const t = +player.now().toFixed(3), s = segAt(t), open = pick(s).locked && name !== KEEP;
  act(`写意见“${name}”`, t, { comments: { [newId()]: { t, v: player.main.v.id, text: '', tags: [name], box: null, state: 'draft', at: new Date().toISOString().slice(0, 19) } }, picks: open ? { [s.id]: { pick: '', locked: false } } : {} });
  hud(`已记录：${name}`);
}
const remove = (c) => act('删除意见', c.t, { comments: { [c.id]: null } });

// ---------------------------------------------------------------- 走到下一处
function go(step) {
  $('toast').hidden = true;
  const list = todo().filter((x) => x.id !== ui.focus?.id);
  if (!list.length) { ui.focus = null; player.loop = null; render(); hud('没有待看的内容'); return; }
  if (ui.fresh) { ui.fresh = false; look(list[0]); return; }                            // 新版刚到：从第一处看起
  const t = ui.focus?.t ?? player.now(), at = step > 0 ? list.find((x) => x.t > t + 0.05) ?? list[0] : list.findLast((x) => x.t < t - 0.05) ?? list.at(-1);
  look(at);
}
async function look(x) {
  ui.focus = x;
  player.only = null; player.loop = x.loop ?? null;
  await player.use(x.kind === 'seg' ? player.main?.v ?? newest() : newest());
  if (ui.focus !== x) return;
  const c = x.kind === 'check' && S.comments.find((q) => q.id === x.id);
  if (c) player.against(S.versions.find((v) => v.id === (c.again?.at(-1)?.v ?? c.v)));    // 按住 B 看当时那一版
  player.seek(x.loop?.[0] ?? x.t); player.play();
  render();
}
const blur = () => { if (ui.focus) { ui.focus = null; player.loop = null; render(); } };

// ---------------------------------------------------------------- 画
function render() {
  if (!S) return;
  const states = S.segments.map((s) => [s, ...status(s)]), good = states.filter((x) => x[1] === 'good').length, list = todo(), v = player.main?.v, news = newest();
  document.title = `${S.name}，审片`;
  $('name').textContent = S.name;
  $('count').textContent = S.versions.length ? `已认可 ${good} / ${S.segments.length} 段` : '尚无版本';
  $('news').hidden = !news?.note; $('news').textContent = news?.note ? `${news.id}：${news.note}` : ''; hint($('news'), news?.note ?? '');
  $('ring').setAttribute('aria-label', `已认可 ${good} / ${S.segments.length} 段`);
  $('arc').style.strokeDashoffset = 100 - (good / Math.max(1, S.segments.length)) * 100; $('arc').style.opacity = good ? 1 : 0;
  const topics = S.targets.length + states.filter(([s]) => pick(s).plan).length;
  $('toBoard').hidden = !topics || !S.versions.length; $('toBoard').textContent = $('board').hidden ? '方向与打算' : '返回画面';
  // 工具栏
  $('ver').hidden = !v; $('ver').replaceChildren(make('span', '', v?.id ?? ''), make('i', '')); if (S.versions.length > 1) $('ver').lastChild.innerHTML = icon('updown'); $('ver').inert = S.versions.length < 2;
  $('todo').textContent = list.length ? `待看 ${list.length} 处` : ''; $('prev').disabled = $('next').disabled = !list.length;
  $('duo').classList.toggle('on', player.duo); $('duo').disabled = S.versions.length < 2;
  $('rate').textContent = `${player.rate}×`; $('rate').classList.toggle('on', player.rate !== 1);
  $('vol').innerHTML = icon(player.volume ? 'volume' : 'mute');
  $('opts').classList.toggle('on', !!player.only || (!!player.loop && !ui.focus) || player.hq);
  $('empty').hidden = !!S.versions.length || topics > 0; $('empty').textContent = 'Agent 收录版本后，画面将自动出现在此处。';
  document.body.classList.toggle('early', !S.versions.length);                          // 还没有画面：只留方向、打算和提交
  if (!S.versions.length && topics) $('board').hidden = false;
  if (!$('board').hidden) renderBoard();
  // 时间轴
  let n = 0;
  line.set({
    r0: film[0], r1: film[1], bars: S.bars, bands: news?.vs ? news.changed ?? [] : [],
    segs: states.map(([s, state, word]) => ({ id: s.id, t0: s.t0, t1: s.t1, name: named(s), state, title: `${named(s)}  ${clock(s.t0)}–${clock(s.t1)}  ${word}`, has: S.versions.some((x) => covers(x, s)) })),
    pins: S.comments.toSorted((a, b) => a.t - b.t).map((c) => ({ id: c.id, t: c.t, n: ++n, state: c.state === 'ok' ? 'ok' : c.state === 'done' ? 'done' : isKeep(c) ? 'keep' : '', title: `${clock(c.t)}  ${words(c)}` })),
  });
  line.strip(news);
  renderNote(); renderCheck(); renderSeg(); renderList(); renderFoot(); renderMarks();
}
const words = (c) => [c.tags?.join('、'), c.text, ...(c.again ?? []).map((a) => a.text)].filter(Boolean).join('；') || '已标出位置';

function renderNote() {
  const f = ui.form, t = f ? f.t : player.now();
  $('note').classList.toggle('open', !!f);
  $('text').placeholder = f?.redo ? '请说明仍需修改之处' : f ? '请输入意见' : `按回车键，在 ${clock(t)} 处写意见`;
  if (f) {
    const v = S.versions.length > 1 && f.v ? `，${f.v}` : '';
    $('where').replaceChildren(make('b', '', clock(f.t, 2)), `${v}，${named(segAt(f.t))}${f.box ? '，已框选位置' : ''}`);
    if (f.box) { const x = make('button', 'plain', '取消框选'); x.onclick = () => { f.box = null; renderNote(); renderMarks(); $('text').focus(); }; $('where').append(x); }
  }
  for (const b of $('tags').children) { b.classList.toggle('on', !!f?.tags.includes(b.textContent)); b.setAttribute('aria-pressed', !!f?.tags.includes(b.textContent)); }
}
function renderCheck() {
  const x = ui.focus, c = x?.kind === 'check' && S.comments.find((q) => q.id === x.id), box = $('check');
  box.hidden = !c && x?.kind !== 'change';
  if (box.hidden) return;
  if (!c) {
    const s = segAt(x.t), v = newest();
    box.replaceChildren(make('h2', '', `${v.id} 改动之处`), make('p', 'dim', `${named(s)}，与 ${v.vs} 不同。按住 B 键可对照 ${v.vs}。`));
    return;
  }
  const ok = make('button', 'fill good', '通过'), no = make('button', 'fill', '仍需修改');
  hint(ok, '通过这条意见，并前往下一处', 'A'); hint(no, '说明仍需修改之处', '回车'); ok.onclick = () => pass(c); no.onclick = () => write({ id: c.id, redo: true, resume: false });
  box.replaceChildren(make('div', 'head', make('h2', '', '验收'), make('span', 'dim num', `${named(segAt(c.t))}　${clock(c.t)}`)), make('p', '', words(c)), make('p', 'dim', c.reply ? `处理说明：${c.reply}` : 'Agent 未附处理说明。'), make('div', 'row', ok, no), make('p', 'dim small', `按住 B 键可对照提出意见时的 ${c.v}。`));
}
function renderSeg() {
  const s = ui.seg, box = $('seg');
  box.hidden = !s || ui.focus?.kind === 'check';                                         // 验收时只留一排按钮，不会按错
  if (box.hidden) return;
  const p = pick(s), [state, word] = status(s), v = player.main?.v, mine = p.locked && p.pick === v?.id;
  const ok = make('button', `fill${mine ? ' good on' : ''}`), no = make('button', `fill${p.pick === 'none' ? ' redo on' : ''}`);
  ok.innerHTML = icon('check'); ok.append(mine ? '已认可' : p.locked ? `改为认可 ${v?.id}` : '认可'); no.innerHTML = icon('redo'); no.append('重做');
  ok.disabled = !covers(v, s); hint(ok, mine ? '撤销认可' : '认可本段，后续版本不得改动', 'A'); hint(no, '本段整体重做', 'X');
  ok.onclick = () => approve(s); no.onclick = () => again(s);
  box.replaceChildren(make('div', 'head', make('h2', '', named(s)), make('span', 'dim num', `${clock(s.t0, 0)} – ${clock(s.t1, 0)}`)), make('p', state || 'dim', word), make('div', 'row', ok, no),
    ...(p.plan ? [make('p', 'plan', make('span', 'dim', '打算：'), p.plan), make('p', 'dim small', p.plan_ok === 'yes' ? '已同意' : p.plan_ok === 'no' ? '未同意' : '认可本段即为同意；写意见即为不同意。')] : []));
}
function renderList() {
  const box = $('list'), all = S.comments.toSorted((a, b) => a.t - b.t), n = new Map(all.map((c, i) => [c.id, i + 1]));
  if (!all.length) { box.replaceChildren(make('p', 'dim empty', '播放时按回车键，画面随即暂停，可直接输入意见。在画面上拖动，可框选所指之处。')); return; }
  const row = (c) => {
    const pic = make('span', 'pic'), body = make('div', 'body'), top = make('div', 'dim num', `${n.get(c.id)}　${clock(c.t)}`), say = make('div', 'say');
    if (line.thumb(pic, c.t, 44) && c.box) { const i = make('i'); Object.assign(i.style, { left: `${c.box[0] * 100}%`, top: `${c.box[1] * 100}%`, width: `${c.box[2] * 100}%`, height: `${c.box[3] * 100}%` }); pic.append(i); }
    if (c.tags?.length) say.append(make('em', isKeep(c) ? 'good' : 'note', c.tags.join('、')), ' ');
    say.append(c.text || (c.tags?.length ? '' : '已标出位置'));
    body.append(top, say, ...(c.again ?? []).map((a) => make('div', 'say', make('em', 'note', '再次提出'), ` ${a.text}`)));
    if (c.state === 'done') body.append(make('div', 'dim', c.reply || 'Agent 未附处理说明'));
    const it = make('div', `item ${c.state}`, pic, body);
    it.dataset.id = c.id;
    if (c.state === 'draft') { const del = make('button', 'ico small'); del.innerHTML = icon('close'); hint(del, '删除这条意见'); del.onclick = (e) => { e.stopPropagation(); remove(c); }; it.append(del); }
    it.onclick = () => openNote(c); it.ondblclick = () => { if (c.state === 'draft' || c.state === 'open') write({ id: c.id, resume: false }); };
    return it;
  };
  const group = (title, cs) => (cs.length ? [make('h3', '', title), ...cs.map(row)] : []), by = (st) => all.filter((c) => c.state === st), shut = make('details', '');
  if (by('ok').length) shut.append(make('summary', '', `已通过 ${by('ok').length} 条`), ...by('ok').map(row));
  shut.open = box.querySelector('details')?.open ?? false;
  const y = box.scrollTop;
  box.replaceChildren(...group('待验收', by('done')), ...group('本轮意见', by('draft')), ...group('已提交，等待处理', by('open')), ...(by('ok').length ? [shut] : []));
  box.scrollTop = y;
}
function openNote(c) {
  if (c.state === 'done') { look(todo().find((x) => x.id === c.id) ?? { kind: 'check', id: c.id, t: c.t }); return; }
  blur(); player.pause(); player.use(S.versions.find((v) => v.id === c.v)); player.seek(c.t);
  for (const x of $('list').querySelectorAll('.item')) x.classList.toggle('at', x.dataset.id === c.id);
}
function renderFoot() {
  const n = S.comments.filter((c) => c.state === 'draft').length, l = $('link'), good = S.segments.every((s) => status(s)[0] === 'good');
  if (!current()) $('finish').textContent = ui.submitted && !n ? '已提交' : good ? '提交，全片认可' : n ? `提交 ${n} 条意见…` : '提交…';
  $('finish').disabled = ui.submitted && !n;
  l.className = data.offline ? 'off' : data.waiting ? 'wait' : '';
  l.textContent = data.offline ? '与本机服务的连接已中断，正在重试' : data.waiting ? 'Agent 正在等待，提交后自动继续' : ui.submitted ? '等待新版本' : 'Agent 未在等待，提交后请返回对话';
}
/** 画面上的框：正在写的、停在那一刻的。 */
function renderMarks() {
  const box = $('marks'), t = player.now(), f = ui.form, near2 = (c) => Math.abs(c.t - t) < (player.playing ? 0 : 0.12);
  const list = f ? (f.box ? [{ box: f.box }] : []) : S.comments.filter((c) => c.box && c.state !== 'ok' && near2(c));
  const key = JSON.stringify(list.map((c) => [c.box, c.text]));
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...list.map((c) => { const i = make('i'); Object.assign(i.style, { left: `${c.box[0] * 100}%`, top: `${c.box[1] * 100}%`, width: `${c.box[2] * 100}%`, height: `${c.box[3] * 100}%` }); return i; }));
}
/** 文字框跟着字数长高。 */
function grow() { const x = $('text'); x.style.height = 'auto'; x.style.height = `${near(x.scrollHeight + 2, 38, 190)}px`; }

// ---------------------------------------------------------------- 方向与打算
function renderBoard() {
  const box = $('board'), typing = box.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA';
  if (typing) return;                                                                    // 正在这里打字，别把框换掉
  const kids = [];
  if (S.targets.length) {
    kids.push(make('h2', '', '方向'), make('p', 'dim', '请选出接近预期的一项，并说明需要保留与避免之处。'), make('div', 'cards', ...S.targets.map((t) => {
      const url = `/t?t=${t.id}`, still = /\.(png|jpe?g|webp)$/i.test(t.file), media = !t.file ? null : Object.assign(document.createElement(still ? 'img' : 'video'), still ? { src: url, alt: t.note } : { src: url, controls: true, preload: 'metadata', muted: MUTE, volume: player.volume });
      const yes = make('button', `fill${t.verdict === 'yes' ? ' good on' : ''}`, '采用'), no = make('button', `fill${t.verdict === 'no' ? ' on' : ''}`, '不采用'), say = Object.assign(make('textarea'), { rows: 1, placeholder: '需要保留与避免之处', value: t.user_note ?? '' });
      yes.onclick = () => setTarget(t.id, { verdict: t.verdict === 'yes' ? '' : 'yes' }); no.onclick = () => setTarget(t.id, { verdict: t.verdict === 'no' ? '' : 'no' }); say.onchange = () => setTarget(t.id, { user_note: say.value });
      return make('div', `card ${t.verdict}`, ...(media ? [media] : []), make('p', '', t.note || t.id), make('div', 'row', yes, no), say);
    })));
  }
  const plans = S.segments.filter((s) => pick(s).plan);
  if (plans.length) kids.push(make('h2', '', '打算'), make('p', 'dim', '不同意的请写明理由；其余可在提交时一并同意。'), make('table', '', ...plans.map((s) => {
    const p = pick(s), say = Object.assign(make('textarea'), { rows: 1, placeholder: '不同意时填写', value: p.plan_fix ?? '' });
    say.onchange = () => setPick(s.id, { plan_fix: say.value, plan_ok: say.value.trim() ? 'no' : '' });
    return make('tr', '', make('td', '', make('b', '', named(s)), make('small', 'dim num', `${clock(s.t0, 0)} – ${clock(s.t1, 0)}`)), make('td', '', p.plan), make('td', '', say));
  })));
  box.replaceChildren(...kids);
}

// ---------------------------------------------------------------- 提交：从按钮里分出整片意见和两个选择
function finish() {
  if ($('finish').disabled) return;
  const rest = S.segments.filter((s) => !pick(s).pick && !said(s).length), all = Object.assign(make('textarea', 'field'), { rows: 2, placeholder: '针对整片的意见，可不填', value: S.overall ?? '' });
  const early = !S.versions.length, plans = S.segments.filter((s) => pick(s).plan && !pick(s).plan_ok), more = early ? plans : rest;
  const yes = make('button', 'big', !more.length ? '提交' : early ? `同意其余 ${more.length} 项打算并提交` : `认可其余 ${more.length} 段并提交`), only = make('button', 'big', '仅提交意见');
  all.oninput = () => setOverall(all.value); yes.onclick = () => send(true); only.onclick = () => send(false);
  all.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); yes.click(); } };
  const wide = $('finish').offsetWidth;
  for (const x of [all, yes, only]) x.style.width = `${wide}px`;
  if (more.length) hint(yes, `尚未表态：${more.map(named).join('、')}`);
  pour($('finish'), [{ node: all }, { node: yes, tint: 'var(--blue)' }, ...(more.length ? [{ node: only }] : [])], { way: 'stack', label: '提交', closed: () => renderFoot() });
  yes.focus({ preventScroll: true });
}
async function send(approve_rest) {
  current()?.close();
  try {
    const r = await submit(player.main?.v.id ?? '', approve_rest);
    ui.submitted = true; ui.focus = null; player.loop = null; ui.undo.length = ui.redo.length = 0;
    let copied = false;
    if (!r.waiting) try { await navigator.clipboard.writeText(r.text); copied = true; } catch { /* 浏览器不让写剪贴板：回对话说一声也行 */ }
    toast(r.waiting ? `第 ${r.n} 轮意见已提交，Agent 自动继续。` : `第 ${r.n} 轮意见已提交${copied ? '，内容已复制，请在对话中粘贴' : '，请返回对话告知 Agent'}。`, '', null, 9000);
    render();
  } catch (e) { toast(`未能提交：${e.message}。内容均已保留，请重试。`); }
}

// ---------------------------------------------------------------- 工具栏里的子选项
const choice = (text, on, run, tip = '', key = '') => { const b = make('button', `opt${on ? ' on' : ''}`, text); b.setAttribute('aria-pressed', on); if (tip) hint(b, tip, key); b.onclick = () => { current()?.close(); run(); }; return { node: b }; };
function versions() {
  const vs = S.versions.slice(-9), v = player.main?.v;
  pour($('ver'), vs.map((x, i) => choice(x.id, x.id === v?.id, () => use(x), x.note || `收录于 ${x.added?.slice(5, 16).replace('T', ' ')}`, String(i + 1))), { edge: $('deck'), align: 'left', label: '版本' });
}
const rates = [0.25, 0.5, 1, 1.5, 2];
const setRate = (r) => { player.setRate(r); render(); hud(`${r}×`); };
function volume() {
  const x = Object.assign(document.createElement('input'), { type: 'range', min: 0, max: 100, value: Math.round(player.volume * 100) }), box = make('label', 'slide', x);
  x.setAttribute('aria-label', '音量');
  const show = () => x.style.setProperty('--at', `${x.value}%`);
  x.oninput = () => { setVolume(x.value / 100); show(); };
  show();
  pour($('vol'), [{ node: box }], { edge: $('deck'), label: '音量' });
  x.focus({ preventScroll: true });
}
function setVolume(x) { player.volume = Math.round(near(x, 0, 1) * 100) / 100; player.look(); remember('volume', player.volume); $('vol').innerHTML = icon(player.volume ? 'volume' : 'mute'); }
function options() {
  const row = (name, text, key, on, run, off = false) => { const b = make('button', `line${on ? ' on' : ''}`), k = make('kbd', '', key); b.innerHTML = icon(name); b.append(make('span', '', text), k); b.disabled = off; b.onclick = () => { current()?.close(); run(); }; return b; };
  const menu = make('div', 'menu', row('spark', '仅播放改动之处', 'C', !!player.only, onlyChanges, !newest()?.changed?.length), row('loop', '循环播放本段', 'R', !!player.loop && !ui.focus, loop), row('film', '播放原文件', 'Q', player.hq, quality), make('hr'), row('board', '方向与打算', '', !$('board').hidden, board, $('toBoard').hidden), row('keys', '键盘快捷键', '?', false, help));
  pour($('opts'), [{ node: menu }], { edge: $('deck'), align: 'right', label: '更多' });
}
function use(v) { if (!v || v.id === player.main?.v.id) return; player.use(v).then(() => render()); hud(v.id); }
function duo() {
  if (S.versions.length < 2) return;
  player.duo = !player.duo;
  if (!player.other) player.against(S.versions.findLast((v) => v !== player.main?.v)).then(() => render());
  player.look(); render();
}
function onlyChanges() {
  const list = newest()?.changed ?? [];
  if (!list.length) { hud('新版没有可对比的改动'); return; }
  blur(); player.loop = null; player.only = player.only ? null : list.map(([a, b]) => [Math.max(film[0], a - 0.4), Math.min(film[1], b + 0.4)]);
  if (player.only) player.use(newest()).then(() => { player.seek(player.only[0][0]); player.play(); });
  hud(player.only ? '仅播放改动之处' : '播放全片'); render();
}
function loop() { ui.focus = null; player.only = null; player.loop = player.loop ? null : [ui.seg.t0, ui.seg.t1]; hud(player.loop ? `循环播放${named(ui.seg)}` : '取消循环'); render(); }
async function quality() { const to = !player.hq; if (await player.quality(to)) hud(to ? '原文件' : '预览画质'); else toast('原文件已移动或浏览器无法播放，继续使用预览画质。'); render(); }
const board = () => { $('board').hidden = !$('board').hidden; if (!$('board').hidden) player.pause(); render(); };
function help() {
  const rows = [['空格', '播放或暂停'], ['回车', '写意见；验收时为仍需修改'], ['A', '认可本段；验收时为通过'], ['X', '重做本段'], ['N', '下一处待看，Shift + N 为上一处'], ['拖动画面', '框选所指之处'], ['按住 B', '对照另一个版本'], ['V', '两个版本并排'], ['1 – 9', '切换版本'], ['[ ]', '上一段、下一段'], ['← →', '1 秒，按住 Shift 为 5 秒'], [', .', '逐帧'], ['S', '倍速'], ['C', '仅播放改动之处'], ['R', '循环播放本段'], ['Q', '播放原文件'], ['F', '全屏'], ['↑ ↓', '音量'], ['Ctrl + 回车', '提交'], ['Ctrl + Z', '撤销，Ctrl + Shift + Z 为重做']];
  const box = $('keys'), ok = make('button', 'big main', '完成');
  ok.onclick = () => box.close();
  box.replaceChildren(make('h2', '', '键盘快捷键'), make('dl', '', ...rows.flatMap(([k, w]) => [make('dt', '', k), make('dd', '', w)])), ok);
  box.showModal();
}
function fullscreen() { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => hud('浏览器未允许全屏')); }
let idle = 0;
const awake = () => { document.body.classList.remove('quiet'); clearTimeout(idle); if (document.fullscreenElement) idle = setTimeout(() => { if (player.playing && !ui.form && !current()) document.body.classList.add('quiet'); }, 2000); };
addEventListener('fullscreenchange', () => { document.body.classList.toggle('full', !!document.fullscreenElement); $('full').innerHTML = icon(document.fullscreenElement ? 'exit' : 'full'); awake(); });
addEventListener('pointermove', awake);

// ---------------------------------------------------------------- 在画面上：单击播放或暂停，拖动框选
function pointing() {
  const box = $('frame');
  let from = null;
  const at = (e) => { const r = $('marks').getBoundingClientRect(); return [near((e.clientX - r.left) / r.width, 0, 1), near((e.clientY - r.top) / r.height, 0, 1)]; };
  box.onpointerdown = (e) => { if (e.button || !player.main) return; box.setPointerCapture(e.pointerId); from = { p: at(e), x: e.clientX, y: e.clientY, playing: player.playing, drag: false }; };
  box.onpointermove = (e) => {
    if (!from) return;
    if (!from.drag && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 7) return;
    if (!from.drag) { from.drag = true; player.pause(); }                                  // 一开始拖画面就停住，指的就是这一帧
    const [a, b] = [from.p, at(e)];
    from.box = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])].map((x) => +x.toFixed(4));
    const i = $('marks').querySelector('i.new') ?? $('marks').appendChild(make('i', 'new'));
    Object.assign(i.style, { left: `${from.box[0] * 100}%`, top: `${from.box[1] * 100}%`, width: `${from.box[2] * 100}%`, height: `${from.box[3] * 100}%` });
  };
  box.onpointerup = () => {
    const f = from; from = null;
    if (!f) return;
    if (!f.drag) { player.toggle(); return; }
    $('marks').dataset.key = '';
    if (f.box[2] * f.box[3] > 0.0004) write({ box: f.box, t: player.now(), v: player.main.v.id, resume: ui.form?.resume ?? f.playing }); else if (f.playing) player.play();
    renderMarks();
  };
}

// ---------------------------------------------------------------- 键盘
const jump = (d) => { const i = S.segments.indexOf(ui.seg), s = S.segments[near(i + (d < 0 && player.now() - ui.seg.t0 > 1.5 ? 0 : d), 0, S.segments.length - 1)]; blur(); player.seek(s.t0); };
const skip = (d) => { blur(); player.seek(near(player.now() + d, film[0], film[1] - 0.05)); };
const KEYS = {
  Space: () => player.toggle(), Enter: () => { const c = ui.focus?.kind === 'check'; write(c ? { id: ui.focus.id, redo: true, resume: false } : {}); }, NumpadEnter: () => write(), KeyA: () => approve(), KeyX: () => again(), KeyN: (e) => go(e.shiftKey ? -1 : 1),
  KeyV: duo, KeyS: (e) => setRate(rates[(rates.indexOf(player.rate) + (e.shiftKey ? 1 : -1) + rates.length) % rates.length]), KeyC: onlyChanges, KeyR: loop, KeyQ: quality, KeyF: fullscreen,
  BracketLeft: () => jump(-1), BracketRight: () => jump(1), ArrowLeft: (e) => skip(e.shiftKey ? -5 : -1), ArrowRight: (e) => skip(e.shiftKey ? 5 : 1), Comma: () => { blur(); player.step(-1); }, Period: () => { blur(); player.step(1); },
  ArrowUp: () => { setVolume(player.volume + 0.1); hud(`音量 ${Math.round(player.volume * 100)}%`); }, ArrowDown: () => { setVolume(player.volume - 0.1); hud(`音量 ${Math.round(player.volume * 100)}%`); },
  Escape: () => { if (!$('board').hidden && S.versions.length) board(); else blur(); },
};
function keyboard() {
  $('text').addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;                                      // 输入法正在选字：这个回车不是保存
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); if (e.ctrlKey) { keepNote(); finish(); } else keepNote(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); unwrite(); } else if (e.altKey && /^Digit\d$/.test(e.code)) { e.preventDefault(); const n = TAGS[(+e.code.slice(5) + 9) % 10]; if (n) tag(n); } else if (e.altKey && /^Arrow(Left|Right)$/.test(e.key) && ui.form) { e.preventDefault(); ui.form.t = near(ui.form.t + (e.key === 'ArrowLeft' ? -0.1 : 0.1), film[0], film[1]); player.seek(ui.form.t); renderNote(); }
  });
  addEventListener('keydown', (e) => {
    if (!S || e.defaultPrevented || $('keys').open || /^(TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); undo(!e.shiftKey); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { e.preventDefault(); undo(false); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); finish(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || current()) return;
    if (e.key === '?') { help(); return; }
    if (e.code === 'KeyB') { if (!e.repeat) peek(true); return; }
    if (/^Digit[1-9]$/.test(e.code)) { use(S.versions.slice(-9)[+e.code.slice(5) - 1]); return; }
    const f = KEYS[e.code];
    if (!f || (e.repeat && !/^(Arrow|Comma|Period)/.test(e.code))) return;
    e.preventDefault(); f(e);
  });
  addEventListener('keyup', (e) => { if (e.code === 'KeyB') peek(false); });
  addEventListener('blur', () => peek(false));
  document.addEventListener('click', (e) => { const b = e.target.closest?.('button'); if (b && !b.closest('.liquid')) b.blur(); });      // 按钮不留焦点：空格始终是播放
}
function peek(on) { if (!player || player.peek === on || (on && !player.other)) return; player.peek = on; player.look(); }

// ---------------------------------------------------------------- 接起来
function wire() {
  const set = (id, name, tip, key, run) => { if (name) $(id).innerHTML = icon(name); hint($(id), tip, key); $(id).onclick = run; };
  set('prev', 'prev', '上一处待看', 'Shift + N', () => go(-1)); set('next', 'next', '下一处待看', 'N', () => go(1)); set('play', 'play', '播放或暂停', '空格', () => player.toggle());
  set('duo', 'compare', '两个版本并排', 'V', duo); set('rate', '', '倍速', 'S', () => pour($('rate'), rates.map((r) => choice(`${r}×`, r === player.rate, () => setRate(r))), { edge: $('deck'), label: '倍速' }));
  set('vol', 'volume', '音量', '↑ ↓', volume); set('opts', 'more', '更多', '', options); set('full', 'full', '全屏', 'F', fullscreen); set('ver', '', '切换版本', '1 – 9', versions);
  set('todo', '', '前往下一处待看', 'N', () => go(1)); set('finish', '', '提交', 'Ctrl + 回车', finish); $('toBoard').onclick = board;
  $('save').textContent = '保存'; hint($('save'), '保存意见，继续播放', '回车'); $('save').onclick = keepNote; hint($('cancel'), '放弃这条意见', 'Esc'); $('cancel').onclick = () => unwrite();
  $('tags').append(...TAGS.map((n, i) => { const b = make('button', n === KEEP ? 'keep' : '', n); hint(b, n === KEEP ? '标记为需要保留' : `记录“${n}”，不中断播放`, `Alt + ${(i + 1) % 10}`); b.onpointerdown = (e) => e.preventDefault(); b.onclick = () => tag(n); return b; }));
  $('text').onfocus = () => { if (!ui.form) write(); }; $('text').oninput = grow;
}
function tick(t) {
  if (!S) return;
  const s = segAt(t);
  if (s !== ui.seg) { ui.seg = s; line.current(s?.id); renderSeg(); }
  line.place(t);
  const text = `${clock(t)}`;
  if ($('clock').dataset.t !== text) { $('clock').dataset.t = text; $('clock').replaceChildren(make('b', '', text), ` / ${clock(film[1])}`); if (!ui.form && !player.playing) renderNote(); }
  if ($('play').dataset.on !== String(player.playing)) { $('play').dataset.on = player.playing; $('play').innerHTML = icon(player.playing ? 'pause' : 'play'); renderNote(); remember(`at.${S.name}`, t.toFixed(2)); awake(); }
  renderMarks();
}
function dress() {
  const m = player.main, o = player.other;
  $('tagMain').textContent = m?.v.id ?? ''; $('tagOther').textContent = o?.v.id ?? '';
  if (m?.videoWidth) $('frame').style.setProperty('--ar', (m.videoWidth / m.videoHeight).toFixed(5));
  player.until = Math.min(film[1], m?.v.t1 ?? Infinity) - 0.03;
}

watch((why, before) => {
  S = data.S;
  if (why === 'link') { renderFoot(); return; }
  if (why === 'news') {
    film = S.range;
    if (!player) return;
    player.refresh(S.versions);
    const old = new Set(before?.versions.map((v) => v.id)), v = newest();
    if (before && v && !old.has(v.id)) arrive(v, !old.size);
  }
  render();
});
/** 来了新版：正在写、正在看就只说一声，由人决定什么时候看。 */
function arrive(v, first) {
  ui.submitted = false; ui.fresh = true;
  const checks = S.comments.filter((c) => c.state === 'done').length, n = v.changed?.length ?? 0;
  if (first) { $('board').hidden = true; player.use(v).then(() => { player.seek(Math.max(film[0], v.t0)); render(); }); return; }
  toast([`已收到 ${v.id}`, checks ? `${checks} 条意见待验收` : '', n ? `${n} 处画面有改动` : ''].filter(Boolean).join('，') + '。', '开始查看', () => go(1), 60000);
}

try {
  player = new Player($('frame'), { tick, end: () => render(), dress, fail: (v) => toast(`${v.id} 无法播放，代理文件可能已移走。`) });
  player.mute = MUTE; player.volume = near(+(remember('volume') ?? 0.3), 0, 1);
  line = new Timeline($('tl'), { clock, seek: (t, on) => { if (on) { blur(); if (!line.was) line.was = [player.playing]; player.pause(); player.seek(t); } else { if (line.was?.[0]) player.play(); line.was = null; } }, jump: (id) => { blur(); player.seek(segBy(id).t0); }, pin: (id) => openNote(S.comments.find((c) => c.id === id)), approve: (id) => { if (ui.focus?.kind === 'check') blur(); approve(segBy(id), true); }, strip: () => renderList() });
  wire(); keyboard(); pointing();
  await start();
  fetch('/peaks').then((r) => r.json()).then((peaks) => line.set({ peaks }));
  const v = newest(), list = todo();
  if (v) {
    await player.use(v);
    const last = +(remember(`at.${S.name}`) ?? NaN), from = list[0] && list[0].kind !== 'seg' ? list[0].loop[0] : Number.isFinite(last) && last < player.until - 2 ? last : Math.max(film[0], v.t0);
    player.seek(near(from, film[0], film[1]));
    if (S.versions.length > 1) player.against(S.versions.at(-2));
  }
  render();
  requestIdleCallback(() => {
    warm($('rate'), rates.map((r) => choice(`${r}×`, r === 1, () => {})), { edge: $('deck') });
    warm($('finish'), [{ node: Object.assign(make('textarea', 'field'), { placeholder: '整片' }) }, { node: make('button', 'big', '提交'), tint: 'var(--blue)' }, { node: make('button', 'big', '仅提交') }], { way: 'stack' });
  }, { timeout: 1500 });
} catch (e) { $('empty').hidden = false; $('empty').textContent = `无法载入：${e.message}`; console.error(e); }
addEventListener('pagehide', () => flush());
if (new URLSearchParams(location.search).has('test')) Object.assign(window, { ui, player, line, data, todo, status });      // 自动测试要看里面
