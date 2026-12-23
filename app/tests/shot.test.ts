// 镜头表、情境、立绘的纯函数测试：bun test tests/shot.test.ts
import { expect, test } from 'bun:test';
import { findCuts, findFeet, strandField } from '../src/engine/actor';
import { mixLook } from '../src/engine/develop';
import { defaultZoom, projectComp } from '../src/engine/space';
import { MOODS, airEffects, mixMood } from '../src/engine/moods';
import { deep, moveCamera, shots, timelineOf, type Shot } from '../src/engine/shot';
import { H, W } from '../src/config';

const near = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);
const S = (o: Partial<Shot> = {}): Shot => ({ id: 'a', from: 1, to: 2, ...o });

test('镜头表写错了在载入时一次说全', () => {
  expect(() => shots([S(), S()])).toThrow('重名');
  expect(() => shots([S({ to: 1 })])).toThrow('要大于');
  expect(() => shots([S({ enter: 'zoom' as never }), S({ id: 'b', mood: 'nihgt' as never })])).toThrow(/没有「zoom」[\s\S]*nihgt/);
  expect(shots([S({ enter: ['flash', { gray: [0, 0] }], leave: 'dots' })])).toHaveLength(1);
});

test('timelineOf：画面一条，字一条（可以早到晚走），错色一条', () => {
  const t = timelineOf(shots([S({ words: () => [], wordsLead: 0.1, wordsLinger: 0.05, ghost: true }), S({ id: 'b', from: 2, to: 3 })]));
  expect(t.map((e) => e.id)).toEqual(['a', 'a-words', 'a-ghost', 'b']);
  const w = t[1]!, g = t[2]!;
  expect(w.words).toBe(true); near(w.start, 0.9); near(w.end, 2.05);
  expect(g.load).toBeUndefined(); near(g.start + g.end, 2); expect((g.rgbTime as { amount: number }).amount).toBeLessThan(1);
});

test('deep：摆到多深，开头那一刻在画面上的位置和大小都不变', () => {
  const zoom = defaultZoom(W);
  for (const d of [0.4, 1, 3, 8]) {
    const l = deep({ depth: d, position: [300, 200], scale: 0.7 }), p = (l.position as (t: number) => number[])(0), s = (l.scale as (t: number) => number)(0);
    const q = projectComp({ zoom }, W, H, p)!;
    near(q.x, 300, 1e-3); near(q.y, 200, 1e-3); near((s * zoom) / (zoom + p[2]!), 0.7);
  }
  expect(deep({ position: [1, 2] }).threeD).toBeUndefined();
});

test('moveCamera：推近时近的涨得快、远的几乎不动；负的 push 落在原位', () => {
  const zoom = defaultZoom(W), size = (push: number, t: number, d: number) => { const cam = moveCamera({ push }, t, 1), z = (d - 1) * zoom - cam.position![2]!; return (d * zoom) / z; };
  near(size(0.2, 0, 1), 1); near(size(0.2, 1, 1), 1.2, 1e-9);
  expect(size(0.2, 1, 0.5)).toBeGreaterThan(1.4);
  expect(size(0.2, 1, 5)).toBeLessThan(1.04);
  near(size(-0.2, 0, 1), 1.2, 1e-9); near(size(-0.2, 1, 1), 1);
});

test('情境：改一项不动别的；null 是不要；写错名字说清楚有哪些', () => {
  const m = mixMood('night', { look: { bloom: 2, words: { halo: 0 } }, air: { dust: null, mist: { amount: 0.3 } } });
  expect(m.look.bloom).toBe(2); expect(m.look.contrast).toBe(MOODS.night.look.contrast!); expect(m.look.words).toEqual({ ...MOODS.night.look.words, halo: 0 });
  expect(m.air.dust).toBeNull(); expect(m.air.mist).toEqual({ ...MOODS.night.air.mist, amount: 0.3 });
  expect(airEffects(m.air, 1).filter(Boolean).map((e) => (e as { type: string }).type)).toEqual(['mist', 'vignette']);
  expect(MOODS.night.look.bloom).not.toBe(2);
  expect(() => mixMood('x' as never)).toThrow('golden');
  expect(mixLook({ bloom: 1, words: { halo: 1 } }, { words: { over: 1 } })).toEqual({ bloom: 1, words: { halo: 1, over: 1 } });
});

/** w×h 的透明图，inside 里不透明。 */
const alpha = (w: number, h: number, inside: (x: number, y: number) => boolean) => { const a = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inside(x, y)) a[(y * w + x) * 4 + 3] = 255; return a; };

test('findFeet：两只脚各在哪；半身像没有脚', () => {
  const body = alpha(200, 300, (x, y) => (y < 260 && x > 60 && x < 140) || (y >= 260 && y < 280 && ((x > 62 && x < 88) || (x > 112 && x < 138))));
  const f = findFeet(body, 200, 300);
  expect(f.cut).toBe(false); expect(f.y).toBe(280); expect(f.feet).toHaveLength(2);
  expect(f.feet.map((q) => Math.round(q.x)).sort((a, b) => a - b)).toEqual([75, 125]);
  const bust = alpha(200, 300, (x, y) => y > 50 && x < 150);
  expect(findFeet(bust, 200, 300)).toMatchObject({ cut: true, feet: [] });
  expect(findCuts(bust, 200, 300)).toEqual({ left: true, right: false, top: false });
});

test('strandField：根部不动，越靠梢摆得越大，离得远的不动', () => {
  const f = strandField(400, 200, [{ points: [[50, 100], [350, 100]], radius: 30, amp: 10 }]), at = (x: number, y: number) => { const k = (Math.floor(y / 4) * f.w + Math.floor(x / 4)) * 4; return Math.hypot(f.data[k]!, f.data[k + 1]!, f.data[k + 2]!, f.data[k + 3]!); };
  expect(at(52, 100)).toBeLessThan(0.3); expect(at(340, 100)).toBeGreaterThan(5); expect(at(340, 100)).toBeGreaterThan(at(200, 100)); expect(at(200, 180)).toBe(0);
});
