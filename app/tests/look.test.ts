// 镜头光学（engine/look.ts）：几条线各走各的时长、切点那一帧不会半有半无、离场走完：bun test tests/look.test.ts
import { expect, test } from 'bun:test';
import { blaze, clash, develop, flare, jumpFlash, leave, line, linger, soften, type Leave } from '../src/engine/look';
import type { Effect, EffectList } from '../src/engine/effects';
import { SUBFRAME } from '../src/engine/subframe';

const near = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);
const find = <K extends Effect['type']>(l: EffectList, type: K) => (l.filter(Boolean) as Effect[]).find((e) => e.type === type) as Extract<Effect, { type: K }> | undefined;
/** 亮度倍数（没有 exposure 就是 1）。 */
const gain = (l: EffectList) => 2 ** (find(l, 'exposure')?.stops ?? 0);
/** 假装引擎正在平均时刻 frame 的那一帧，这个子帧在 t。 */
function inFrame<T>(frame: number, t: number, fn: () => T): T {
  const old = { ...SUBFRAME };
  Object.assign(SUBFRAME, { frame, t, k: 0, s: 0 });
  try { return fn(); } finally { Object.assign(SUBFRAME, old); }
}

test('line：分段直线，两头停在头尾的值', () => {
  const pts = [[0, 1], [1, 3], [3, 0]] as const;
  near(line(-1, pts), 1); near(line(0.5, pts), 2); near(line(1, pts), 3); near(line(2, pts), 1.5); near(line(9, pts), 0);
});

test('jumpFlash：从峰值开始，亮度最先落稳，然后是模糊，颜色最后回来', () => {
  const at = (u: number) => jumpFlash(10 + u, 10);
  near(gain(at(0)), 1.8); near(find(at(0), 'blur')!.radius, 3.7); near(find(at(0), 'desaturate')!.amount!, 0.8);
  near(gain(at(0.125)), 1.4); // 直线：走到一半正好在中间
  expect(find(at(0.26), 'exposure')).toBeUndefined(); expect(find(at(0.26), 'blur')).toBeDefined();
  expect(find(at(0.49), 'blur')).toBeUndefined(); expect(find(at(0.49), 'desaturate')).toBeDefined();
  expect(at(1.01).filter(Boolean)).toEqual([]);
  expect(jumpFlash(9.9, 10)).toEqual([]);
});

test('jumpFlash：峰值和时长都是参数，0 = 这条不要；blink 按帧灰彩交替', () => {
  const l = jumpFlash(0.2, 0, { light: [3, 0.4], blur: [0, 0], gray: [0, 0] });
  near(gain(l), 2); expect(find(l, 'blur')).toBeUndefined(); expect(find(l, 'desaturate')).toBeUndefined();
  const gray = Array.from({ length: 6 }, (_, f) => !!find(jumpFlash((f + 0.5) / 24, 0, { gray: [0.92, 0], blink: [1, 3, 4] }), 'desaturate'));
  expect(gray).toEqual([false, true, false, true, true, false]);
});

test('切点那一帧：跑到切点之前的子帧也按切点算，不会半帧有闪半帧没有；切点前一帧没有', () => {
  const cut = 2, early = inFrame(cut, cut - 0.004, () => jumpFlash(cut - 0.004, cut));
  near(gain(early), 1.8);
  expect(inFrame(cut - 1 / 60, cut - 1 / 60 + 0.004, () => jumpFlash(cut - 1 / 60 + 0.004, cut))).toEqual([]);
});

test('develop：从暗里起来，亮过头再稳；颜色先按住再回来', () => {
  const at = (u: number) => develop(u, 0);
  near(gain(at(0)), 0.2); near(gain(at(0.53 * 0.25)), 1.36, 1e-3); expect(find(at(0.26), 'exposure')).toBeUndefined();
  expect(find(at(0.16), 'desaturate')!.amount!).toBeGreaterThan(0.85); // 按住
  expect(find(at(0.5), 'desaturate')!.amount!).toBeLessThan(0.45);
  expect(at(0.71).filter(Boolean)).toEqual([]);
  near(gain(develop(0, 0, { dark: 0.5 })), 0.5);
});

test('flare：灰着两格冲到过亮，第四格一下跳成彩色；blaze：切进来就过曝，八格落回', () => {
  const f = (cel: number) => flare(cel / 24, 0);
  near(gain(f(0)), 0.4); near(gain(f(1)), 1); near(gain(f(2)), 1.55); expect(find(f(9.1), 'exposure')).toBeUndefined();
  expect(find(f(3), 'desaturate')!.amount!).toBeGreaterThan(0.8); expect(find(f(4), 'desaturate')!.amount!).toBeLessThan(0.2);
  const b = (cel: number) => blaze(cel / 24, 0);
  near(gain(b(0)), 1.35); near(find(b(0), 'overexpose')!.amount!, 0.62); expect(find(b(2.1), 'desaturate')).toBeUndefined();
  expect(find(b(8.5), 'overexpose')).toBeUndefined();
  // 提亮排在最后：调过色、乘过曝光再发白
  expect((b(0).filter(Boolean) as Effect[]).at(-1)!.type).toBe('overexpose');
});

test('clash：一格换一个方向和位置，走完就没；soften：字只虚头四格', () => {
  const at = (cel: number) => find(clash(5 + (cel + 0.5) / 24, 5), 'wash');
  expect([at(0)!.at, at(1)!.at]).toEqual([1, 0.4]); expect(at(2)).toBeUndefined(); expect(clash(4.9, 5)).toEqual([]);
  const px = [0, 1, 2, 3, 4].map((c) => find(soften(c / 24, 0), 'blur')?.radius ?? 0);
  [6.3, 4.8, 2.5, 1.3, 0].forEach((v, i) => expect(Math.abs(px[i]! - v)).toBeLessThan(0.06));
});

test('leave 的回闪：散完黑一格，灰着带撕裂亮一下，才真的没了；整段往前挪出回闪的位置', () => {
  const back = [0, 0.3, 0.55], at = (cel: number) => leave(1 - (cel - 0.5) / 24, 1, 'noise', { back });
  expect(find(at(4), 'blockDissolve')).toBeDefined();            // 回闪之前还在散
  expect(gain(at(3))).toBeLessThan(1e-3);                        // 黑
  near(gain(at(2)), 0.3); expect(find(at(2), 'tear')).toBeDefined(); expect(find(at(2), 'desaturate')).toBeDefined();
  near(gain(at(1)), 0.55); expect(leave(1, 1, 'noise', { back })).toEqual([]);
  expect(find(leave(1 - 3 / 24 - 0.16, 1, 'noise', { back }), 'blockDissolve')!.completion).toBeLessThan(0.25); // 刚开始
});

test('撕裂的花纹每秒换 24 次，不是每帧都换', () => {
  const seed = (f: number) => find(jumpFlash(f / 60, 0, { tear: [1, 1] }), 'tear')!.seed;
  expect(new Set(Array.from({ length: 60 }, (_, f) => seed(f))).size).toBe(24);
});

test('leave：最后 dur 秒才开始，走完就没有；每一种都越走越彻底', () => {
  for (const kind of ['noise', 'dots', 'fling', 'gleam', 'black'] as Leave[]) {
    expect(leave(0.5, 1, kind, { dur: 0.2 })).toEqual([]);
    expect(leave(1, 1, kind, { dur: 0.2 })).toEqual([]);
    expect(leave(0.95, 1, kind, { dur: 0.2 }).filter(Boolean).length).toBeGreaterThan(0);
  }
  const c = [0.84, 0.9, 0.95, 0.999].map((t) => find(leave(t, 1, 'noise'), 'blockDissolve')!.completion);
  for (let i = 1; i < c.length; i++) expect(c[i]!).toBeGreaterThan(c[i - 1]!);
  expect(c[3]!).toBeGreaterThan(0.98);
  near(find(leave(0.999, 1, 'fling', { angle: 180, distance: 400 }), 'transform')!.position![0], -400, 6);
  // 压到只剩高光，再散
  expect(find(leave(0.72, 1, 'gleam'), 'levels')!.inBlack!).toBeCloseTo(0.64);
  expect(find(leave(0.95, 1, 'gleam'), 'dotDissolve')).toBeDefined();
  expect(find(leave(0.95, 1, 'gleam', { into: 'noise' }), 'blockDissolve')).toBeDefined();
});

test('噪点的种子按帧换：同一帧的子帧拿到同一个', () => {
  const seed = (frame: number, d: number) => inFrame(frame / 60, frame / 60 + d, () => find(leave(frame / 60 + d, 1, 'noise'), 'blockDissolve')!.seed);
  expect(seed(55, -0.004)).toBe(seed(55, 0.004)!);
  expect(seed(55, 0)).not.toBe(seed(56, 0));
});

test('linger：字先几乎不动，最后才掉下去', () => {
  near(linger(0.5, 1), 1); expect(linger(0.9, 1)).toBeGreaterThan(0.9); near(linger(1, 1), 0.08);
});
