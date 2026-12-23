// 快扫（engine/sweep.ts）和字的外框（engine/framewatch.ts）里不用显卡的部分。
import { expect, test } from 'bun:test';
import { boxOf, placeQuad, type Ink } from '../src/engine/framewatch';
import { flashes, flatColor, movingSince, outOfFrame, regionLuma, transitions } from '../src/engine/sweep';

const W = 1920, H = 1080;
const solid = (r: number, g: number, b: number, n = 9 * 9) => new Uint8Array(n * 4).map((_, i) => [r, g, b, 255][i % 4]!);

test('flatColor：一个颜色带一点颗粒算纯色，有东西就不算', () => {
  const px = solid(10, 20, 30);
  px[0] = 12;
  expect(flatColor(px)).toEqual([10, 20, 30]);
  px[4] = 40;
  expect(flatColor(px)).toBeNull();
});

test('regionLuma：3×3 分区从左上数起（像素是从下到上的）', () => {
  const px = solid(0, 0, 0);
  for (let y = 6; y < 9; y++) for (let x = 0; x < 3; x++) px.fill(255, (y * 9 + x) * 4, (y * 9 + x) * 4 + 4);
  const l = regionLuma(px, 9, 9);
  expect(l[0]).toBeCloseTo(1);
  expect(l.slice(1, 9).every((v) => v === 0)).toBe(true);
  expect(l[9]).toBeCloseTo(1 / 9);
});

test('transitions：反向变化够大才算一次；两头都很亮的不算', () => {
  expect(transitions([0, 0.5, 0, 0.5])).toEqual([1, 2, 3]);
  expect(transitions([0, 0.05, 0, 0.05])).toEqual([]);
  expect(transitions([0.85, 1, 0.85, 1])).toEqual([]);
  expect(transitions([0, 0.2, 0.4, 0.6, 0.55, 0.9])).toEqual([5]); // 一路变亮，中间小抖一下还是一次
});

test('flashes：每秒 5 次报，每秒 2 次不报；几个区一起闪合成一条', () => {
  const run = (hz: number) => { const t = Array.from({ length: 90 }, (_, i) => i / 30); return flashes(t, t.map((x) => new Array<number>(10).fill(Math.floor(x * hz * 2 + 1e-6) % 2))); };
  expect(run(2)).toEqual([]);
  const [f, ...more] = run(5);
  expect(more).toEqual([]);
  expect(f!.perSecond).toBeGreaterThan(4);
  expect(f!.regions).toHaveLength(10);
});

const quad = (x0: number, y0: number, x1: number, y1: number) => [x0 / W, y0 / H, x1 / W, y0 / H, x1 / W, y1 / H, x0 / W, y1 / H];
const px = (q: number[]) => { const b = boxOf(q); return [b[0] * W, b[1] * H, b[2] * W, b[3] * H].map((v) => +v.toFixed(3)); };
test('placeQuad：和合成器的变换一致', () => {
  const full = [0, 0, 1, 0, 1, 1, 0, 1], size = [W, H] as const;
  expect(px(placeQuad(full, {}, size, size))).toEqual([0, 0, W, H]);
  expect(px(placeQuad(full, { transform: { position: [960, 540], size: [200, 100], scale: 2 } }, size, size))).toEqual([760, 440, 1160, 640]);
  expect(px(placeQuad(full, { transform: { position: [100, 200], anchor: [0, 0], size: [200, 100], rotation: 90 } }, size, size))).toEqual([0, 200, 100, 400]); // 顺时针，y 向下
  expect(px(placeQuad(full, { transform: { size: [200, 100], matrix: [1, 0, 30, 0, 1, 40, 0, 0, 1] } }, size, size))).toEqual([30, 40, 230, 140]);
  expect(px(placeQuad(full, { scale: [2, 2] }, size, size))).toEqual([480, 270, 1440, 810]); // 旧的 UV 变换：scale 2 = 缩到一半
  expect(placeQuad(full, { transform: { size: [2, 2], matrix: [1, 0, 0, 0, 1, 0, 0, 0, -1] } }, size, size).every(Number.isNaN)).toBe(true); // 在镜头后面
});

const ink = (k: number, q: number[], o: Partial<Ink> = {}): Ink => ({ id: 'a', on: 1, k, n: 1, q, cut: -5, ...o });
test('outOfFrame：说得出第几个字、哪一边、出去多少；整个在画面外的不报', () => {
  const inks = [ink(0, quad(1700, 500, 1780, 580)), ink(1, quad(1790, 500, 1870, 580)), ink(2, quad(1880, 500, 1960, 580)), ink(3, quad(1970, 500, 2050, 580))];
  const [o, ...more] = outOfFrame(inks, W, H, 22);
  expect(more).toEqual([]);
  expect(o).toMatchObject({ id: 'a', kind: 'off', side: '右边', px: 40, total: 4, first: 3, last: 3, n: 1, box: [1880, 500, 1960, 580] });
  expect(outOfFrame([ink(0, quad(5, 500, 80, 580))], W, H, 22)[0]).toMatchObject({ kind: 'near', side: '左边', px: 5 });
  expect(outOfFrame([ink(0, quad(100, 500, 180, 580), { cut: 12 })], W, H, 22)[0]).toMatchObject({ kind: 'cut', px: 12 });
  expect(outOfFrame([ink(0, quad(-50, 0, 60, 60), { n: 0, name: 'logo' })], W, H, 22)[0]).toMatchObject({ name: 'logo', side: '左边', px: 50 });
});
test('正在动的不算出框，停住的才算', () => {
  const at = (x: number) => [ink(0, quad(x, 500, x + 100, 580))], dt = 1 / 60;
  expect(outOfFrame(at(1880), W, H, 22, movingSince(at(1900), dt, W, H))).toEqual([]);
  expect(outOfFrame(at(1880), W, H, 22, movingSince(at(1880.5), dt, W, H))).toHaveLength(1);
  expect(outOfFrame(at(1880), W, H, 22, movingSince([], dt, W, H))).toEqual([]); // 刚出现
});
