// 水滴：点一个按钮，子选项从它里面分出来；挨得近时连成一片，拉开时先拉出颈、再断开。收回去就是倒过来。
// 画法：每块是一个圆角矩形，位置大小各由弹簧带着走；把它们按「平滑并集」算成一条共同的轮廓，玻璃只露出轮廓里面的部分。
import { Spring, calm } from './spring.js';

const IN = [0.25, 0.76], OUT = [0.17, 1];        // 分出来、收回去的弹簧：出来约 0.2 秒到位，收回更快
const NECK = [9, 25];                            // 颈的粗细（px）：贴着和停稳时 9（比间距小，各是各的），分到一半时再粗 25
const GAP = 10, STEP = 3, EDGE = 26;             // 两滴之间的距离；轮廓的取样间隔；算的范围往外留多少

// ---------------------------------------------------------------- 轮廓
/** 点到圆角矩形的距离（里面是负的）。b：中心 x、y，宽 w、高 h，圆角 r。 */
function away(x, y, b) {
  const r = Math.min(b.r, b.w / 2, b.h / 2), qx = Math.abs(x - b.x) - b.w / 2 + r, qy = Math.abs(y - b.y) - b.h / 2 + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}
/** 几块并在一起的距离：两块差不多近的地方往外鼓，就是颈。只看最近的两块，好几滴叠在一处也不会越胀越大。 */
function together(x, y, bs, k) {
  let a = 1e9, b = 1e9;
  for (const s of bs) { const d = away(x, y, s); if (d < a) { b = a; a = d; } else if (d < b) b = d; }
  const h = Math.max(k - (b - a), 0) / k;
  return a - (h * h * k) / 4;
}
// 一格四个角哪几个在里面 → 轮廓从哪条边进、哪条边出（里面在右手边）。边：0 上 1 右 2 下 3 左
const RUNS = [[], [0, 3], [1, 0], [1, 3], [2, 1], [0, 3, 2, 1], [2, 0], [2, 3], [3, 2], [0, 2], [1, 0, 3, 2], [1, 2], [3, 1], [0, 1], [3, 0], []];
/** 几块圆角矩形的共同轮廓，SVG 路径（坐标以 x0、y0 为原点）。 */
export function outline(bs, k, x0, y0, w, h) {
  const nx = Math.ceil(w / STEP), ny = Math.ceil(h / STEP), row = nx + 1, d = new Float32Array(row * (ny + 1)), next = new Map(), at = new Map();
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) d[j * row + i] = together(x0 + i * STEP, y0 + j * STEP, bs, k);
  const cut = (e, i, j) => {                      // 某格某条边上的交点：横边编号是偶数，竖边是奇数，相邻两格共用
    const [ai, aj, across] = e === 0 ? [i, j, 1] : e === 2 ? [i, j + 1, 1] : e === 3 ? [i, j, 0] : [i + 1, j, 0], n = aj * row + ai, key = n * 2 + (across ? 0 : 1);
    if (!at.has(key)) { const a = d[n], b = d[across ? n + 1 : n + row], u = a / (a - b); at.set(key, [(ai + (across ? u : 0)) * STEP, (aj + (across ? 0 : u)) * STEP]); }
    return key;
  };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const n = j * row + i, run = RUNS[(d[n] < 0 ? 1 : 0) | (d[n + 1] < 0 ? 2 : 0) | (d[n + row + 1] < 0 ? 4 : 0) | (d[n + row] < 0 ? 8 : 0)];
    for (let q = 0; q < run.length; q += 2) next.set(cut(run[q], i, j), cut(run[q + 1], i, j));
  }
  let path = '';
  for (const [first] of next) {
    if (!next.has(first)) continue;
    const loop = [];
    for (let key = first; next.has(key);) { loop.push(at.get(key)); const to = next.get(key); next.delete(key); key = to; }
    if (loop.length < 3) continue;
    const mid = (i) => { const a = loop[i % loop.length], b = loop[(i + 1) % loop.length]; return `${((a[0] + b[0]) / 2).toFixed(1)} ${((a[1] + b[1]) / 2).toFixed(1)}`; };
    path += `M${mid(0)}`;                         // 走中点、拿顶点当控制点：折线就成了圆滑的曲线
    for (let i = 1; i <= loop.length; i++) { const p = loop[i % loop.length]; path += `Q${p[0].toFixed(1)} ${p[1].toFixed(1)} ${mid(i)}`; }
    path += 'Z';
  }
  return path;
}

// ---------------------------------------------------------------- 一滴
class Drop {
  /** seed：在按钮里面时多大。 */
  constructor(from, to, wait, node, seed) {
    Object.assign(this, { to, wait, node, r: to.r });
    this.s = { x: new Spring(from.x, ...IN), y: new Spring(from.y, ...IN), w: new Spring(seed.w, IN[0] * 1.05, 0.82), h: new Spring(seed.h, IN[0] * 0.9, 0.86) };
  }
  aim(b, spring) { for (const k of 'xywh') { this.s[k].to = b[k]; [this.s[k].response, this.s[k].damping] = spring; } }
  step(dt) { for (const k of 'xywh') this[k] = this.s[k].step(dt); }
  get still() { return 'xywh'.split('').every((k) => this.s[k].still); }
}
const svg = (html) => { const x = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); x.innerHTML = html; return x; };
const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, r: Math.min(r.height / 2, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0) }; };

let opened = null, made = 0;
/** 正开着的那一组；没有是 null。 */
export const current = () => opened;

/**
 * 从 anchor 里分出一组子选项。
 *   items   [{ node, tint? }]：node 是现成的元素（按钮、滑块、文字框），大小由它自己的样式定；tint 给这一滴上色（主按钮）
 *   way     'row' 横着排在上方 | 'column' 竖着排在上方 | 'stack' 从 anchor 原地往上长，最后一项落在 anchor 的位置上
 *   edge    横排、竖排离谁的上边（默认 anchor）：从工具栏里出来的，要越过工具栏的上沿
 *   align   'center' | 'left' | 'right'：对着 anchor 的哪里
 * 返回 { close(), root }。同一时间只开一组；点外面、按 Esc 收回。
 */
export function pour(anchor, items, { way = 'row', edge = anchor, align = 'center', label = '', closed = () => {}, ghost = false } = {}) {
  if (opened && !ghost) { const same = opened.anchor === anchor; opened.close(); if (same) return null; }
  const root = Object.assign(document.createElement('div'), { className: 'liquid' }), glass = document.createElement('div'), from = rectOf(anchor);
  root.setAttribute('role', 'group'); root.setAttribute('aria-label', label);
  const n = ++made, back = svg('<path class="shade"/>'), rim = svg(`<defs><linearGradient id="rim${n}" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".62"/><stop offset=".45" stop-color="#fff" stop-opacity=".12"/><stop offset="1" stop-color="#fff" stop-opacity=".34"/></linearGradient><clipPath id="body${n}"><path/></clipPath></defs><g clip-path="url(#body${n})"><g class="tints"></g><path class="glow"/><path class="line" stroke="url(#rim${n})"/></g>`);
  glass.className = 'glass';
  const base = anchor.cloneNode(true);
  base.removeAttribute('id'); base.className += ' base'; base.setAttribute('aria-hidden', 'true'); base.tabIndex = -1; base.inert = true;
  root.append(back, glass, rim, base, ...items.map((i) => i.node));
  if (ghost) { root.inert = true; root.style.cssText = 'opacity:.01;pointer-events:none'; }
  document.body.append(root);

  // 各自停在哪：先摆好量出大小
  const size = items.map(({ node }) => { node.classList.add('drop'); const w = node.offsetWidth, h = node.offsetHeight; return { w, h, r: Math.min(h / 2, parseFloat(getComputedStyle(node).borderTopLeftRadius) || h / 2) }; });
  const top = (edge === anchor ? from.y - from.h / 2 : edge.getBoundingClientRect().top) - GAP, total = size.reduce((a, s) => a + s.w, 0) + GAP * (size.length - 1), wide = Math.max(...size.map((s) => s.w));
  const span = way === 'row' ? total : wide, start = align === 'left' ? from.x - from.w / 2 : align === 'right' ? from.x + from.w / 2 - span : from.x - span / 2, left = Math.min(innerWidth - span - 12, Math.max(12, start));
  let x = left, y = way === 'stack' ? from.y + from.h / 2 : top;
  const goals = way === 'row' ? size.map((s) => { const g = { x: x + s.w / 2, y: top - s.h / 2, ...s }; x += s.w + GAP; return g; })
    : size.toReversed().map((s) => { const g = { x: align === 'right' ? left + span - s.w / 2 : align === 'left' ? left + s.w / 2 : left + span / 2, y: y - s.h / 2, ...s }; y -= s.h + GAP; return g; }).reverse();
  // 小按钮里藏的是小滴；'stack' 是整个按钮裂开，一开始和按钮一样大
  const seed = way === 'stack' ? { w: from.w, h: from.h } : { w: Math.min(from.w, from.h) * 0.8, h: from.h * 0.62 };
  const drops = goals.map((g, i) => new Drop(from, g, way === 'row' ? Math.abs(g.x - from.x) * 0.00006 : 0, items[i].node, seed));
  const tints = rim.querySelector('.tints'), body = rim.querySelector('clipPath path'), [glow, edgeLine] = [rim.querySelector('.glow'), rim.querySelector('.line')], shade = back.querySelector('path');
  const colors = items.map((i) => { if (!i.tint) return null; const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); r.setAttribute('fill', i.tint); tints.append(r); return r; });
  let leaving = false, last = performance.now(), age = 0, frame = 0;

  // 每一滴离开按钮多远了：0 还在里面，1 到位。留在原地的那一滴跟着别的算
  const gone = (d) => { const all = Math.hypot(d.to.x - from.x, d.to.y - from.y); return all < 4 ? null : Math.min(1.2, Math.hypot(d.x - from.x, d.y - from.y) / all); };
  const draw = () => {
    const far = drops.map(gone), parted = Math.max(...far.filter((f) => f !== null), 0);
    const live = drops.map((d) => ({ x: d.x, y: d.y, w: Math.max(4, d.w), h: Math.max(4, d.h), r: d.r }));
    const all = way === 'stack' ? live : [from, ...live];
    const x0 = Math.floor(Math.min(...all.map((b) => b.x - b.w / 2)) - EDGE), y0 = Math.floor(Math.min(...all.map((b) => b.y - b.h / 2)) - EDGE);
    const w = Math.ceil(Math.max(...all.map((b) => b.x + b.w / 2)) + EDGE - x0), h = Math.ceil(Math.max(...all.map((b) => b.y + b.h / 2)) + EDGE - y0);
    const path = outline(all, NECK[0] + NECK[1] * Math.max(0, 4 * parted * (1 - parted)), x0, y0, w, h);
    for (const el of [glass, back, rim]) el.style.cssText = `left:${x0}px;top:${y0}px;width:${w}px;height:${h}px`;
    glass.style.clipPath = `path("${path}")`;
    for (const p of [shade, body, glow, edgeLine]) p.setAttribute('d', path);
    if (way === 'stack') { const d = drops[items.findIndex((i) => i.tint)] ?? drops.at(-1); base.style.opacity = Math.max(0, 1 - parted * 2.6); base.style.transform = `translateY(${(d.y - from.y).toFixed(1)}px)`; }      // 原来的字跟着主按钮走，边走边淡掉
    drops.forEach((d, i) => {
      const s = Math.min(1.04, d.h / d.to.h), show = Math.min(1, Math.max(0, ((far[i] ?? parted) - 0.38) / 0.4));
      d.node.style.transform = `translate(${d.x - d.to.w / 2}px, ${d.y - d.to.h / 2}px) scale(${s})`;
      d.node.style.opacity = show; d.node.style.filter = show < 1 ? `blur(${((1 - show) * 5).toFixed(1)}px)` : 'none';
      const c = colors[i];
      if (c) for (const [k, v] of Object.entries({ x: d.x - d.w / 2 - x0, y: d.y - d.h / 2 - y0, width: d.w, height: d.h, rx: Math.min(d.r, d.h / 2) })) c.setAttribute(k, v.toFixed(1));
    });
  };
  const run = (now) => {
    const dt = Math.min(0.12, (now - last) / 1000);           // 掉帧也按真实时间走，慢的电脑上不会拖长
    last = now; age += dt;
    for (const d of drops) { if (!leaving && !d.gone && age >= d.wait) { d.gone = true; d.aim(d.to, IN); d.s.w.damping = 0.82; d.s.h.damping = 0.86; } d.step(dt); }
    const done = drops.every((d) => (d.gone || leaving) && d.still);
    if (done && !leaving) { for (const d of drops) { for (const k of 'xywh') d.s[k].settle(); d.step(0); } }
    if (leaving && (done || age > 0.2)) { finish(); return; }
    draw();
    frame = done ? 0 : requestAnimationFrame(run);
  };
  const finish = () => { cancelAnimationFrame(frame); root.remove(); if (!ghost) anchor.style.visibility = ''; };
  const close = () => {
    if (leaving) return;
    leaving = true; age = 0;
    root.classList.add('leaving');
    if (ghost) { finish(); return; }
    opened = null; anchor.removeAttribute('aria-expanded');
    removeEventListener('pointerdown', outside, true); removeEventListener('keydown', keys, true); removeEventListener('resize', close);
    if (root.contains(document.activeElement)) document.activeElement.blur();
    closed();
    if (calm()) { finish(); return; }
    for (const d of drops) d.aim({ x: from.x, y: from.y, ...(way === 'stack' ? seed : { w: seed.w * 0.8, h: seed.h * 0.8 }) }, OUT);
    if (!frame) { last = performance.now(); frame = requestAnimationFrame(run); }
  };
  const outside = (e) => { if (!root.contains(e.target) || e.target === root) { if (anchor.contains(e.target)) { e.preventDefault(); e.stopPropagation(); } close(); } };
  const keys = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  if (!ghost) {
    addEventListener('pointerdown', outside, true); addEventListener('keydown', keys, true); addEventListener('resize', close);
    anchor.style.visibility = 'hidden'; anchor.setAttribute('aria-expanded', 'true');
  }
  Object.assign(base.style, { left: `${from.x - from.w / 2}px`, top: `${from.y - from.h / 2}px`, width: `${from.w}px`, height: `${from.h}px` });
  if (calm()) { for (const d of drops) { d.gone = true; d.aim(d.to, IN); for (const k of 'xywh') d.s[k].settle(); d.step(0); } draw(); } else { for (const d of drops) d.step(0); draw(); frame = requestAnimationFrame(run); }
  const me = { close, root, anchor };
  if (!ghost) opened = me;
  return me;
}
/** 预热：玻璃、渐变描边、带模糊的字，浏览器第一次画时显卡要现编，会卡一两百毫秒。页面闲下来先把一组水滴几乎透明地跑一遍，真点的时候就顺了。 */
export function warm(anchor, items, o) { if (calm()) return; const g = pour(anchor, items, { ...o, ghost: true }); setTimeout(g.close, 500); }
