// 伴随字的小件：到点之前什么都不画，进场动作的先后对，同一刻画两次一样。bun test tests/marks.test.ts
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { ctx, install, uninstall, type Call } from './textdom';
import * as K from '../src/library/kit/marks';

beforeAll(install);
afterAll(uninstall);

type Draw = (c: CanvasRenderingContext2D, t: number, at?: number) => void;
const ALL: Record<string, Draw> = {
  frame: (c, t, at) => K.frame(c, 0, 0, 100, 80, t, { at, scan: true, tint: 0.1 }),
  brackets: (c, t, at) => K.brackets(c, 0, 0, 80, 80, t, { at, pulse: 0.5 }),
  crossBox: (c, t, at) => K.crossBox(c, 0, 0, 40, t, { at }),
  leader: (c, t, at) => K.leader(c, 0, 0, 100, 50, t, { at, dash: 5 }),
  meter: (c, t, at) => K.meter(c, 0, 0, 100, 80, t, { at, level: (i) => i / 4 }),
  readout: (c, t, at) => K.readout(c, 'GAIN', (k) => String(k), 0, 0, t, { at }),
  pulseLine: (c, t, at) => K.pulseLine(c, 0, 0, 200, 60, t, { at }),
  barcode: (c, t, at) => K.barcode(c, 0, 0, 20, 200, t, { at }),
  label: (c, t, at) => { K.label(c, 'after image', 0, 0, t, { at }); },
};
const calls = (d: Draw, t: number, at?: number): Call[] => { const { f, c } = ctx(); d(c, t, at); return f.calls; };

test('到点之前什么都不画，之后有东西；同一刻画两次一样；不给 at 就一直在', () => {
  for (const d of Object.values(ALL)) {
    expect(calls(d, 0.99, 1).length).toBe(0);
    expect(calls(d, 1.8, 1).length).toBeGreaterThan(0);
    expect(calls(d, 1.8, 1)).toEqual(calls(d, 1.8, 1));
    expect(calls(d, 0).length).toBeGreaterThan(0);
  }
});

test('重点框：实心白块 → 斜纹 → 只剩线框', () => {
  const ops = (t: number) => calls((c, q) => K.frame(c, 0, 0, 100, 80, q, { at: 1, scan: true }), t).map((k) => k.op);
  expect(ops(1.01)).toEqual(['fillRect']);
  expect(ops(1.06)).toEqual(['fill']);
  expect(ops(1.11)).toEqual(['fill', 'strokeRect']);
  expect(ops(1.2)).toEqual(['strokeRect']);
});

test('条码从头长到尾，长完就不再变', () => {
  const end = (t: number) => Math.max(...calls(ALL.barcode!, t, 1).map((k) => (k.args as number[])[1]! + (k.args as number[])[3]!));
  expect(end(1.05)).toBeLessThan(end(1.15));
  expect(end(1.4)).toBeLessThanOrEqual(200);
  expect(calls(ALL.barcode!, 1.5, 1)).toEqual(calls(ALL.barcode!, 3, 1));
});

test('画完把画布的状态还原', () => {
  for (const d of Object.values(ALL)) { const { f, c } = ctx(); f.globalAlpha = 0.5; f.lineWidth = 7; d(c, 2, 1); expect(f.globalAlpha).toBe(0.5); expect(f.lineWidth).toBe(7); }
});
