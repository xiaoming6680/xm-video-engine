// 文字动画器的选择器：给每个单位（字 / 词 / 行）一个选中量，1 = 完全是动画器写的样子，0 = 原样。用法和例子在 textanim.ts 开头。
//
//   range     范围（AE 的 Range Selector）           wiggly   抖动（AE 的 Wiggly Selector）
//   cascade   逐个错峰：每个走同样久，先后出发        settle   一起出发、各自落定：先后可以是随机的，和位移的先后分开
//   count     进二退一：露出的个数是 1 0 2 1 3 2 …    flicker  明灭：各闪各的，越来越稳
//   函数      (g, L, t) => 选中量，自己算（AE 的 Expression Selector）
import { clamp, hash, lerp, mulberry32 } from './util';
import { E } from './anim';
import type { TextUnit, TGlyph, TLayout } from './textlayout';

export type RangeShape = 'square' | 'rampUp' | 'rampDown' | 'triangle' | 'round' | 'smooth';
export type SelMode = 'add' | 'sub' | 'intersect' | 'min' | 'max' | 'diff';
export type Order = 'start' | 'end' | 'center' | 'edges' | 'random';

interface SelBase {
  /** Unit the selector counts in (default 'char'). */
  by?: TextUnit;
  /** How it combines with the selectors before it in the same animator (the first one's mode is ignored). */
  mode?: SelMode;
  /** Multiplies the value (AE Amount, -1..1). */
  amount?: number;
}
export interface RangeOpts extends SelBase {
  start?: number;
  end?: number;
  offset?: number;
  units?: 'percent' | 'index';
  shape?: RangeShape;
  easeHigh?: number;
  easeLow?: number;
  smooth?: number;
  random?: boolean;
  seed?: number;
}
export interface WigglyOpts extends SelBase {
  min?: number;
  max?: number;
  speed?: number;
  correlation?: number;
  phase?: number;
  seed?: number;
}
export interface CascadeOpts extends SelBase {
  t0: number;
  each?: number;
  dur?: number;
  ease?: (u: number) => number;
  from?: Order;
  seed?: number;
  out?: boolean;
}
export interface SettleOpts extends SelBase {
  t0: number;
  /** 全部落定要几秒（最后一个正好在这时落定）。 */
  dur?: number;
  /** 最早落定的在百分之几处（0–1，默认 0.3）。 */
  first?: number;
  /** 谁先落定，默认随机。 */
  from?: Order;
  ease?: (u: number) => number;
  seed?: number;
  out?: boolean;
}
export interface CountOpts extends SelBase {
  t0: number;
  /** 每秒几步，默认 20（两步出一个字）。 */
  rate?: number;
  /** 想让它在几秒内打完就给这个：字多时一步出好几个，步子还是那么快。 */
  dur?: number;
  /** false：只进不退（普通打字机）。 */
  back?: boolean;
  from?: Order;
  seed?: number;
  /** 倒着删（默认从最后一个字删起）。 */
  out?: boolean;
}
export interface FlickerOpts extends SelBase {
  t0: number;
  dur?: number;
  /** 每秒换几次明暗，默认 20。 */
  rate?: number;
  /** 一直闪：稳定度停在这个值（0 乱闪，1 不闪），不再变稳。 */
  level?: number;
  seed?: number;
  out?: boolean;
}
export type SelectorFn = (g: TGlyph, L: TLayout, t: number) => number;
export type Selector = (RangeOpts & { kind: 'range' }) | (WigglyOpts & { kind: 'wiggly' }) | (CascadeOpts & { kind: 'cascade' })
  | (SettleOpts & { kind: 'settle' }) | (CountOpts & { kind: 'count' }) | (FlickerOpts & { kind: 'flicker' }) | SelectorFn;

/** Range Selector（参数见 textanim.ts 开头）。 */
export const range = (o: RangeOpts = {}): Selector => ({ kind: 'range', ...o });
/** Wiggly Selector: per-unit noise in [min, max] (default 0..1), mode 'intersect' by default. */
export const wiggly = (o: WigglyOpts = {}): Selector => ({ kind: 'wiggly', mode: 'intersect', ...o });
/** Staggered per-unit progress: 1 → 0 over dur, unit k starting k · each after t0 (out: 0 → 1). */
export const cascade = (o: CascadeOpts): Selector => ({ kind: 'cascade', ...o });
/** 一起出发，各自在不同的时刻落定（1 → 0；out：0 → 1）。 */
export const settle = (o: SettleOpts): Selector => ({ kind: 'settle', ...o });
/** 进二退一：没露出来的是 1，露出来的是 0。配 opacity: 0。 */
export const count = (o: CountOpts): Selector => ({ kind: 'count', ...o });
/** 明灭：暗的时候接近 1，亮的时候接近 0，越来越稳。配 opacity: 0。 */
export const flicker = (o: FlickerOpts): Selector => ({ kind: 'flicker', ...o });

// ---------------------------------------------------------------- 时间表（选择器和 textmoves.ts 的成品动法共用）

/** 进二退一：第 k 步（从 0 数）露出几个：1 0 2 1 3 2 4 3 … 每个字都是亮一下、灭一下、再站住。 */
export const countAt = (k: number) => (k < 0 ? 0 : k % 2 ? (k - 1) / 2 : k / 2 + 1);

/** 排在 u（0 最早 – 1 最晚）的单位在整段时长的百分之几处落定。 */
export const landAt = (u: number, first = 0.3) => first + (1 - first) * u;

/** 明灭：第 k 步、稳定度 p（0 刚开始，1 站稳）时 id 号单位有多亮，0–1。灭的时候留一点残影。 */
export function flickerAt(k: number, id: number, seed: number, p: number): number {
  if (p >= 1) return 1;
  if (hash(k, id, seed, 1) > 0.18 + 0.82 * p) return 0.06;
  return 0.22 + 0.78 * hash(k, id, seed, 2) ** (1.4 - p);
}

/** 没给时长时按字数估：两三个字 0.3 秒，长句封顶 0.9 秒。 */
export const autoDur = (n: number, per = 0.06, min = 0.3, max = 0.9) => clamp(n * per, min, max);

const permCache = new Map<string, Int32Array>();
/** Seeded shuffle of 0..n-1: rank of each unit. */
export function perm(n: number, seed: number): Int32Array {
  const k = `${n}:${seed}`;
  let p = permCache.get(k);
  if (!p) {
    p = new Int32Array(n);
    for (let i = 0; i < n; i++) p[i] = i;
    const rnd = mulberry32((seed * 2654435761) ^ 0x9e3779b9);
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const tmp = p[i]!; p[i] = p[j]!; p[j] = tmp; }
    if (permCache.size > 256) permCache.delete(permCache.keys().next().value!);
    permCache.set(k, p);
  }
  return p;
}

/** 第 i 个单位排第几（0 … n−1，不重复）。 */
export function rankOf(i: number, n: number, from: Order = 'start', seed = 0): number {
  if (from === 'start') return i;
  if (from === 'end') return n - 1 - i;
  if (from === 'random') return perm(n, seed)[i]!;
  const mid = (n - 1) / 2, d = Math.abs(i - mid), r = Math.round(2 * d) - (i < mid ? 1 : 0);   // 从中间往外：左一个右一个
  const out = n % 2 ? Math.max(0, r) : r;
  return clamp(from === 'center' ? out : n - 1 - out, 0, n - 1);
}

// ---------------------------------------------------------------- 各选择器的值

/** ∫ from s to p of the range shape (s..e the range, absolute 0..1 units): averages over a unit are exact and continuous. */
function shapeInt(shape: RangeShape, s: number, e: number, p: number): number {
  const d = Math.max(1e-9, e - s), u = (p - s) / d;
  switch (shape) {
    case 'square': return clamp(p - s, 0, e - s);
    case 'rampUp': return u <= 0 ? 0 : u >= 1 ? d / 2 + (p - e) : (d * u * u) / 2;
    case 'rampDown': return u <= 0 ? p - s : u >= 1 ? d / 2 : d * (u - (u * u) / 2);
    case 'triangle': return u <= 0 ? 0 : u <= 0.5 ? d * u * u : u <= 1 ? d * (2 * u - u * u - 0.5) : d / 2;
    case 'round': {
      if (u <= 0) return 0;
      if (u >= 1) return (d * Math.PI) / 4;
      const x = 2 * u - 1;
      return (d * (x * Math.sqrt(1 - x * x) + Math.asin(x) + Math.PI / 2)) / 4;
    }
    case 'smooth': return u <= 0 ? 0 : u >= 1 ? d / 2 : d * (u / 2 - Math.sin(2 * Math.PI * u) / (4 * Math.PI));
  }
}

/** AE Ease High / Ease Low on a 0..1 value: a cubic with slope 1 − easeLow at 0 and 1 − easeHigh at 1. */
function easeHL(v: number, hi: number, lo: number): number {
  if (!hi && !lo) return v;
  const x = clamp(v), m0 = 1 - clamp(lo, -1, 1), m1 = 1 - clamp(hi, -1, 1), x2 = x * x, x3 = x2 * x;
  return (x3 - 2 * x2 + x) * m0 + (-2 * x3 + 3 * x2) + (x3 - x2) * m1;
}

function rangeUnits(r: RangeOpts, n: number, out: Float32Array) {
  let s = r.start ?? 0, e = r.end ?? 1, o = r.offset ?? 0;
  if (r.units === 'index') { s /= n; e /= n; o /= n; }
  if (s > e) [s, e] = [e, s];
  s += o; e += o;
  const shape = r.shape ?? 'square', P = r.random ? perm(n, r.seed ?? 0) : null, sm = clamp(r.smooth ?? 1);
  for (let i = 0; i < n; i++) {
    const k = P ? P[i]! : i, a = k / n, b = (k + 1) / n;
    let v = (shapeInt(shape, s, e, b) - shapeInt(shape, s, e, a)) * n;
    if (shape === 'square' && sm < 1) { const m = (a + b) / 2; v = lerp(m >= s && m < e ? 1 : 0, v, sm); }
    out[i] = easeHL(clamp(v), r.easeHigh ?? 0, r.easeLow ?? 0);
  }
}

/**
 * Smooth 1D noise, about −1..1: two octaves of gradient noise (no stop-and-go at the lattice points like value noise,
 * and the second octave keeps it from passing through 0 on a regular beat).
 */
function wnoise(x: number, seed: number): number {
  const g = (xx: number, s: number) => {
    const X = Math.floor(xx), f = xx - X, u = f * f * f * (f * (f * 6 - 15) + 10);
    const a = (hash(X, s, 3) * 2 - 1) * f, b = (hash(X + 1, s, 3) * 2 - 1) * (f - 1);
    return (a + (b - a) * u) * 2;
  };
  return 0.75 * g(x, seed) + 0.4 * g(x * 2.03 + 17.3, seed + 101);
}

function wigglyUnits(w: WigglyOpts, n: number, t: number, out: Float32Array) {
  const z = t * (w.speed ?? 2) + (w.phase ?? 0), seed = w.seed ?? 0, corr = clamp(w.correlation ?? 0);
  const shared = wnoise(z, seed * 977 - 13), lo = w.min ?? 0, hi = w.max ?? 1;
  for (let i = 0; i < n; i++) {
    // soft-clipped so the values spread over the whole range (sd ≈ 0.5 of the half-range) without sitting on the ends
    const v = Math.tanh(lerp(wnoise(z + i * 0.618, seed * 977 + i * 7 + 1), shared, corr) * 2.2);
    out[i] = lerp(lo, hi, (v + 1) / 2);
  }
}

function cascadeUnits(o: CascadeOpts, n: number, t: number, out: Float32Array) {
  const each = o.each ?? 0.05, dur = Math.max(1e-6, o.dur ?? 0.5), ease = o.ease ?? E.out, mid = (n - 1) / 2;
  const P = o.from === 'random' ? perm(n, o.seed ?? 0) : null;
  for (let i = 0; i < n; i++) {
    const k = o.from === 'end' ? n - 1 - i : o.from === 'center' ? Math.abs(i - mid) : o.from === 'edges' ? mid - Math.abs(i - mid) : P ? P[i]! : i;
    const e = ease(clamp((t - o.t0 - k * each) / dur));
    out[i] = o.out ? e : 1 - e;
  }
}

const settleEase = (u: number) => 1 - (1 - u) ** 1.7;
function settleUnits(o: SettleOpts, n: number, t: number, out: Float32Array) {
  const dur = Math.max(1e-6, o.dur ?? autoDur(n)), ease = o.ease ?? settleEase;
  for (let i = 0; i < n; i++) {
    const u = n > 1 ? rankOf(i, n, o.from ?? 'random', o.seed ?? 0) / (n - 1) : 1;
    const e = ease(clamp((t - o.t0) / (dur * landAt(u, o.first))));
    out[i] = o.out ? e : 1 - e;
  }
}

function countUnits(o: CountOpts, n: number, t: number, out: Float32Array) {
  const rate = o.rate ?? 20, k = Math.floor((t - o.t0) * rate + 1e-6), back = o.back ?? true, steps = back ? 2 * n : n;
  const chunk = o.dur ? Math.max(1, steps / Math.max(1, o.dur * rate)) : 1;
  const shown = k < 0 ? 0 : k >= steps / chunk ? n : Math.round((back ? countAt(k) : k + 1) * chunk);
  for (let i = 0; i < n; i++) {
    const seen = rankOf(i, n, o.from ?? (o.out ? 'end' : 'start'), o.seed ?? 0) < shown;
    out[i] = seen === !!o.out ? 1 : 0;
  }
}

function flickerUnits(o: FlickerOpts, n: number, t: number, out: Float32Array) {
  const dur = Math.max(1e-6, o.dur ?? autoDur(n, 0.12, 0.4, 0.9)), rate = o.rate ?? 20, k = Math.floor((t - o.t0) * rate + 1e-6);
  for (let i = 0; i < n; i++) {
    // 从左往右越来越晚开始；每个字用掉整段的四分之三。稳定度也按步算，一步之内亮度不变
    const p = clamp((k / rate / dur - (0.25 * i) / n) / 0.75);
    const v = t < o.t0 ? 0 : flickerAt(k, i, o.seed ?? 0, o.level ?? (o.out ? 1 - p : p));
    out[i] = o.out ? (t < o.t0 ? 0 : p >= 1 ? 1 : 1 - v) : 1 - v;
  }
}

function unitValues(s: Exclude<Selector, SelectorFn>, n: number, t: number): Float32Array {
  const out = new Float32Array(n);
  if (!n) return out;
  if (s.kind === 'range') rangeUnits(s, n, out);
  else if (s.kind === 'wiggly') wigglyUnits(s, n, t, out);
  else if (s.kind === 'cascade') cascadeUnits(s, n, t, out);
  else if (s.kind === 'settle') settleUnits(s, n, t, out);
  else if (s.kind === 'count') countUnits(s, n, t, out);
  else flickerUnits(s, n, t, out);
  return out;
}

const unitOf = (g: TGlyph, by: TextUnit) => (by === 'char' ? g.char : by === 'word' ? g.word : g.lineUnit);

function combine(mode: SelMode, a: number, b: number): number {
  switch (mode) {
    case 'add': return a + b;
    case 'sub': return a - b;
    case 'intersect': return a * b;
    case 'min': return Math.min(a, b);
    case 'max': return Math.max(a, b);
    case 'diff': return Math.abs(a - b);
  }
}

/**
 * Selection amount of every glyph (index = TGlyph.i) for one animator's selectors at t. Whitespace takes the amount of
 * the glyph before it on its line (or after it, at the start), so tracking opens up spaces too.
 */
export function selectAmounts(sel: Selector | readonly Selector[] | undefined, L: TLayout, t: number): Float32Array {
  const G = L.glyphs, N = G.length, acc = new Float32Array(N);
  if (!sel || (Array.isArray(sel) && sel.length === 0)) return acc.fill(1);
  const list = (Array.isArray(sel) ? sel : [sel]) as readonly Selector[];
  const cur = new Float32Array(N);
  list.forEach((s, k) => {
    if (typeof s === 'function') { for (const g of G) cur[g.i] = g.space ? NaN : s(g, L, t); }
    else {
      const by = s.by ?? 'char', amt = s.amount ?? 1, u = unitValues(s, L.count[by], t);
      for (const g of G) { const ix = unitOf(g, by); cur[g.i] = ix < 0 ? NaN : u[ix]! * amt; }
    }
    const mode: SelMode = typeof s === 'function' ? 'add' : s.mode ?? 'add';
    for (let i = 0; i < N; i++) acc[i] = k === 0 ? cur[i]! : combine(mode, acc[i]!, cur[i]!);
  });
  for (const l of L.lines) {
    let prev = NaN;
    for (let i = l.from; i < l.to; i++) { if (Number.isNaN(acc[i]!)) acc[i] = prev; else prev = acc[i]!; }
    let next = NaN;
    for (let i = l.to - 1; i >= l.from; i--) { if (Number.isNaN(acc[i]!)) acc[i] = next; else next = acc[i]!; }
    for (let i = l.from; i < l.to; i++) if (Number.isNaN(acc[i]!)) acc[i] = 0;
  }
  return acc;
}
