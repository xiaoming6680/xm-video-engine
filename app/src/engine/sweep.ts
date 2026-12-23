// 快扫：把一段时间里的画面一帧帧渲一遍（不存图），顺手量几样东西，最后说出哪里有问题。render.ts look / frame / scan / glyphs 在网页里跑的就是它。
//   出错    场景载不起来、渲染时报错：哪个条目、从哪一刻到哪一刻
//   出框    字、主体有一部分在画面外、被自己的图层边裁掉、贴着画面边（framewatch.ts 记的外框）。正在动的不算：进场出场本来就要穿过画面边
//   缺字    用的字体里没有的字
//   纯色    整屏只有一个颜色
//   闪光    3×3 分区，每区任意 1 秒里一亮一暗超过 3 次（和 tools/qa/check_video.py 同一套算法、同一套线）
//   发灰    每个条目中段几帧合在一起量明暗（tone.ts）
import type { Engine } from './engine';
import { PH, PW, SCALE } from './gl';
import { beginFrame, boxOf, frameInks, missing, resetWatch, warned, type Ink, type Miss, type Warning } from './framewatch';
import { thumbQueue, type PixelQueue } from './readback';
import { toneIssues, toneOf, type Tone, type ToneLimits } from './tone';

/** 一段连续的时间。 */
export interface Span { from: number; to: number; frames: number }

// ---- 纯色
/** 整张缩略图是不是一个颜色（每个通道最大和最小差不过 4 级：容得下一点颗粒）；不是就返回 null。 */
export function flatColor(px: Uint8Array): [number, number, number] | null {
  const lo = [255, 255, 255], hi = [0, 0, 0], sum = [0, 0, 0];
  for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) {
    const v = px[i + c]!;
    if (v < lo[c]!) lo[c] = v;
    if (v > hi[c]!) hi[c] = v;
    if (hi[c]! - lo[c]! > 4) return null;
    sum[c]! += v;
  }
  const n = px.length / 4;
  return [Math.round(sum[0]! / n), Math.round(sum[1]! / n), Math.round(sum[2]! / n)];
}

// ---- 闪光
const FLASH = { dy: 0.1, dark: 0.8, perSecond: 3 };
const REGIONS = ['左上', '上', '右上', '左', '中', '右', '左下', '下', '右下', '整帧'];
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
/** 3×3 每一区的平均线性亮度，再加整帧的（从下到上的 RGBA）。 */
export function regionLuma(px: Uint8Array, w: number, h: number): number[] {
  const sum = new Float64Array(9), n = new Float64Array(9);
  for (let y = 0; y < h; y++) {
    const row = 2 - Math.floor((y * 3) / h);
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, k = row * 3 + Math.floor((x * 3) / w);
      sum[k]! += 0.2126 * LINEAR[px[i]!]! + 0.7152 * LINEAR[px[i + 1]!]! + 0.0722 * LINEAR[px[i + 2]!]!; n[k]!++;
    }
  }
  const out = Array.from(sum, (s, k) => s / n[k]!);
  return [...out, out.reduce((a, b) => a + b, 0) / 9];
}
/** 亮度曲线来回折返的每一次（反向超过 dy 才算折返），变化 ≥ dy 而且暗的一端 < dark；返回每次变化结束在第几个。 */
export function transitions(y: readonly number[], dy = FLASH.dy, dark = FLASH.dark): number[] {
  const piv: number[] = [];
  let trend = 0, lo = 0, hi = 0, ext = 0;
  for (let i = 1; i < y.length; i++) {
    const v = y[i]!;
    if (trend === 0) {
      if (v > y[hi]!) hi = i;
      if (v < y[lo]!) lo = i;
      if (y[hi]! - y[lo]! >= dy) { piv.push(Math.min(lo, hi)); trend = hi > lo ? 1 : -1; ext = trend > 0 ? hi : lo; }
    } else if (trend * (v - y[ext]!) > 0) ext = i;
    else if (trend * (y[ext]! - v) >= dy) { piv.push(ext); trend = -trend; ext = i; }
  }
  if (trend) piv.push(ext);
  return piv.slice(1).filter((b, k) => { const a = piv[k]!; return Math.abs(y[b]! - y[a]!) >= dy && Math.min(y[a]!, y[b]!) < dark; });
}
export interface Flash extends Omit<Span, 'frames'> { regions: string[]; perSecond: number }
/** 每帧的 regionLuma 和时刻 → 超过每秒 3 次的地方；几个区同时闪合成一条。 */
export function flashes(times: readonly number[], luma: readonly (readonly number[])[]): Flash[] {
  const out: Flash[] = [];
  REGIONS.forEach((name, k) => {
    const at = transitions(luma.map((l) => l[k]!)).map((i) => times[i]!);
    at.forEach((t, j) => {
      const n = at.filter((u) => u >= t && u < t + 1), per = n.length / 2;
      if (per <= FLASH.perSecond) return;
      const to = n[n.length - 1]!, hit = out.find((f) => t <= f.to && to >= f.from);
      if (!hit) { out.push({ from: t, to, regions: [name], perSecond: per }); return; }
      hit.from = Math.min(hit.from, t); hit.to = Math.max(hit.to, to); hit.perSecond = Math.max(hit.perSecond, per);
      if (!hit.regions.includes(name)) hit.regions.push(name);
    });
  });
  return out.sort((a, b) => a.from - b.from);
}

// ---- 出框
export interface OutBox {
  /** off：一部分在画面外；cut：被自己的图层（画布）边裁掉；near：进了安全边距。 */
  kind: 'off' | 'cut' | 'near';
  /** 主体的名字；字没有。 */
  name?: string;
  /** 这张图层上一共几个字，有问题的是第几到第几个、一共几个。 */
  total: number; first: number; last: number; n: number;
  /** 哪一边（off、near），最多超出（off、cut）或离边（near）多少像素；cut 按图层自己的像素算。 */
  side: string; px: number;
  /** 有问题的那些合起来的外框，画面逻辑像素 [x0, y0, x1, y1]。 */
  box: [number, number, number, number];
}
/** 这一帧里出框的，按图层合成一条一条；`moving(ink)` 为真的不算。safe：安全边距，逻辑像素。 */
export function outOfFrame(inks: readonly Ink[], W: number, H: number, safe: number, moving: (k: Ink) => boolean = () => false): (OutBox & { id: string; on: number })[] {
  const groups = new Map<string, { k: Ink; kind: OutBox['kind']; side: string; px: number; box: [number, number, number, number] }[]>(), total = new Map<number, Map<number, number>>();
  for (const k of inks) {
    const [u0, v0, u1, v1] = boxOf(k.q), b: [number, number, number, number] = [u0 * W, v0 * H, u1 * W, v1 * H];
    if (!k.name) { const t = total.get(k.on) ?? total.set(k.on, new Map()).get(k.on)!; t.set(k.k, k.n); }
    if (b[2] <= 0 || b[3] <= 0 || b[0] >= W || b[1] >= H) continue; // 整个在画面外：还没进来，或已经出去了
    const over = ([['左边', -b[0]], ['上边', -b[1]], ['右边', b[2] - W], ['下边', b[3] - H]] as [string, number][]).sort((a, c) => c[1] - a[1])[0]!;
    // （字的外框比笔画稍大，两个像素以内不算）
    const kind = over[1] > 2 ? 'off' : k.cut > 2 ? 'cut' : over[1] > -safe ? 'near' : null;
    if (!kind || moving(k)) continue;
    const px = kind === 'off' ? over[1] : kind === 'cut' ? k.cut : -over[1], g = `${k.id}|${k.on}|${kind}|${kind === 'cut' ? '' : over[0]}|${k.name ?? ''}`;
    (groups.get(g) ?? groups.set(g, []).get(g)!).push({ k, kind, side: kind === 'cut' ? '' : over[0], px, box: b });
  }
  return [...groups.values()].map((list) => {
    const { k, kind, side } = list[0]!, counts = [...(total.get(k.on) ?? [])].sort((a, b) => a[0] - b[0]), before = (i: number) => counts.reduce((s, [j, n]) => (j < i ? s + n : s), 0);
    const ks = [...new Map(list.map((x) => [x.k.k, x.k])).values()].sort((a, b) => a.k - b.k), end = ks[ks.length - 1]!;
    return {
      id: k.id, on: k.on, kind, side, ...(k.name ? { name: k.name } : {}), total: counts.reduce((s, [, n]) => s + n, 0), first: before(ks[0]!.k) + 1, last: before(end.k) + end.n, n: ks.reduce((s, x) => s + x.n, 0),
      px: Math.round(kind === 'near' ? Math.min(...list.map((x) => x.px)) : Math.max(...list.map((x) => x.px))),
      box: [Math.min(...list.map((x) => x.box[0])), Math.min(...list.map((x) => x.box[1])), Math.max(...list.map((x) => x.box[2])), Math.max(...list.map((x) => x.box[3]))].map(Math.round) as [number, number, number, number],
    };
  });
}
/** 和前后挨着的一帧（`before`，隔 dt 秒）比，动了没有：每秒走 90 像素（60 帧里一帧 1.5 像素）以上算正在动；对不上号的（刚出现、换了字）也算。 */
export function movingSince(before: readonly Ink[], dt: number, W: number, H: number): (k: Ink) => boolean {
  const key = (k: Ink) => `${k.id}|${k.on}|${k.k}|${k.n}|${k.name ?? ''}`, was = new Map(before.map((k) => [key(k), boxOf(k.q)]));
  return (k) => {
    const o = was.get(key(k)), n = boxOf(k.q);
    if (!o) return true;
    const d = Math.max(...[0, 1, 2, 3].map((i) => Math.abs(n[i]! - o[i]!) * (i % 2 ? H : W)));
    return d > 90 * Math.max(dt, 1 / 60);
  };
}

// ---- 扫
export interface SweepOptions {
  /** 查出框（要一对一对连着的帧才分得清动没动）和安全边距。 */
  safe?: number;
  /** 量明暗、纯色、闪光（要把缩略图读回来）；只查缺字、警告时不用。 */
  look?: boolean;
  /** 每个条目拿哪几个时刻量发灰。 */
  tone?: { id: string; times: number[] }[];
}
export interface SweepReport {
  frames: number;
  errors: (Span & { id: string; message: string })[];
  out: (Span & OutBox & { id: string })[];
  flat: (Span & { rgb: [number, number, number]; ids: string[] })[];
  flashes: Flash[];
  tones: { id: string; tone: Tone | null; issues: string[] }[];
  missing: Miss[];
  warnings: Warning[];
}
interface Shot { t: number; ids: string[]; inks: Ink[]; luma?: number[]; flat?: [number, number, number] | null; failures: { id: string; message: string }[] }

export class Sweep {
  private shots: Shot[] = [];
  private toneFrames = new Map<number, Uint8Array>();
  private queue: PixelQueue | null = null;
  private waiting: Shot[] = [];
  /** `draw`：渲这一刻（要载入的先载入）；`o.look` 时每帧读一张缩略图回来。 */
  constructor(private engine: Engine, private draw: (t: number) => Promise<unknown> | unknown, private o: SweepOptions = {}) { resetWatch(); }

  /** 接着扫这几个时刻（从早到晚），到 `budget` 毫秒就先回来，返回扫了几个：一次扫太久，外面分不清是在跑还是卡住了。 */
  async run(times: readonly number[], budget = 1000): Promise<number> {
    const t0 = performance.now();
    if (this.o.look) this.queue ??= thumbQueue(this.engine.renderer, PW, PH);
    let n = 0;
    for (const t of times) {
      beginFrame();
      await this.draw(t);
      const shot: Shot = { t, ids: this.engine.timeline.filter((e) => e.load && t >= e.start && t < e.end).map((e) => e.id), inks: this.o.safe === undefined ? [] : frameInks(), failures: this.engine.failures };
      this.shots.push(shot);
      if (this.queue) {
        this.queue.start(this.engine['finalRT'].texture);
        this.waiting.push(shot);
        if (this.waiting.length > 3) await this.take();
      }
      n++;
      if (performance.now() - t0 > budget) break;
    }
    while (this.waiting.length) await this.take();
    return n;
  }
  private async take() {
    const q = this.queue!, shot = this.waiting.shift()!, px = new Uint8Array(q.bytes);
    await q.take(px);
    shot.luma = regionLuma(px, q.w, q.h);
    shot.flat = flatColor(px);
    if (this.o.tone?.some((x) => x.times.includes(shot.t))) this.toneFrames.set(shot.t, px);
  }

  /** 查出来的问题。`lim`：发灰的线。 */
  report(lim?: Partial<ToneLimits>): SweepReport {
    const s = this.shots.sort((a, b) => a.t - b.t), W = PW / SCALE, H = PH / SCALE, safe = this.o.safe;
    const errors: SweepReport['errors'] = [], out: SweepReport['out'] = [], flat: SweepReport['flat'] = [];
    // 相邻两次隔得不比平时远，就算连着的一段
    const gaps = s.slice(1).map((x, i) => x.t - s[i]!.t).sort((a, b) => a - b), gap = Math.max(0.05, (gaps[gaps.length >> 1] ?? 0) * 1.5, (gaps[Math.floor(gaps.length * 0.9)] ?? 0) * 1.1);
    const extend = <T extends Span>(list: T[], same: (x: T) => boolean, t: number, fresh: () => T, merge?: (x: T) => void, apart = gap) => {
      const x = list.find((y) => same(y) && t - y.to <= apart);
      if (x) { x.to = t; x.frames++; merge?.(x); } else list.push(fresh());
    };
    s.forEach((x, i) => {
      const span = { from: x.t, to: x.t, frames: 1 };
      for (const f of x.failures) extend(errors, (e) => e.id === f.id && e.message === f.message, x.t, () => ({ ...span, ...f }));
      if (x.flat && !x.failures.length) { const c = x.flat; // （出错时的暗红底已经报过错了）
         extend(flat, (e) => e.rgb.every((v, k) => Math.abs(v - c[k]!) <= 4), x.t, () => ({ ...span, rgb: c, ids: x.ids }), (e) => { e.ids = [...new Set([...e.ids, ...x.ids])]; }); }
      if (safe === undefined || !x.inks.length) return;
      // 和前后挨着的那一帧比，看停住没有（隔得太远的比不了，也不查）
      const near = [s[i - 1], s[i + 1]].filter((y): y is Shot => !!y && Math.abs(y.t - x.t) < 0.06 && y.ids.some((id) => x.ids.includes(id)));
      if (!near.length) return;
      const tests = near.map((y) => movingSince(y.inks, Math.abs(y.t - x.t), W, H));
      const free = new Set(this.engine.timeline.filter((e) => e.params?.bleed === true).map((e) => e.id));
      for (const b of outOfFrame(x.inks.filter((k) => !free.has(k.id)), W, H, safe, (k) => tests.every((m) => m(k)))) {
        const { on: _on, ...rest } = b;
        extend(out, (e) => e.id === b.id && e.kind === b.kind && e.side === b.side && e.name === b.name && e.first === b.first && e.last === b.last, x.t, () => ({ ...span, ...rest }),
          (e) => { if (e.kind === 'near' ? b.px < e.px : b.px > e.px) { e.px = b.px; e.box = b.box; } }, Math.max(gap, 1.5)); // （闪一下、中间空几帧，还是同一处）
      }
    });
    const ids = new Set(s.flatMap((x) => x.ids)), lit = s.filter((x) => x.luma);
    const tones = (this.o.tone ?? []).map(({ id, times }) => {
      const px = times.map((t) => this.toneFrames.get(t)).filter((p) => p !== undefined), tone = px.length ? toneOf(px, this.queue!.w, this.queue!.h) : null;
      return { id, tone, issues: tone ? toneIssues(tone, lim) : [] };
    });
    return { frames: s.length, errors, out, flat, flashes: flashes(lit.map((x) => x.t), lit.map((x) => x.luma!)), tones, missing: missing(ids), warnings: warned() };
  }
  dispose() { this.queue?.dispose(); this.queue = null; this.shots = []; this.toneFrames.clear(); }
}
