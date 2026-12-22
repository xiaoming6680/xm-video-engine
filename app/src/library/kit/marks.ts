// 伴随字的小件（Canvas 2D）：方框、取景括号、引线、条形图、读数、短心电、条码、小字。放在主词旁边当陪衬，不带任何具体内容。
// 每件有自己的进场动作，全是传进来的 t 的纯函数；o.at 是它出来的时刻，之前什么都不画。
//
//   frame      方框：直接出线框；scan: true 是重点框的完整进场（实心白块闪一下 → 斜纹盖住 → 只剩线框）
//   brackets   取景括号：从外往里收到位；pulse 传 0–1（比如 f.a.kick），跟着拍子轻轻张一下
//   crossBox   打叉小框：框先到，两条斜线划出来
//   leader     引线：从一头划到另一头，或从中间往两头长；dash 是虚线
//   meter      条形图：槽从腰部张开，高度几帧跳一次；level 传声音的包络，每根各跟一路
//   readout    读数：名字加数字，数字几帧换一次
//   pulseLine  一小段心电：亮的一截跑过去，后面留一道暗线
//   barcode    条码，默认竖排（一条条往下摞），出来时从头往下长
//   label      小字：进二退一地打出来
//   hatch      斜纹（给方框当底、给镜片框当底色）
//
// 怎么放（docs/文字动法.md「小件」一节）：比主词晚 0.1–0.3 秒，一件一件到，不要一起到；大小、粗细、远近错开；
//   宁可少两件，别把字围起来。线宽 1.5–2.5 px、不透明度 0.8–0.95，比字细一档就不抢戏。
//
//   frame(c, 300, 200, 180, 180, t, { at: 1.3, scan: true });
//   brackets(c, 900, 420, 90, 90, t, { at: 1.4, pulse: f.a.kick });
import { F, font } from '../../engine/type';
import { clamp, hash, lerp, shutterT } from '../../engine/util';
import { TextBlock, type TextAlign } from '../../engine/textanim';
import { type as typeIn } from '../../engine/textmoves';

type Ctx = CanvasRenderingContext2D;
export interface MarkOpts {
  /** 哪一刻出来（秒，和 t 同一个钟），默认一直在。 */
  at?: number;
  color?: string;
  alpha?: number;
  /** 线宽 px。 */
  lw?: number;
}

/** 闪、换高度、换数字这些「跳」的东西每秒几步。 */
const RATE = 20;
/** 出来多久了（秒）、第几步；没到时候返回 null。 */
function since(t: number, at = -Infinity): { u: number; k: number } | null {
  const c = shutterT(t, 0);
  return c < at - 1e-6 ? null : at === -Infinity ? { u: 1e3, k: 1e4 + Math.floor(c * RATE + 1e-6) } : { u: t - at, k: Math.floor((c - at) * RATE + 1e-6) };
}
const out = (u: number, p = 3) => 1 - (1 - clamp(u)) ** p;

/** 画一段：设好颜色、透明度、线宽，画完还原。 */
function ink(c: Ctx, o: MarkOpts, lw: number, draw: () => void) {
  c.save();
  c.globalAlpha *= o.alpha ?? 0.92;
  c.strokeStyle = c.fillStyle = o.color ?? '#ffffff';
  c.lineWidth = o.lw ?? lw;
  c.lineCap = 'butt';
  c.lineJoin = 'miter';
  draw();
  c.restore();
}
const line = (c: Ctx, x0: number, y0: number, x1: number, y1: number) => { c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke(); };

/** 45° 斜纹，裁在框里。pitch 一个周期多宽，duty 有墨的占几成，move 沿水平方向挪多少 px。 */
export function hatch(c: Ctx, x: number, y: number, w: number, h: number, o: MarkOpts & { pitch?: number; duty?: number; move?: number } = {}) {
  const p = o.pitch ?? 13, d = p * (o.duty ?? 0.32), m = (((o.move ?? 0) % p) + p) % p;
  ink(c, { alpha: 0.3, ...o }, 1, () => {
    c.beginPath(); c.rect(x, y, w, h); c.clip();
    c.beginPath();
    for (let u = m - p - h; u < w + p; u += p) { c.moveTo(x + u + h, y); c.lineTo(x + u + h + d, y); c.lineTo(x + u + d, y + h); c.lineTo(x + u, y + h); c.closePath(); }
    c.fill();
  });
}

/** 方框，(x, y) 是左上角。scan：重点框的完整进场；tint：框里一直留一层多浓的斜纹（0–1）；dash：虚线框。 */
export function frame(c: Ctx, x: number, y: number, w: number, h: number, t: number, o: MarkOpts & { scan?: boolean; tint?: number; dash?: number } = {}) {
  const s = since(t, o.at);
  if (!s) return;
  const a = o.alpha ?? 0.92;
  if (o.scan && s.k === 0) return ink(c, o, 1, () => c.fillRect(x, y, w, h));
  if (o.scan && s.k === 1) return hatch(c, x, y, w, h, { ...o, alpha: a, pitch: 15, duty: 0.62, move: s.u * 170 });
  if (o.scan && s.k === 2) hatch(c, x, y, w, h, { ...o, alpha: a * 0.5, pitch: 13, duty: 0.4, move: s.u * 170 });
  if (o.tint) hatch(c, x, y, w, h, { ...o, alpha: a * o.tint, move: Math.min(s.u, 1e2) * 26 });
  ink(c, o, 1.6, () => { if (o.dash) c.setLineDash([o.dash, o.dash]); c.strokeRect(x, y, w, h); });
}

/** 取景括号，中心 (cx, cy)，内框 w × h。 */
export function brackets(c: Ctx, cx: number, cy: number, w: number, h: number, t: number, o: MarkOpts & { pulse?: number } = {}) {
  const s = since(t, o.at);
  if (!s) return;
  const z = 1 + 0.55 * (1 - out(s.u / 0.25)) + 0.05 * clamp(o.pulse ?? 0), hw = (w * z) / 2, hh = (h * z) / 2, m = Math.min(w, h) * 0.26 * z;
  ink(c, { ...o, alpha: (o.alpha ?? 0.92) * (s.k === 1 ? 0.3 : 1) }, 2.2, () => {
    for (const i of [-1, 1]) for (const j of [-1, 1]) {
      c.beginPath(); c.moveTo(cx + i * (hw - m), cy + j * hh); c.lineTo(cx + i * hw, cy + j * hh); c.lineTo(cx + i * hw, cy + j * (hh - m)); c.stroke();
    }
  });
}

/** 打叉小框，中心 (cx, cy)，边长 s。 */
export function crossBox(c: Ctx, cx: number, cy: number, size: number, t: number, o: MarkOpts = {}) {
  const s = since(t, o.at);
  if (!s) return;
  const r = size / 2, q = size * out(s.u / 0.2);
  ink(c, o, 1.5, () => { c.strokeRect(cx - r, cy - r, size, size); line(c, cx - r, cy - r, cx - r + q, cy - r + q); line(c, cx + r, cy - r, cx + r - q, cy - r + q); });
}

/** 引线：先慢、猛地窜出去、再稳住。from 'middle' 从中间往两头长。 */
export function leader(c: Ctx, x0: number, y0: number, x1: number, y1: number, t: number, o: MarkOpts & { dash?: number; from?: 'start' | 'middle'; dur?: number } = {}) {
  const s = since(t, o.at);
  if (!s) return;
  const u = clamp(s.u / (o.dur ?? 0.3)), q = u < 0.3 ? 0.45 * u * u : 0.0405 + 0.9595 * out((u - 0.3) / 0.7, 2.6);
  const mid = o.from === 'middle' ? 0.5 : 0, a = mid - mid * q, b = mid + (1 - mid) * q;
  if (b - a < 1e-3) return;
  ink(c, { alpha: 0.85, ...o }, 1.5, () => { if (o.dash) c.setLineDash([o.dash, o.dash]); line(c, lerp(x0, x1, a), lerp(y0, y1, a), lerp(x0, x1, b), lerp(y0, y1, b)); });
}

/** 条形图：n 根，高矮次序是中、高、矮、中……，每秒跳 rate 次新高度，再加上 level(i)（0–1，第 i 根跟哪一路声音）。 */
export function meter(c: Ctx, x: number, y: number, w: number, h: number, t: number, o: MarkOpts & { n?: number; rate?: number; level?: (i: number) => number; seed?: number } = {}) {
  const s = since(t, o.at);
  if (!s) return;
  const n = o.n ?? 4, b = w / (n + (n - 1) * 0.42), BASE = [0.46, 0.68, 0.22, 0.54], rate = o.rate ?? 5, clock = shutterT(t, 0) * rate;
  const open = out(s.u / 0.34), y0 = y + (h * (1 - open)) / 2, H = h * open, full = 0.36 * (1 - clamp(s.u / 0.3));
  ink(c, o, 1, () => {
    const a = c.globalAlpha;
    for (let i = 0; i < n; i++) {
      // 每根换高度的时刻错开一点，换的时候三四帧滑过去
      const k = Math.floor(clock + i * 0.27), v = (q: number) => BASE[i % 4]! + 0.2 * (hash(q, i, o.seed ?? 0) - 0.5), f = out((clock + i * 0.27 - k) * 2.8);
      const z = clamp(lerp(v(k - 1), v(k), f) + full + 0.3 * clamp(o.level?.(i) ?? 0)), X = x + i * b * 1.42;
      c.globalAlpha = a * 0.24; c.fillRect(X, y0, b, H);
      c.globalAlpha = a; c.fillRect(X, y0 + H * (1 - z), b, H * z);
    }
  });
}

const blocks = new Map<string, TextBlock>();
/** 小字，(x, y) 是基线上的锚点。给了 at 就进二退一地打出来。 */
export function label(c: Ctx, text: string, x: number, y: number, t: number, o: MarkOpts & { size?: number; face?: string; align?: TextAlign; tracking?: number } = {}) {
  const size = o.size ?? 15, face = o.face ?? F.tight(560), key = [text, size, face, o.align, o.tracking].join('\u0000');
  let b = blocks.get(key);
  if (!b) { if (blocks.size > 400) blocks.clear(); blocks.set(key, (b = new TextBlock(text, { family: face, size, align: o.align ?? 'left', tracking: o.tracking ?? size * 0.03 }))); }
  b.draw(c, x, y, t, o.at === undefined ? [] : typeIn({ at: o.at, dur: Math.min(0.3, 0.03 * text.length) }), { fill: o.color ?? '#ffffff', opacity: o.alpha ?? 0.92 });
  return b.layout.width;
}

/** 读数：名字（细）加数字（粗），数字晚一步出来，每秒换 rate 次。value 给第几次换的内容。 */
export function readout(c: Ctx, name: string, value: (k: number) => string, x: number, y: number, t: number, o: MarkOpts & { size?: number; rate?: number } = {}) {
  const s = since(t, o.at), size = o.size ?? 15;
  if (!s) return;
  ink(c, o, 1, () => {
    c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.letterSpacing = `${size * 0.03}px`;
    c.font = font(F.tight(430), size);
    const w = c.measureText(name).width;
    c.fillText(name, x, y);
    if (s.k < 1) return;
    c.font = font(F.tight(720), size);
    c.fillText(value(Math.floor(shutterT(t, 0) * (o.rate ?? 2.5))), x + w + size * 0.45, y);
  });
}

/** 一拍心电的形状：横向 0–1、纵向 −1–1（往上是负）。 */
const BEAT = [[0, 0], [0.34, 0], [0.4, -0.5], [0.47, 0.7], [0.53, -0.95], [0.58, 0.3], [0.62, 0], [1, 0]] as const;
/** 一小段心电，中线在 y。亮的一截每秒跑 speed 遍，跑过的地方留一道暗线。 */
export function pulseLine(c: Ctx, x: number, y: number, w: number, h: number, t: number, o: MarkOpts & { beats?: number; speed?: number } = {}) {
  const s = since(t, o.at);
  if (!s) return;
  const n = o.beats ?? 2, pts = Array.from({ length: n }, (_, b) => BEAT.map(([u, v]) => [x + ((b + u) / n) * w, y + (v * h) / 2] as const)).flat();
  const head = ((o.at === undefined ? t : s.u) * (o.speed ?? 0.8)) % 1.25, path = () => { c.beginPath(); pts.forEach(([u, v], i) => (i ? c.lineTo(u, v) : c.moveTo(u, v))); c.stroke(); };
  ink(c, o, 1.6, () => {
    c.lineJoin = 'round';
    const a = c.globalAlpha;
    if (o.at !== undefined && s.u * (o.speed ?? 0.8) < 1) { c.beginPath(); c.rect(x, y - h, w * head, 2 * h); c.clip(); }
    c.globalAlpha = a * 0.28; path();
    c.beginPath(); c.rect(x + w * (head - 0.3), y - h, w * 0.3, 2 * h); c.clip();
    c.globalAlpha = a; path();
  });
}

/** 条码：默认竖排，粗细条一条条往下摞；horizontal 改成横排。出来时从头长到尾。 */
export function barcode(c: Ctx, x: number, y: number, w: number, h: number, t: number, o: MarkOpts & { seed?: number; horizontal?: boolean } = {}) {
  const s = since(t, o.at);
  if (!s) return;
  const len = o.horizontal ? w : h, end = len * out(s.u / 0.4, 2), seed = o.seed ?? 0;
  ink(c, o, 1, () => {
    for (let p = 0, i = 0; p < end; i++) {
      const b = Math.min(1.5 + 4 * hash(i, seed, 77) ** 2, end - p);
      if (o.horizontal) c.fillRect(x + p, y, b, h); else c.fillRect(x, y + p, w, b);
      p += b + 1.6 + 3 * hash(i, seed, 78);
    }
  });
}
