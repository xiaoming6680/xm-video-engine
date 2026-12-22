// 镜头光学的成品：新镜头怎么进来、跳切怎么闪一下、镜头怎么走。每个函数返回一串效果（engine/effects.ts），放进时间线效果条、
// 调整层或图层的 effects 都行。只是现成的写法，时长和峰值都是参数，不合适就自己拼。
//
// 为什么要它：硬切只是换了一张画，看着「切得有力」靠的是换完以后那十来帧。亮度先冲上去再落稳，画面先糊后清，颜色最后才到，
// 几条线各走各的时长，而且都是直线（不加缓动）。全都一起、同样快慢地变，就成了普通的淡入。
//
//   // 时间线：镜头 s3 从 t0 到 t1，跳切进来，最后散成噪点
//   { id: 's3-look', start: t0, end: t1, effects: (t) => [...jumpFlash(t, t0), ...leave(t, t1, 'noise')] },
//
//   // 只管画面、不管字：Comp 里放一个调整层，字放在它上面
//   { name: 'look', adjustment: true, effects: (t) => [...develop(t, t0), ...leave(t, t1, 'dots')] },
//   // 字比画面晚走：画面黑了，它还亮一两帧；从黑里亮起来的镜头，字只虚头四帧
//   { name: 'title', opacity: (t) => linger(t, t1), effects: (t) => soften(t, t0) },
//
// 字和画面：跳切时字一帧都不虚，画面散成网点时字是完整的，明暗自己走，所以字放在调整层上面，不跟着画面过镜头。
// 字要印进画面里，把字层的 mode 设成 'overlay'：底下黑的地方看不见，中灰处最浓，过曝的地方又没了。
//
// 整屏的闪（反相、满屏的 clash、连着的 jumpFlash）一秒不要超过三次，这是防光敏癫痫的安全线（tools/qa 的体检会查）。
//
// 时间：t 和 t0 / t1 用同一个钟就行（效果条里是歌曲秒，图层里是合成时间）。t0 之前、t1 之后返回空列表；切点那一帧的子帧都算切点之后，
// 不会半帧有闪、半帧没有。噪点每帧换一次，撕裂的花纹每秒换 24 次，一帧里都不变。写「第几帧」的参数都按 24 帧每秒数。
//
// 换景时红绿蓝错开的重影要拿到别的时刻的画面，效果做不到，写在时间线条目上：
//   { id: 'cut-ghost', start: cut - 0.09, end: cut + 0.09, rgbTime: { lag: 0.083, gray: 0.9 } }      （engine.ts 的 TimelineEntry.rgbTime）
import type { EffectList } from './effects';
import { clamp, shutterT } from './util';

/** 一条直线：[峰值, 几秒落回平常]。峰值或秒数是 0 = 这条不要。 */
export type Fall = readonly [peak: number, seconds: number];

/** 分段直线：[[位置, 值], …]，两头之外停在头尾的值。 */
export function line(x: number, pts: readonly (readonly [number, number])[]): number {
  let k = pts.length - 1;
  while (k > 0 && x < pts[k]![0]) k--;
  const a = pts[k]!, b = pts[k + 1];
  if (!b || x <= a[0]) return a[1];
  return a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
}
/** 从峰值走直线到 rest，seconds 秒走完。 */
const fall = (u: number, f: Fall, rest = 0) => (f[1] > 0 ? line(u, [[0, f[0]], [f[1], rest]]) : rest);
/** 从 t0 起过了多久；这一帧还在 t0 之前是 null。 */
const since = (t: number, t0: number) => (shutterT(t, 0) < t0 - 1e-6 ? null : Math.max(0, t - t0));
/** 这一帧的序号，同一帧的子帧拿到同一个：噪点（每秒 60 次）、撕裂花纹（24 次）的种子。 */
const tick = (t: number, rate = 60) => Math.floor(shutterT(t, 0) * rate + 1e-6);
/** 从 t0 起是第几格（24 格每秒，0 起）。 */
const cel = (t: number, t0: number) => Math.floor((shutterT(t, 0) - t0) * 24 + 1e-6);
const stops = (gain: number) => Math.log2(Math.max(gain, 1e-4));

interface Lines {
  /** 糊：[开头的模糊 px（标准差）, 几秒变清]。 */
  blur: Fall;
  /** 去色：[开头褪掉多少 0–1, 几秒回到彩色]。 */
  gray: Fall;
  /** 红蓝错开（越靠边越多）：[四角处几 px, 几秒收拢]。建议 [5, 0.06]。 */
  fringe: Fall;
  /** 撕裂：[力度 0–1, 几秒停]。只该有一两帧，建议 [1, 0.06]。 */
  tear: Fall;
}
/** 几条线在这一刻的样子 → 效果列表；到了平常值的不放进去（一个 pass 都不多）。 */
function lines(t: number, u: number, light: number, gray: number, o: Lines): EffectList {
  const blur = fall(u, o.blur), fringe = fall(u, o.fringe), tear = fall(u, o.tear);
  return [
    blur > 0.05 && { type: 'blur', radius: blur },
    gray > 1e-3 && { type: 'desaturate', amount: gray },
    Math.abs(light - 1) > 1e-3 && { type: 'exposure', stops: stops(light) },
    Math.abs(fringe) > 0.05 && { type: 'radialSplit', amount: fringe },
    tear > 1e-3 && { type: 'tear', amount: tear, seed: tick(t, 24) },
  ];
}
const OFF: Fall = [0, 0];

export interface FlashOpts extends Partial<Lines> {
  /** 亮度：[开头亮几倍, 几秒落回 1]。 */
  light?: Fall;
  /** 灰和彩色一帧一帧交替：第几帧是灰的（从 0 起），比如 [1, 3, 4]。给了它，gray 的秒数就不用了，只看峰值。 */
  blink?: readonly number[];
}
/**
 * 跳切闪：同一个场面换个角度时用。亮度、模糊、饱和度三条直线同时从峰值往下走，时长各不相同，最短的是亮度，颜色回来得最晚。
 *   jumpFlash(t, t0)                                          亮 1.8 倍 0.25 s、糊 3.7 px 0.48 s、褪色 0.8 走 1 s
 *   jumpFlash(t, t0, { light: [1.55, 0.25], blur: [4.2, 0.37], gray: [0, 0] })      只亮和糊，颜色不动
 *   jumpFlash(t, t0, { light: [1.5, 0.25], gray: [0.92, 0], blink: [1, 3, 4] })     灰彩交替
 */
export function jumpFlash(t: number, t0: number, o: FlashOpts = {}): EffectList {
  const u = since(t, t0);
  if (u === null) return [];
  const g = o.gray ?? [0.8, 1];
  const gray = o.blink ? (o.blink.includes(cel(t, t0)) ? g[0] : 0) : fall(u, g);
  return lines(t, u, fall(u, o.light ?? [1.8, 0.25], 1), gray, { blur: o.blur ?? [3.7, 0.48], gray: g, fringe: o.fringe ?? OFF, tear: o.tear ?? OFF });
}

export interface DevelopOpts extends Partial<Lines> {
  /** 第一帧多暗（倍数，0 = 全黑）。 */
  dark?: number;
  /** 亮过头的峰值（倍数，1 = 不过头）。 */
  over?: number;
  /** 亮度几秒落稳。 */
  settle?: number;
  /** 颜色先按住多久（占 gray 秒数的比例）：0.23 是慢慢长出来，0.73 是灰着待一会儿、一下跳成彩色。 */
  hold?: number;
}
/**
 * 新镜头进场：从暗里亮起来，亮过头再稳住；由虚到实；先灰后彩。换了场面、来了新东西时用。
 *   develop(t, t0)                                            0.2 → 1.36 → 1（0.25 s 落稳），糊 5 px 0.54 s，颜色 0.7 s 长出来
 *   develop(t, t0, { dark: 0.1, over: 1.18, settle: 0.29, blur: [4, 0.42], gray: [0.95, 0.23], hold: 0.73 })     实景：灰着出来，一下跳成彩色
 */
export function develop(t: number, t0: number, o: DevelopOpts = {}): EffectList {
  const u = since(t, t0);
  if (u === null) return [];
  const dark = o.dark ?? 0.2, s = Math.max(1e-3, o.settle ?? 0.25), g = o.gray ?? [0.92, 0.7], hold = clamp(o.hold ?? 0.23, 0, 0.99);
  const light = line(u / s, [[0, dark], [1 / 6, dark + (1 - dark) * 0.62], [1 / 3, 1.05], [0.53, o.over ?? 1.36], [1, 1]]);
  const gray = g[1] > 0 ? line(u / g[1], [[0, g[0]], [hold, g[0] * 0.96], [1, 0]]) : 0;
  return lines(t, u, light, gray, { blur: o.blur ?? [5, 0.54], gray: g, fringe: o.fringe ?? OFF, tear: o.tear ?? OFF });
}

export interface BurstOpts extends Partial<Lines> {
  /** 冲到多亮（倍数）、几秒落回 1。 */
  over?: number;
  settle?: number;
}
/** 比 develop 猛的进场：灰着两帧就冲到过亮，第四帧一下跳成彩色，再慢慢落回（0.4 → 1.55 → 1，0.375 s）。重拍上换到新东西时用。 */
export function flare(t: number, t0: number, o: BurstOpts & { dark?: number } = {}): EffectList {
  const u = since(t, t0);
  if (u === null) return [];
  const over = o.over ?? 1.55, s = Math.max(1e-3, o.settle ?? 0.375), g = o.gray ?? [0.95, 0.21];
  const light = line(u / s, [[0, o.dark ?? 0.4], [1 / 9, 1], [2 / 9, over], [4 / 9, 1 + (over - 1) * 0.76], [2 / 3, 1 + (over - 1) * 0.45], [1, 1]]);
  const gray = g[1] > 0 ? line(u / g[1], [[0, g[0]], [0.66, g[0] * 0.9], [0.78, g[0] * 0.16], [1, 0]]) : 0;
  return lines(t, u, light, gray, { blur: o.blur ?? [5, 0.46], gray: g, fringe: o.fringe ?? OFF, tear: o.tear ?? OFF });
}
/**
 * 高潮用的：不从黑里起，切进来就过曝发白，八帧落回（1.35 倍，加上 white 0.62 的过曝）。提亮要在调色之后：
 * 效果列表里先放 this.grade.effects()，再放它。一支片子只用一两处，用多了就不亮了。
 */
export function blaze(t: number, t0: number, o: BurstOpts & { white?: number } = {}): EffectList {
  const u = since(t, t0);
  if (u === null) return [];
  const over = o.over ?? 1.35, s = Math.max(1e-3, o.settle ?? 0.35), g = o.gray ?? [1, 0.083];
  const light = line(u / s, [[0, over], [0.6, 1 + (over - 1) * 0.71], [1, 1]]), w = line(u / s, [[0, o.white ?? 0.62], [0.6, (o.white ?? 0.62) * 0.84], [1, 0]]);
  return [
    ...lines(t, u, light, fall(u, g), { blur: o.blur ?? [5, 0.5], gray: g, fringe: o.fringe ?? OFF, tear: o.tear ?? OFF }),
    w > 1e-3 && { type: 'overexpose', amount: w },
  ];
}

export interface ClashOpts {
  color?: string;
  /** 'difference'：黑变成这个颜色、白变成它的补色；'screen'：只加亮。 */
  mode?: 'difference' | 'screen';
  /** 一格一格地扫（24 格每秒）：每格 [从哪个方向推过来（度）, 盖住多少 0–1]，走完就没了。 */
  steps?: readonly (readonly [angle: number, at: number])[];
  amount?: number;
}
/**
 * 一块软边的单色从整屏扫过去，只停两三格：先盖满，再剩斜着的一块。重拍上换掉整屏闪白，更有意思，也没那么刺眼。
 *   clash(t, beat)                                                             红色差值：黑变红、白变青
 *   clash(t, beat, { mode: 'screen', steps: [[-104, 0.4], [-84, 0.45]] })          红光从一边打上来
 */
export function clash(t: number, t0: number, o: ClashOpts = {}): EffectList {
  const steps = o.steps ?? [[0, 1], [-64, 0.4]], s = since(t, t0) === null ? undefined : steps[cel(t, t0)];
  return s ? [{ type: 'wash', color: o.color ?? '#f71d13', mode: o.mode ?? 'difference', angle: s[0], at: s[1], amount: o.amount ?? 1 }] : [];
}

/** 从黑里亮起来的镜头（develop、flare），字只虚头四帧：6.3、4.8、2.5、1.3 px，之后一直是清楚的。跳切时字不要虚。放进字层的 effects。 */
export function soften(t: number, t0: number, px = 6.3): EffectList {
  const u = since(t, t0), r = u === null ? 0 : line(u * 24, [[0, px], [1, px * 0.76], [2, px * 0.4], [3, px * 0.2], [4, 0]]);
  return r > 0.05 ? [{ type: 'blur', radius: r }] : [];
}

export type Leave = 'noise' | 'dots' | 'fling' | 'gleam' | 'black';
export interface LeaveOpts {
  /** 走多久（秒），不含 back。 */
  dur?: number;
  /** 走完以后回闪几格（24 格每秒）：0 是黑，0.25–0.55 是灰着带撕裂再亮一下，然后才真的没了。比如 [0, 0.3, 0.55]、[0, 0.24]。 */
  back?: readonly number[];
  /** noise：从哪边散到哪边（度，同 linearWipe：−90 从下往上）；fling：往哪边甩（0 = 右）。 */
  angle?: number;
  /** fling 甩出去多远（px）。 */
  distance?: number;
  /** noise 颗粒多大、dots 点距多大（px）。 */
  size?: number;
  /** gleam：先只剩高光，占时长的比例；压掉多少暗部（0–1）；最后散成什么。 */
  hold?: number;
  crush?: number;
  into?: 'noise' | 'dots' | 'black';
}
const LEAVE_DUR: Record<Leave, number> = { noise: 0.17, dots: 0.17, fling: 0.25, gleam: 0.29, black: 0.14 };

const noiseOut = (completion: number, seed: number, o: LeaveOpts): EffectList => [
  { type: 'blockDissolve', completion, block: o.size ?? 2, soft: 0.25, coarse: 0.45, angle: o.angle ?? -90, spread: 0.3, keep: 0.05, seed },
];
const dotsOut = (completion: number, seed: number, o: LeaveOpts): EffectList => [{ type: 'dotDissolve', completion, size: o.size ?? 10, seed: Math.floor(seed / 5) }];

/**
 * 离场：镜头 t1 结束，最后 dur 秒里走掉。kind：
 *   'noise'  从下往上散成颗粒再黑（0.17 s），同时褪色、压暗
 *   'dots'   一片一片变成网点，亮处点大（0.17 s）
 *   'fling'  整幅甩出去、拖长、变黑（0.25 s），angle 是方向
 *   'gleam'  先一下压到只剩高光，再散成网点（0.29 s；into 换成噪点或直接黑）
 *   'black'  压黑（0.14 s）
 * 给了 back，走完黑一两格，再灰着亮一下才没：leave(t, t1, 'noise', { back: [0, 0.3, 0.55] })，t1 是连回闪在内的终点。
 */
export function leave(t: number, t1: number, kind: Leave = 'noise', o: LeaveOpts = {}): EffectList {
  const back = o.back ?? [], now = shutterT(t, 0), gone = t1 - back.length / 24;
  if (now >= t1 - 1e-6) return [];
  if (now >= gone - 1e-6 && back.length) {
    const light = back[Math.min(back.length - 1, cel(t, gone))]!;
    if (light <= 0) return [{ type: 'exposure', stops: -20 }];
    return [{ type: 'blur', radius: 2 }, { type: 'desaturate' }, { type: 'exposure', stops: stops(light) }, { type: 'tear', seed: tick(t, 24) }];
  }
  return leaving(t, gone, kind, o);
}
/** leave 去掉回闪的部分：t1 之前的 dur 秒。 */
function leaving(t: number, t1: number, kind: Leave, o: LeaveOpts): EffectList {
  const dur = o.dur ?? LEAVE_DUR[kind], now = shutterT(t, 0);
  if (dur <= 0 || now < t1 - dur - 1e-6) return [];
  const q = clamp(1 - (t1 - t) / dur), seed = tick(t);
  const light = (pts: readonly (readonly [number, number])[]) => ({ type: 'exposure', stops: stops(line(q, pts)) }) as const;
  switch (kind) {
    case 'noise': return [{ type: 'desaturate', amount: line(q, [[0, 0], [0.3, 0.75]]) }, light([[0, 0.95], [1, 0.45]]), ...noiseOut(line(q, [[0, 0.18], [0.35, 0.55], [1, 1]]), seed, o)];
    case 'dots': return [{ type: 'desaturate', amount: 0.6 * q }, light([[0, 0.8], [1, 0.5]]), ...dotsOut(line(q, [[0, 0.3], [1, 0.95]]), seed, o)];
    case 'black': return [light([[0, 0.8], [1, 0.03]])];
    case 'fling': {
      // 越甩越快（位移按 q³）；速度按这一帧的时刻算成拖影，不靠导出的子帧，也就不会糊两遍
      const p = clamp(1 - (t1 - now) / dur), a = ((o.angle ?? 0) * Math.PI) / 180, d = o.distance ?? 900, move = d * p ** 3, trail = (3 * p * p * d) / dur / 48;
      return [
        { type: 'transform', position: [Math.cos(a) * move, Math.sin(a) * move], edge: 'mirror' },
        trail > 1 && { type: 'directionalBlur', angle: o.angle ?? 0, length: trail }, light([[0, 0.92], [0.5, 0.4], [1, 0.03]]),
      ];
    }
    case 'gleam': {
      const hold = clamp(o.hold ?? 0.29, 0, 0.95), into = o.into ?? 'dots';
      if (q < hold) return [{ type: 'levels', inBlack: 0.8 * clamp(o.crush ?? 0.8), outWhite: 1.1 }];
      const v = (q - hold) / (1 - hold);
      if (into === 'black') return [{ type: 'desaturate' }, light([[0, 0.85], [1, 0.03]])];
      return [{ type: 'desaturate' }, light([[0, 0.85], [1, 0.85]]), ...(into === 'dots' ? dotsOut : noiseOut)(line(v, [[0, 0.46], [1, 1]]), seed, o)];
    }
  }
}

/** 字比画面晚走：返回字层的不透明度，前一半几乎不变，最后才掉下去（和 leave 用同一个 t1、dur）。 */
export function linger(t: number, t1: number, dur = 0.17): number {
  return line(dur > 0 ? 1 - (t1 - t) / dur : 0, [[0, 1], [0.45, 0.95], [0.7, 0.5], [1, 0.08]]);
}
