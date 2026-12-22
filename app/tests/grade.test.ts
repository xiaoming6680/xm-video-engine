// 逐镜调色（engine/grade.ts）和明暗的量法（engine/tone.ts）：bun test tests/grade.test.ts
import { expect, test } from 'bun:test';
import { gradeOf, setGrade, strayGrades } from '../src/engine/grade';
import { curveTable, type Effect } from '../src/engine/effects';
import { toneIssues, toneOf } from '../src/engine/tone';

const same = Array.from({ length: 33 }, (_, i) => i / 32);
const curves = (id: string, start: number) => gradeOf({ id, start })[0] as Extract<Effect, { type: 'curves' }> | undefined;

test('按 id 找，再按起始时间找（容许取整误差）；没写到的条目不动', () => {
  expect(setGrade({ '12.346': { curve: [[0, 0.8], [0, 1], [0, 1]] }, drop: { curve: [[0.1, 1], [0, 1], [0, 1]] } })).toEqual([]);
  expect(curves('s3', 12.3456)!.r).toEqual([[0, 0], [1, 0.8]]);
  expect(curves('drop', 99)!.r![0]).toEqual([0, 0.1]);
  expect(curves('s4', 12.4)).toBeUndefined();
  // id 和时间都对得上时，id 优先
  expect(curves('drop', 12.346)!.r![0]).toEqual([0, 0.1]);
});

test('33 个点的曲线逐点对得上，高光留着；原样的曲线不多跑一遍', () => {
  const g = same.map((x) => x * x);
  setGrade({ a: { curve: [same, g, same] }, b: { curve: [same, same, same] } });
  const c = curves('a', 0)!, tab = curveTable(c.g, 33);
  for (let i = 0; i < 33; i++) expect(Math.abs(tab[i]! - g[i]!)).toBeLessThan(1e-6);
  expect(c.hdr).toBe(true);
  expect(gradeOf({ id: 'b', start: 0 })).toEqual([]);
});

test('写错的条目跳过，说清哪一条错在哪，别的照用', () => {
  const bad = setGrade({ ok: { curve: [[0, 0.9], [0, 0.9], [0, 0.9]] }, two: { curve: [[0, 1], [0, 1]] }, nan: { curve: [[0, 'x'], [0, 1], [0, 1]] }, none: {} });
  expect(bad.length).toBe(3);
  expect(bad.join('\n')).toContain('「two」'); expect(bad.join('\n')).toContain('「nan」的红');
  expect(gradeOf({ id: 'ok', start: 0 }).length).toBe(1);
  expect(setGrade([1, 2]).length).toBe(1);
});

test('对不上条目的键报出来（切点挪过，调色会悄悄掉）', () => {
  setGrade({ '4.000': { curve: [[0, 0.9], [0, 1], [0, 1]] }, '9.500': { curve: [[0, 0.9], [0, 1], [0, 1]] } });
  expect(strayGrades([{ id: 's1', start: 4 }, { id: 's2', start: 9.4 }])).toEqual(['9.500']);
});

// ---- 明暗
const W = 320, H = 180;
/** 一帧灰阶画面：f(x, y) → 0–255。 */
const frame = (f: (x: number, y: number) => number) => {
  const px = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = f(x, y), o = (y * W + x) * 4; px[o] = px[o + 1] = px[o + 2] = v; px[o + 3] = 255; }
  return px;
};

test('从黑到白的渐变：分位对得上，不报', () => {
  const t = toneOf([frame((x) => Math.round((x / (W - 1)) * 255))], W, H)!;
  expect(t.p50).toBeCloseTo(0.5, 1); expect(t.p1).toBeLessThan(0.03); expect(t.p99).toBeGreaterThan(0.97); expect(t.chroma).toBeCloseTo(0);
  expect(toneIssues(t)).toEqual([]);
});

test('压成灰的画面两样都报；只抬了黑位的只报黑位', () => {
  const both = toneIssues(toneOf([frame((x) => 60 + Math.round((x / (W - 1)) * 90))], W, H)!);
  expect(both.length).toBe(2); expect(both[0]).toContain('黑位抬高'); expect(both[1]).toContain('高光不到顶');
  expect(toneIssues(toneOf([frame((x) => 40 + Math.round((x / (W - 1)) * 215))], W, H)!).length).toBe(1);
});

test('遮幅的黑边、细小的亮字不算：不会把抬高的黑位和不到顶的高光盖住', () => {
  const bars = frame((x, y) => {
    if (y < 24 || y >= H - 24) return 0;                                   // 上下黑边
    if (y > 130 && y < 134 && x > 60 && x < 200 && x % 8 < 3) return 255;     // 一行小字
    return 60 + Math.round((x / (W - 1)) * 90);
  });
  const t = toneOf([bars], W, H)!;
  expect(t.p1).toBeGreaterThan(0.2); expect(t.p99).toBeLessThan(0.62);
  expect(toneIssues(t).length).toBe(2);
});

test('全黑的画面没有可量的', () => { expect(toneOf([frame(() => 0)], W, H)).toBeNull(); });
