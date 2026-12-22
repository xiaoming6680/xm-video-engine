// 文字排版、选择器、动画器的测试（真字体、假画布）：bun test tests/textanim.test.ts
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { ctx, inFont, install, uninstall } from './textdom';
import { font, glyphCommands, hasGlyph, measure, splitFace } from '../src/engine/type';
import { faceHeights } from '../src/engine/textface';
import { cascade, count, countAt, flicker, selectAmounts, settle, shiftChar, stateMatrix, TextBlock, wiggly, type TextAnimator } from '../src/engine/textanim';
import { GOTHIC, mix, PIXEL, ROUND, WIDE } from '../src/library/kit/glyphs';

beforeAll(() => install(['PressStart2P-Regular.ttf']));
afterAll(uninstall);

const near = (a: number, b: number, eps = 1e-3) => expect(Math.abs(a - b)).toBeLessThan(eps);
const word = (text = 'Signal', o = {}) => new TextBlock(text, { family: 'InterTight@420', size: 100, ...o });
const seen = (b: TextBlock, t: number, a: TextAnimator[]) => b.states(t, a).filter((s) => !s.g.space && s.alpha > 0.01).length;
const text = (b: TextBlock, t: number, a: TextAnimator[]) => b.states(t, a).map((s) => s.ch).join('');

// ---------------------------------------------------------------- 字体名和混排

test('字体名带字重：font() 写进 CSS，宽度跟着变，中文替身跟着选粗细', () => {
  expect(splitFace('Lexend@300')).toEqual(['Lexend', 300]);
  expect(splitFace('Archivo-1000-700')).toEqual(['Archivo-1000-700', null]);
  expect(font('InterTight@650', 40)).toBe('650 40px "InterTight", "NotoSansSC-700"');
  expect(font('Lexend@300', 40)).toBe('300 40px "Lexend", "NotoSansSC-300"');
  expect(font('Archivo-1000-700', 40)).toBe('40px "Archivo-1000-700", "NotoSansSC-700"');
  expect(measure('Signal', 'InterTight@800', 100)).toBeGreaterThan(measure('Signal', 'InterTight@300', 100) + 5);
});

test('轮廓按画出来的字重取形：粗的笔画比细的宽', () => {
  const stem = (w: number) => { const x = glyphCommands(`InterTight@${w}`, 'l', 1000)!.flatMap((c) => ('x' in c ? [c.x] : [])); return Math.max(...x) - Math.min(...x); };
  expect(stem(200)).toBeLessThan(stem(400)); expect(stem(800)).toBeGreaterThan(stem(400) * 1.5);
  expect(glyphCommands('NotSetUp', 'l', 1000)).toBeNull();
});

test('轮廓读不了的字体：提醒一次，当成查不了，不让整个画面崩', () => {
  const warn = console.warn, said: string[] = [];
  console.warn = (m: string) => { said.push(String(m)); };
  try { expect(hasGlyph('PressStart2P', 'a')).toBeNull(); expect(glyphCommands('PressStart2P', 'a', 100)).toBeNull(); } finally { console.warn = warn; }
  expect(said.length).toBe(1); expect(said[0]).toContain('PressStart2P');
});

test('一个词混几种字体：小写按 x 高对齐，全大写按大写高对齐，汉字不缩放', () => {
  const base = faceHeights('InterTight@420'), fonts = (i: number) => ['InterTight@420', 'PlayfairItalic@430', 'PirataOne', 'Lexend@300'][i % 4]!;
  for (const s of word('rhythm', { fonts }).states(0)) near((s.size * faceHeights(s.face as string).x) / (100 * base.x), 1, 0.005);
  for (const s of word('SIGNAL', { fonts }).states(0)) near((s.size * faceHeights(s.face as string).cap) / (100 * base.cap), 1, 0.005);
  const zh = word('余波仍在', { family: 'NotoSerifSC-400', fonts: mix('ckhC') }).states(0);
  expect(zh.map((s) => s.size)).toEqual([100, 100, 100, 100]);
  expect(zh.map((s) => s.face)).toEqual(['NotoSerifSC-400', 'FusionPixel', 'NotoSansSC-700', 'NotoSerifSC-600']);
});

test('挑中的字体没有这个字就用整行的；代号不够长重复最后一个', () => {
  const b = word('Qa你', { fonts: () => GOTHIC }).layout.glyphs;
  expect(b.map((g) => g.face)).toEqual(['InterTight@420', GOTHIC, 'InterTight@420']);
  expect(word('Signal', { fonts: mix('33g') }).layout.glyphs.map((g) => (typeof g.face === 'string' ? g.face : g.face.name))).toEqual(['InterTight@380', 'InterTight@380', 'gothic', 'gothic', 'gothic', 'gothic']);
  // 同一款字体连着排和不混排时一样宽（字偶距还在）
  near(word('Signal', { fonts: () => 'InterTight@420' }).layout.width, word('Signal').layout.width, 1e-6);
});

test('整行宽度：有能伸缩的字就伸它，没有就整行缩放', () => {
  const row = (width?: number) => word('Resonance', { fonts: mix('33w3'), width }).layout, plain = row(), wide = row(plain.width + 60);
  near(wide.width, plain.width + 60, 0.01);
  expect(wide.glyphs[2]!.w - plain.glyphs[2]!.w).toBeCloseTo(60, 3);
  expect(wide.glyphs[0]!.size).toBe(plain.glyphs[0]!.size);
  // 伸到头还不够：剩下的整行缩放
  near(row(900).width, 900, 0.01);
  expect(row(900).glyphs[2]!.stretch).toBe(13);
  expect(row(900).glyphs[0]!.size).toBeGreaterThan(plain.glyphs[0]!.size);
  const scaled = word('Signal', { width: 500 }).layout;
  near(scaled.width, 500, 0.01);
  near(scaled.glyphs[0]!.size, (100 * 500) / word('Signal').layout.width, 0.01);
});

test('代码画的字形：字母齐全、有面积，拉宽字的步进宽对伸长是线性的', () => {
  for (const [face, set] of [[WIDE, 'abcdefghijklmnopqrstuvwxyz'], [PIXEL, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789&?!'], [GOTHIC, 'abcdefghijklmnopqrstuvwxyzABCDFLPRSVW'], [ROUND, 'EeSsho']] as const) {
    for (const ch of set) {
      expect(face.has(ch)).toBe(true);
      const p = face.path(ch, 6), y = p.flatMap((c) => (c.type === 'Z' ? [] : [c.y]));
      expect(face.advance(ch, 6)).toBeGreaterThan(0.2);
      expect(Math.max(...y) - Math.min(...y)).toBeGreaterThan(0.7);
      expect(Math.max(...y)).toBeLessThan(0.6);       // 下伸部不会掉太远
    }
  }
  const a = WIDE.advance('e', 5), b = WIDE.advance('e', 6), c = WIDE.advance('e', 9);
  near(c - b, 3 * (b - a), 1e-9);
});

// ---------------------------------------------------------------- 换字

test('字母绕圈，大小写和数字各走各的', () => {
  expect(shiftChar('a', 1)).toBe('b');
  expect(shiftChar('z', 1)).toBe('a');
  expect(shiftChar('A', -1)).toBe('Z');
  expect(shiftChar('9', 2)).toBe('1');
  expect(shiftChar('-', 3)).toBe('-');
});

test('中文走相邻编码，偏旁多半相同，而且只落在字体里有的字上', () => {
  expect(shiftChar('神', 1)).toBe('祟');            // 不看字体时就是下一个编码
  for (const face of ['NotoSansSC-700', 'FusionPixel', 'InterTight@420']) {
    const has = (c: string) => inFont(face, c);
    for (const ch of '神经余波仍在回响信号迟到的一龥') for (const n of [-6, -3, -1, 1, 2, 6]) {
      const got = shiftChar(ch, n, has);
      expect(got).not.toBe(ch);
      expect(has(got)).toBe(true);
      expect(Math.abs(got.codePointAt(0)! - ch.codePointAt(0)!)).toBeLessThan(80);
    }
  }
  // 礻（示字旁）在编码里连成一片：神字前后三个字里，字体有的也都是示字旁
  for (const n of [-3, -2, -1, 1, 2, 3]) { const cp = shiftChar('神', n, (c) => inFont('NotoSansSC-700', c)).codePointAt(0)!; expect(cp).toBeGreaterThanOrEqual(0x793a); expect(cp).toBeLessThanOrEqual(0x79b8); }
});

test('动画器里换中文字，落到的字也都在字体里', () => {
  const b = word('余波仍在回响', { family: 'NotoSerifSC-400', fonts: mix('ckhC') });
  for (let n = -12; n <= 12; n++) for (const s of b.states(0, [{ charOffset: n }])) expect(inFont(s.face as string, s.ch)).toBe(true);
});

test('换字以后整行按新字宽重排，居中的行两边一起动；reflow: false 字格不动', () => {
  const one: TextAnimator = { select: (g) => (g.char === 1 ? 1 : 0), charOffset: 14 };      // i → w
  for (const align of ['left', 'center', 'right'] as const) {
    const b = word('Signal', { align }), a = b.states(0), z = b.states(0, [one]), d = z[1]!.w - a[1]!.w, fix = align === 'left' ? 0 : align === 'center' ? d / 2 : d;
    expect(z[1]!.ch).toBe('w');
    expect(d).toBeGreaterThan(20);
    near(z[0]!.x, a[0]!.x - fix, 1e-3);
    for (const i of [2, 3, 4, 5]) near(z[i]!.x, a[i]!.x + d - fix, 1e-3);
    near(z[1]!.x - z[1]!.w / 2, a[1]!.x - a[1]!.w / 2 - fix, 1e-3);                          // 换的字还是从原来的左边起笔
  }
  const b = word('Signal'), a = b.states(0), z = b.states(0, [{ ...one, reflow: false }]);
  for (const i of [0, 2, 3, 4, 5]) near(z[i]!.x, a[i]!.x, 1e-6);
  near(z[1]!.x - z[1]!.w / 2, a[1]!.x - a[1]!.w / 2, 1e-3);
});

test('后面的动画器没换到的字，不影响前面动画器的重排', () => {
  const b = word('Signal'), one: TextAnimator = { select: (g) => (g.char === 1 ? 1 : 0), charOffset: 14 }, still: TextAnimator = { charOffset: 0, reflow: false };
  const a = b.states(0, [one]), z = b.states(0, [one, still]);
  z.forEach((s, i) => near(s.x, a[i]!.x, 1e-6));
});

test('代码画的字形换字时只走这套字形里有的字母，拉宽的位置一直是拉宽的', () => {
  const b = word('beam', { fonts: mix('gwwg'), width: 700 });
  for (let n = -30; n <= 30; n++) for (const s of b.states(0, [{ charOffset: n }])) {
    expect(typeof s.face === 'string' ? s.face : s.face.name).toBe(s.g.i === 0 || s.g.i === 3 ? 'gothic' : 'wide');
    if (s.g.stretch) expect(WIDE.stretchy!(s.ch)).toBe(true);
  }
  expect(shiftChar('a', 1, (c) => 'aeiou'.includes(c))).toBe('e');
  expect(shiftChar('a', -1, (c) => 'aeiou'.includes(c))).toBe('u');
});

test('hold：一步之内字母不变，别的动画器照样每帧都在动', () => {
  const b = word('Signal'), a: TextAnimator[] = [{ hold: 10, charOffset: (_g, _L, t) => Math.round(t * 60) }, { position: (_g, _L, t) => [t * 100, 0] }];
  const at = (k: number) => { const s = b.states(k / 60, a); return [s.map((q) => q.ch).join(''), s[0]!.dx] as const; };
  for (let k = 0; k < 24; k++) {
    const [w0, x0] = at(k), [w1, x1] = at(k + 1);
    expect(x1).toBeGreaterThan(x0);
    expect(w0 === w1).toBe(Math.floor(k / 6) === Math.floor((k + 1) / 6));                     // 每秒 10 步 = 6 帧一步
  }
  // 从指定的时刻数步子
  const from: TextAnimator[] = [{ hold: [10, 0.05], charOffset: (_g, _L, t) => Math.round((t - 0.05) * 10) }];
  expect([0.05, 0.14, 0.16, 0.24, 0.26].map((t) => text(b, t, from)[0])).toEqual(['S', 'S', 'T', 'T', 'U']);
});

// ---------------------------------------------------------------- 描边和空心

test('只在动画器里写描边也画得出来', () => {
  const b = word('Signal'), sel = (g: { char: number }) => (g.char < 3 ? 1 : 0);
  const s = b.states(0, [{ select: sel, stroke: '#ff0000' }]);
  expect(s.slice(0, 3).every((q) => q.stroke === 'rgba(255,0,0,1)' && q.strokeWidth >= 1)).toBe(true);
  expect(s.slice(3).every((q) => q.strokeWidth === 0)).toBe(true);
  const { f, c } = ctx();
  b.draw(c, 0, 0, 0, [{ select: sel, stroke: '#ff0000', strokeWidth: 4 }]);
  expect(f.calls.filter((k) => k.op === 'strokeText').length).toBe(3);
  expect(f.calls.find((k) => k.op === 'strokeText')!.lineWidth).toBe(4);
  // 有底色时照旧在两个颜色之间混
  const mid = b.states(0, [{ select: () => 0.5, stroke: '#ffffff' }], { stroke: '#000000', strokeWidth: 2 })[0]!;
  expect(mid.stroke).toMatch(/^rgba\(18[78],18[78],18[78],1\)$/);
});

test('空心是切换，不是渐变；线宽不跟着拉伸变粗', () => {
  const b = word('Signal');
  for (const [k, w] of [[0.1, 0], [0.49, 0], [0.5, 3], [1, 3]] as const) expect(b.states(0, [{ select: () => k, hollow: 3 }]).every((s) => s.hollow === w)).toBe(true);
  const { f, c } = ctx();
  b.draw(c, 50, 60, 0, [{ scale: [1, 4] }], { hollow: 2 });
  const strokes = f.calls.filter((k) => k.op === 'stroke');
  expect(strokes.length).toBe(6);
  for (const s of strokes) { expect(s.lineWidth).toBe(2); expect(s.m).toEqual([1, 0, 0, 1, 50, 60]); }       // 拉伸已经算进轮廓里，画布上没有缩放
  expect(f.calls.some((k) => k.op === 'fillText')).toBe(false);
});

// ---------------------------------------------------------------- 选择器

test('count：露出的字数是 1 0 2 1 3 2 …，打完就全在；out 倒着删；dur 一步出几个', () => {
  expect(Array.from({ length: 10 }, (_, k) => countAt(k))).toEqual([1, 0, 2, 1, 3, 2, 4, 3, 5, 4]);
  const b = word('Signal'), show = (k: number, o = {}) => seen(b, 1 + (k + 0.5) / 20, [{ select: count({ t0: 1, rate: 20, ...o }), opacity: 0 }]);
  expect([-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((k) => show(k))).toEqual([0, 1, 0, 2, 1, 3, 2, 4, 3, 5, 4, 6, 5, 6, 6]);
  expect([-1, 0, 1, 2, 3, 4].map((k) => show(k, { out: true }))).toEqual([6, 5, 6, 4, 5, 3]);
  expect([0, 1, 2, 5].map((k) => show(k, { back: false }))).toEqual([1, 2, 3, 6]);
  expect(show(6, { dur: 0.3 })).toBe(6);
  expect(text(b, 1.13, [{ select: count({ t0: 1 }), opacity: 0 }])).toBe('Signal');            // 只管露不露，不换字
});

test('settle：一起出发、各自落定，最后一个正好在 dur；换字的先后和位置无关', () => {
  const L = word('Resonance').layout, end = (o = {}) => L.glyphs.map((g) => { let t = 0; while (selectAmounts(settle({ t0: 0, dur: 1, seed: 3, ...o }), L, t)[g.i]! > 1e-6) t += 0.005; return t; });
  const rnd = end(), order = end({ from: 'start' });
  near(Math.max(...rnd), 1, 0.01); near(Math.min(...rnd), 0.3, 0.01);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect([...rnd].sort((a, b) => a - b)).not.toEqual(rnd);
  expect(selectAmounts(settle({ t0: 0, dur: 1 }), L, 0).every((v) => v === 1)).toBe(true);
  expect(selectAmounts(settle({ t0: 0, dur: 1, out: true }), L, 1).every((v) => v === 1)).toBe(true);
});

test('flicker：同一步里不变，越来越稳，最后全亮', () => {
  const L = word('Resonance').layout, f = flicker({ t0: 0, dur: 1, rate: 20, seed: 2 }), at = (t: number) => Array.from(selectAmounts(f, L, t));
  expect(at(0.101)).toEqual(at(0.149));
  expect(at(0.101)).not.toEqual(at(0.151));
  const dark = (a: number, b: number) => { let n = 0; for (let k = a; k < b; k++) n += at(k / 20 + 0.01).reduce((s, v) => s + v, 0); return n / (b - a); };
  expect(dark(0, 5)).toBeGreaterThan(dark(14, 19) * 2);
  expect(at(1).every((v) => v === 0)).toBe(true);
  expect(Array.from(selectAmounts(flicker({ t0: 0, level: 0.4 }), L, 30.01)).some((v) => v > 0.5)).toBe(true);     // 一直闪
});

// ---------------------------------------------------------------- 不动点

test('group / anchor：整块放大时，不动点上的东西不动', () => {
  const b = word('Signal', { align: 'center' }), L = b.layout, X = L.left + 0.25 * L.width, Y = -0.4 * 100;
  for (const s of b.states(0, [{ group: 'all', anchor: [0.25, 0.4], scale: 2.5, rotation: 0.3 }])) {
    const [a, bb, cc, d, e, f] = stateMatrix(s);
    near(a * X + cc * Y + e, X, 1e-2); near(bb * X + d * Y + f, Y, 1e-2);
  }
  // 竖排、字距撑开以后，每个字还是绕自己的脚
  const col = new TextBlock('余波仍', { family: 'NotoSerifSC-400', size: 100, vertical: true });
  for (const s of col.states(0, [{ tracking: 40 }, { anchor: [0.5, 0], scale: [1, 2] }])) { const m = stateMatrix(s); near(m[3] * s.y + m[5], s.y, 1e-3); near(m[0] * s.x + m[4], s.x, 1e-3); }
  // 逐字：只拉长、脚不离地
  for (const s of b.states(0, [{ anchor: [0.5, 0], scale: (g) => [1, 1 + g.char] }])) { const m = stateMatrix(s); near(m[3] * 0 + m[5], 0, 1e-3); near(m[3], 1 + s.g.char, 1e-6); }
});

test('逐字给属性：每个字的值不一样，选中量照样乘上去', () => {
  const s = word('Signal').states(0, [{ select: cascade({ t0: -0.5, dur: 1, each: 0, ease: (u) => u }), position: (g) => [g.char * 10, 0], opacity: (g) => (g.char % 2 ? 0 : 1) }]);
  s.forEach((q, i) => { near(q.dx, i * 5, 1e-3); near(q.alpha, i % 2 ? 0.5 : 1, 1e-6); });
  expect(new Set(word('Signal').states(0.3, [{ select: wiggly({ seed: 1 }), position: [0, 50] }]).map((q) => q.dy)).size).toBe(6);
});

test('box：第几个字到第几个字的外框', () => {
  const b = word('one two', { align: 'center', valign: 'middle' }), L = b.layout, r = b.box(4, 7, 10);
  near(r.x, L.glyphs[4]!.x - 10, 1e-6); near(r.x + r.w, L.glyphs[6]!.x + L.glyphs[6]!.w + 10, 1e-6);
  near(r.y + r.h, L.glyphs[4]!.y + 10, 1e-6);
  expect(b.box(3, 4)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  // 竖排：框住第二个字的那一格，字顶到基线
  const v = word('余波仍', { family: 'NotoSerifSC-400', vertical: true }), q = v.box(1, 2), g = v.layout.glyphs[1]!;
  near(q.y + q.h, g.y, 1e-6); expect(q.h).toBeGreaterThan(70); expect(q.h).toBeLessThan(100); near(q.w, 100, 1e-6);
});

test('空字、只有空格、末尾换行都不出错', () => {
  for (const s of ['', '   ', 'a\n', '\n\nb', '👨‍👩‍👧 ok']) { const b = word(s, { fonts: mix('3wg'), width: 300 }), S = b.states(0.1, [{ select: settle({ t0: 0 }), charOffset: 2, position: [1, 1], tracking: 5 }]); expect(S.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))).toBe(true); }
  expect(word('👨‍👩‍👧').layout.count.char).toBe(1);
});
