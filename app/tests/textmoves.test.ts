// 成品动法的测试（真字体、假画布）：每种动法进来之前看不见、走完就是定稿，形变连续、换字低频。bun test tests/textmoves.test.ts
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { ctx, FakePath, inFont, install, uninstall } from './textdom';
import { TextBlock, type GlyphState, type TextAnimator } from '../src/engine/textanim';
import { burn, creep, cross, cut, drop, flick, idle, lens, life, pop, scatter, slam, step, stretch, sung, swap, type, untype, type EnterOpts, type MoveOpts } from '../src/engine/textmoves';
import { GOTHIC, mix } from '../src/engine/glyphs';

beforeAll(install);
afterAll(uninstall);

const near = (a: number, b: number, eps = 1e-3) => expect(Math.abs(a - b)).toBeLessThan(eps);
const EN = () => new TextBlock('Resonance', { family: 'InterTight@420', size: 100, align: 'center', fonts: mix('33w4g2443') });
const ZH = () => new TextBlock('余波仍在回响', { family: 'NotoSerifSC-400', size: 100, align: 'center', fonts: mix('cckcCh') });
const ENTER: Record<string, (o: EnterOpts) => TextAnimator[]> = { scatter, step, type, slam, cross, flick, swap, pop };
const EXIT: Record<string, (o: MoveOpts) => TextAnimator[]> = { cut, stretch, untype, drop, burn };
const word = (S: GlyphState[]) => S.map((s) => s.ch).join('');
const seen = (S: GlyphState[]) => S.filter((s) => s.alpha > 0.07).length;

/** 和定稿比，每个字差多少（位移、缩放、透明度、字、空心、颜色）。 */
function same(a: GlyphState[], b: GlyphState[]) {
  a.forEach((s, i) => {
    const q = b[i]!;
    expect(s.ch).toBe(q.ch); expect(s.face).toBe(q.face); expect(s.hollow).toBe(q.hollow); expect(s.fill).toBe(q.fill);
    for (const k of ['x', 'dx', 'dy', 'sx', 'sy', 'rot', 'alpha'] as const) near(s[k], q[k], 1e-4);
  });
}

test('进场：到点之前看不见，走完就是定稿；换种子、调幅度也一样', () => {
  for (const [name, move] of Object.entries(ENTER)) for (const b of [EN(), ZH()]) for (const o of [{}, { seed: 5, amp: 2 }, { slide: [80, 0] as const, ink: ['#800000', 0.1] as const }]) {
    const a = move({ at: 1, ...o }), rest = b.states(0);
    expect(b.states(0.99, a).every((s) => s.alpha === 0)).toBe(true);
    expect(name && b.states(1.0, a).length).toBe(rest.length);
    same(b.states(2.6, a, { fill: '#ffffff' }).map((s) => ({ ...s, fill: '#ffffff' })), rest);
    expect(new Set(b.states(2.6, a).map((s) => s.fill)).size).toBe(1);
  }
});

test('离场：开始之前是定稿，走完看不见', () => {
  for (const move of Object.values(EXIT)) for (const b of [EN(), ZH()]) {
    const a = move({ at: 1 });
    same(b.states(0.99, a).map((s) => ({ ...s, fill: '#ffffff' })), b.states(0));
    expect(b.states(1.6, a).every((s) => s.alpha === 0)).toBe(true);
  }
});

test('第一帧就是满的：散开、换位、砸下来的字一出来就全在、全亮', () => {
  for (const move of [scatter, cross, slam, pop]) for (const b of [EN(), ZH()]) for (let seed = 0; seed < 5; seed++) expect(b.states(1, move({ at: 1, seed })).every((s) => s.alpha === 1)).toBe(true);
});

test('dur 给 0 也不出怪数：进场马上就是定稿，离场马上就没', () => {
  for (const move of Object.values(ENTER)) { const S = EN().states(1.1, move({ at: 1, dur: 0 })); for (const s of S) for (const k of ['x', 'dx', 'dy', 'sx', 'sy', 'alpha'] as const) expect(Number.isFinite(s[k])).toBe(true); }
  for (const move of Object.values(EXIT)) expect(EN().states(1.05, move({ at: 1, dur: 0 })).every((s) => s.alpha === 0)).toBe(true);
  expect(EN().states(1, cut({ at: 1 })).every((s) => s.alpha === 0)).toBe(true);          // 直接没：到点那一帧就已经没了
});

test('形变连续：位移和拉伸没有跳（slam 的落下是有意的一跳）', () => {
  const b = EN(), h = 1 / 2400;
  for (const move of [scatter, step, cross, stretch]) for (const w of [b, ZH()]) {
    const a = move({ at: 0, amp: 1.5 });
    let prev = w.states(0, a);
    for (let t = h; t < 1.2; t += h) {
      const now = w.states(t, a);
      now.forEach((s, i) => {
        const p = prev[i]!;
        if (s.alpha === 0 && p.alpha > 0) return;                                   // 走完那一刻直接没
        for (const k of ['dx', 'dy'] as const) expect(Math.abs(s[k] - p[k])).toBeLessThan(6);
        for (const k of ['sx', 'sy'] as const) expect(Math.abs(s[k] - p[k])).toBeLessThan(0.12);
      });
      prev = now;
    }
  }
}, 60000);                                   // 每 1/2400 秒查一次，算得多；电脑同时在渲染时要十来秒

test('换字低频：字母一步步往回数、中途不回头，差一位的那一步停得最久', () => {
  const b = new TextBlock('mesmerizing', { family: 'InterTight@420', size: 100 });
  let long = 0, all = 0;
  for (const move of [scatter, step]) for (let seed = 0; seed < 6; seed++) {
    const a = move({ at: 0, seed }), T = Array.from({ length: 90 }, (_, k) => word(b.states(k / 60, a)));
    for (let i = 0; i < b.text.length; i++) {
      const code = (s: string) => { const d = (s.charCodeAt(i) - b.text.charCodeAt(i) + 26) % 26; return d > 13 ? 26 - d : d; };
      const off = T.map(code);
      for (let k = 1; k < off.length; k++) { expect(off[k]!).toBeLessThanOrEqual(off[k - 1]!); expect(off[k - 1]! - off[k]!).toBeLessThanOrEqual(1); }
      expect(off[89]).toBe(0); expect(off[0]!).toBeLessThanOrEqual(4);
      const on = T.map((_, k) => b.states(k / 60, a)[i]!.alpha > 0), stay = (n: number) => off.filter((v, k) => v === n && on[k]).length;      // step 的字没露出来时不算
      if (stay(2) > 1) { all++; if (stay(1) >= stay(2)) long++; }
    }
  }
  expect(all).toBeGreaterThan(50);
  expect(long / all).toBeGreaterThan(0.95);
});

test('字母落定的先后和位置收拢的先后不是一回事；中文走的每个字都在字体里', () => {
  const b = EN(), a = scatter({ at: 0 }), landed = (f: (s: GlyphState) => boolean) => b.layout.glyphs.map((g) => { let k = 60; while (k > 0 && f(b.states(k / 60, a)[g.i]!)) k--; return k; });
  const place = landed((s) => Math.abs(s.dx) + Math.abs(s.dy) < 0.5), letter = landed((s) => s.ch === s.g.ch);
  expect([...place].sort((p, q) => p - q)).toEqual(place);                          // 位置从左到右
  expect([...letter].sort((p, q) => p - q)).not.toEqual(letter);
  const z = ZH();
  for (const move of [scatter, step, slam]) for (let k = 0; k < 60; k++) for (const s of z.states(k / 60, move({ at: 0 }))) expect(inFont(s.face as string, s.ch)).toBe(true);
});

test('scatter 不重排（词的轮廓站得住），step 会重排（行宽跟着呼吸）', () => {
  const b = EN(), xs = (a: TextAnimator[], t: number) => b.states(t, a).map((s) => s.x - s.w / 2), rest = b.states(0).map((s) => s.x - s.w / 2);
  xs(scatter({ at: 0 }), 0.2).forEach((x, i) => near(x, rest[i]!, 1e-3));
  expect(xs(scatter({ at: 0, reflow: true }), 0.1).some((x, i) => Math.abs(x - rest[i]!) > 2)).toBe(true);
  expect(xs(step({ at: 0 }), 0.3).some((x, i) => Math.abs(x - rest[i]!) > 2)).toBe(true);
});

test('type：露出的字数是 1 0 2 1 3 2 …，字母从头到尾是对的；untype 倒着来', () => {
  const b = new TextBlock('Signal', { family: 'InterTight@420', size: 100 }), n = (a: TextAnimator[]) => Array.from({ length: 14 }, (_, k) => seen(b.states(1 + (k + 0.5) / 30, a)));
  expect(n(type({ at: 1 }))).toEqual([1, 0, 2, 1, 3, 2, 4, 3, 5, 4, 6, 5, 6, 6]);
  expect(n(untype({ at: 1, dur: 0.4 })).slice(0, 6)).toEqual([5, 6, 4, 5, 3, 4]);
  for (let k = 0; k < 40; k++) expect(word(b.states(1 + k / 60, type({ at: 1 })))).toBe('Signal');
});

test('slam：先两倍多大、实心再空心，然后落到原大', () => {
  const b = EN(), a = slam({ at: 1 }), at = (u: number) => b.states(1 + u * 0.34, a);
  expect(at(0.02)[0]!.sx).toBeGreaterThan(2.2); expect(at(0.02)[0]!.hollow).toBe(0);
  expect(at(0.18)[0]!.sx).toBeGreaterThan(2.1); expect(at(0.18)[0]!.hollow).toBeGreaterThan(1);
  expect(at(0.3)[0]!.sx).toBeLessThan(1.31); expect(at(0.3)[0]!.hollow).toBe(0);
});

test('cross：字从头到尾是对的，至少有一对先换了位，最后滑过彼此', () => {
  for (const s of ['寻觅', '回响着', '余波仍在', '余波仍在回响', '每一次停顿都有回声']) for (let seed = 0; seed < 5; seed++) {
    const b = new TextBlock(s, { family: 'NotoSerifSC-400', size: 100 }), a = cross({ at: 0, seed }), S = b.states(0, a), x = S.map((q) => q.x + q.dx);
    expect(word(S)).toBe(s);
    expect(x.some((v, i) => i > 0 && v < x[i - 1]!)).toBe(true);
    // 先快后慢：头四分之一的时间走掉一半以上
    const far = (t: number) => b.states(t, a).reduce((m, q) => m + Math.hypot(q.dx, q.dy), 0);
    expect(far(0.115)).toBeLessThan(far(0) * 0.6);
  }
});

test('竖排也一样：换位顺着这一列走，散开的字往列尾推', () => {
  const b = new TextBlock('余波仍在', { family: 'NotoSerifSC-400', size: 100, vertical: true }), S = b.states(0, cross({ at: 0 })), y = S.map((s) => s.y + s.dy);
  expect(y.some((v, i) => i > 0 && v < y[i - 1]!)).toBe(true);
  const far = b.states(0, scatter({ at: 0 })).at(-1)!;
  expect(far.dy).toBeGreaterThan(100);
});

test('假名、谚文和汉字一样按整个字框算：拉伸不会像西文那么狠', () => {
  const tall = (s: string) => { const b = new TextBlock(s, { family: 'NotoSerifSC-600', size: 100 }); let m = 0; for (let seed = 0; seed < 6; seed++) for (let k = 0; k < 20; k++) for (const q of b.states(k / 60, scatter({ at: 0, seed }))) m = Math.max(m, q.sy / q.sx); return m; };
  expect(tall('ひかりのこえ')).toBeLessThan(2.6); expect(tall('余波仍在回响')).toBeLessThan(2.6); expect(tall('mesmerizing')).toBeGreaterThan(3);
});

test('swap：先一个个轮流亮，最后一个字先换个字体，再站住', () => {
  const b = new TextBlock('Signal', { family: 'InterTight@420', size: 100 }), a = swap({ at: 0, face: GOTHIC }), at = (k: number) => b.states((k + 0.5) / 30, a);
  for (let k = 0; k < 6; k++) { const on = at(k).filter((s) => s.alpha > 0); expect(on.map((s) => s.g.i)).toEqual([k]); }
  expect(at(5)[5]!.face).toBe(GOTHIC);
  expect(at(30).every((s) => s.alpha === 1 && s.face === 'InterTight@420')).toBe(true);
});

test('flick 的明暗按步走；burn 是红、暗红、灭、回闪', () => {
  const b = EN(), f = flick({ at: 0, tint: '#ff0000' }), al = (t: number) => b.states(t, f).map((s) => s.alpha);
  expect(al(0.21)).toEqual(al(0.24));
  const q = (u: number) => b.states(1 + u * 0.2, burn({ at: 1 }))[0]!;
  expect(q(0.1).fill).toBe('rgba(245,26,23,1)'); expect(q(0.4).fill).toBe('rgba(128,13,15,1)');
  expect([q(0.1), q(0.4), q(0.65), q(0.9)].map((s) => s.alpha > 0)).toEqual([true, true, false, true]);
});

test('at 给函数：每个词各有各的时刻，词里再各自从头排', () => {
  const b = new TextBlock('one two three', { family: 'InterTight@420', size: 60 }), a = type({ at: (g) => 1 + g.word });
  const n = (t: number) => b.layout.glyphs.reduce((m, g) => { if (!g.space && b.states(t, a)[g.i]!.alpha > 0) m[g.word]!++; return m; }, [0, 0, 0]);
  expect(n(0.9)).toEqual([0, 0, 0]); expect(n(1.9)).toEqual([3, 0, 0]); expect(n(2.02)).toEqual([3, 1, 0]); expect(n(3.9)).toEqual([3, 3, 5]);
});

test('sung：歌词唱到哪个词，哪个词进来；标点、连字符、中文、换行都对得上', () => {
  const words = [{ w: 'Half-lit', start: 1 }, { w: 'rooms,', start: 2 }, { w: 'don’t', start: 3 }, { w: 'wait.', start: 4 }];
  const b = new TextBlock('Half-lit rooms,\ndon’t wait.', { family: 'InterTight@420', size: 60 }), a = pop({ at: sung(words, 0.05) });
  const on = (t: number) => b.states(t, a).filter((s) => s.alpha > 0 && !s.g.space).map((s) => s.ch).join('');
  expect([0.9, 0.96, 1.96, 2.96, 3.96].map(on)).toEqual(['', 'Half-lit', 'Half-litrooms,', 'Half-litrooms,don’t', 'Half-litrooms,don’twait.']);
  const zh = new TextBlock('余波仍在 回响', { family: 'NotoSerifSC-400', size: 60 }), z = pop({ at: sung([{ w: '余波', start: 1 }, { w: '仍在', start: 2 }, { w: '回响', start: 3 }]) });
  expect([1.5, 2.5, 3.5].map((t) => zh.states(t, z).filter((s) => s.alpha > 0 && !s.g.space).length)).toEqual([2, 4, 6]);
});

test('idle：任何时候最多一个字母不对，每隔 every 秒跳一次，中文不跳', () => {
  const b = EN(), a = idle({ from: 1, every: 1 });
  let ticks = 0, was = 0;
  for (let k = 0; k < 60 * 11; k++) { const s = word(b.states(k / 60, a)), d = [...s].filter((c, i) => c !== b.text[i]).length; expect(d).toBeLessThanOrEqual(1); if (k < 60) expect(d).toBe(0); if (d && !was) ticks++; was = d; }
  expect(ticks).toBe(10);
  // 换上去的字母和原来差不多宽，不会在词里豁开一个口子
  for (let seed = 0; seed < 8; seed++) for (let k = 0; k < 60; k++) for (const s of b.states(1 + k / 8 + 0.01, idle({ from: 1, every: 0.5, seed }))) expect(Math.abs(s.w - s.g.w)).toBeLessThan(0.36 * s.g.w);
  for (let k = 0; k < 120; k++) expect(word(ZH().states(1 + k / 30, a))).toBe('余波仍在回响');
});

test('life：进场、停留、离场写在一行', () => {
  const b = EN(), a = life({ in: 'scatter', at: 1, out: 'drop', till: 3, idle: true });
  expect(b.states(0.9, a).every((s) => s.alpha === 0)).toBe(true);
  expect(b.states(2.9, a).every((s) => s.alpha === 1)).toBe(true);
  expect(b.states(3.5, a).every((s) => s.alpha === 0)).toBe(true);
});

test('creep：慢爬、猛一下、稳住', () => {
  expect(creep(0)).toBe(1); expect(creep(1)).toBe(0);
  expect(creep(0.3)).toBeGreaterThan(0.8); expect(creep(0.52)).toBeLessThan(0.4);
  for (let u = 0; u < 1; u += 0.01) expect(creep(u + 0.01)).toBeLessThanOrEqual(creep(u) + 1e-9);
});

test('lens：框外、框里各画一遍，裁掉的正好互补', () => {
  const { f, c } = ctx(), order: string[] = [];
  lens(c, { x: 10, y: 20, w: 100, h: 50 }, () => order.push('外'), () => order.push('里'));
  expect(order).toEqual(['外', '里']);
  expect(f.clips.map((k) => k.rule)).toEqual(['evenodd', undefined]);
  const inside = (p: FakePath, x: number, y: number) => p.winding(x, y) !== 0, odd = (p: FakePath, x: number, y: number) => p.subs.filter((s) => { const q = new FakePath(); q.subs = [s]; return q.winding(x, y) !== 0; }).length % 2 === 1;
  for (const [x, y] of [[50, 40], [5, 40], [200, 40], [50, 100]] as const) expect(odd(f.clips[0]!.path!, x, y)).toBe(!inside(f.clips[1]!.path!, x, y));
});
