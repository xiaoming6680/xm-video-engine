// 文字的成品动法：一行一个，返回一组文字动画器（engine/textanim.ts），直接交给 TextBlock.draw。
// 每种什么时候用、什么时候别用、为什么这么动：docs/文字动法.md。示例 ?textanim。
//
//   word.draw(c, x, y, t, scatter({ at: 1.2 }), { fill: '#fff' });
//   word.draw(c, x, y, t, [...type({ at: 1 }), ...idle({ from: 1.8 }), ...untype({ at: 3 })]);
//   word.draw(c, x, y, t, life({ in: 'scatter', at: 1.2, out: 'drop', till: 3, idle: true }));      // 进场 + 停留 + 离场
//   text.draw(c, x, y, t, scatter({ at: sung(lyrics.lines[3].words) }));                             // 歌词：唱到哪个词，哪个词进来
//
// 进场（at 之前看不见）
//   scatter  字散开、有的被拉得很长、上下错位，从左到右依次收拢；字母各走各的，沿字母表一步步退回来
//   step     一个个冒出来，每个字生下来就偏了几位，边数边退回正确的字
//   type     进二退一地打出来：1 0 2 1 3 2 …，字母不换
//   slam     先以两倍多的个头砸满（实心，再空心），然后一下落到原大
//   cross    字一开始就是对的，只是相邻的先换了位、上下错落，再滑过彼此站好。中文短句首选
//   flick    每个字各闪各的，越来越稳
//   swap     先一个字一个字地轮流亮，再进二退一地站住
//   pop      直接到
// 停留  idle：偶尔有一个字母跳一下再跳回来
// 离场（at 是开始走的时刻，走完就看不见）
//   cut 直接没 | stretch 拉长飞散 | untype 倒着删 | drop 各掉各的 | burn 变红、灭一下、回闪一下
// 镜片框  lens(c, 框, 框外画什么, 框里画什么)：同一个词框外实心、框里空心或换色，两边的字天然对齐
//
// 参数统一：at 从哪一刻开始（秒，或逐词给函数）；dur 几秒走完（不写按字数算）；amp 乱的幅度（1 标准，0.5 收敛，2 夸张）；
//   seed 换一种乱法（不写时每段文字自己就不一样）；rate 打字、明灭每秒几步。
// 进场都还能加：slide 整行从旁边滑回来 [dx, dy] px（先慢爬、猛一下、再稳住）；ink [颜色, 几秒] 先是这个颜色再跳成本来的颜色；
//   reflow 换字时行宽要不要跟着变（scatter 默认不变，词的轮廓站得住；step、slam 默认变）。
import { clamp, hash, noise1 } from './util';
import { autoDur, countAt, flickerAt, landAt, shiftChar, type Face, type TextAnimator, type TGlyph, type TLayout } from './textanim';
import { advance, CJK, faceHas } from './textface';

export interface MoveOpts {
  /** 从哪一刻开始（秒）。给函数就逐词算：(g) => 这个词的时刻，g 是词的第一个字。 */
  at: number | ((g: TGlyph, L: TLayout) => number);
  dur?: number;
  amp?: number;
  seed?: number;
  rate?: number;
}
export interface EnterOpts extends MoveOpts {
  slide?: readonly [number, number];
  ink?: readonly [color: string, secs?: number];
  reflow?: boolean;
}

/** 连续的动画每帧都在动；换字、明灭这类「跳」的用它对齐到帧，一帧里只有一个样子（开了运动模糊也不会糊成两个字）。 */
const FRAME = 60;

/** 一个字在这个动法里的位置：第 i 个（共 n 个）、起始时刻、时长、随机种子、同组的字。 */
interface Span { i: number; n: number; at: number; dur: number; seed: number; peers: TGlyph[] }

/**
 * 歌词按唱到的时间逐词进场：把一行的逐词时间（lyrics.lines[n].words）变成 at 要的函数。text 里的空格、换行随意，
 * 词按顺序对上去；对不上的字跟着前一个词。lead 提前几秒进（字先到、声音后到更利落，0.03–0.08）。
 */
export function sung(words: readonly { w: string; start: number }[], lead = 0): (g: TGlyph, L: TLayout) => number {
  const seen = new WeakMap<TLayout, number[]>();
  return (g, L) => {
    let S = seen.get(L);
    if (!S) {
      const ink = L.glyphs.filter((q) => !q.space), text = ink.map((q) => q.ch).join(''), end: number[] = [];
      ink.forEach((q, i) => end.push((end[i - 1] ?? 0) + q.ch.length));          // 每个字在 text 里到第几个字符为止
      S = [];
      let i = 0, pos = 0, t = words[0]?.start ?? 0;
      const fill = (to: number) => { for (; i < ink.length && end[i]! <= to; i++) S![ink[i]!.i] = t - lead; };
      for (const w of words) {
        const token = w.w.replace(/\s+/g, ''), k = token ? text.indexOf(token, pos) : -1;
        if (k < 0) continue;
        fill(k);
        t = w.start;
        pos = k + token.length;
      }
      fill(text.length);
      seen.set(L, S);
    }
    return S[g.i] ?? 0;
  };
}

const textSeed = (s: string) => { let h = 7; for (const ch of s) h = (Math.imul(h, 31) + ch.codePointAt(0)!) | 0; return (h >>> 0) % 9973; };

/** 给每个字排好时间。at 是一个数：整段算一组；at 是函数：每个词算一组。只在排版变了时重算。 */
function planner(o: MoveOpts, auto: (n: number) => number): (g: TGlyph, L: TLayout) => Span {
  const seen = new WeakMap<TLayout, Span[]>();
  return (g, L) => {
    let S = seen.get(L);
    if (!S) {
      const each = typeof o.at === 'function', groups = new Map<number, TGlyph[]>(), base = textSeed(L.text) + (o.seed ?? 0) * 7919;
      for (const q of L.glyphs) {
        if (q.space) continue;
        const k = each ? q.word : 0, peers = groups.get(k);
        if (peers) peers.push(q); else groups.set(k, [q]);
      }
      S = [];
      for (const [k, peers] of groups) {
        const at = typeof o.at === 'function' ? o.at(peers[0]!, L) : o.at, n = peers.length, dur = Math.max(1e-3, o.dur ?? auto(n));
        peers.forEach((q, i) => { S![q.i] = { i, n, at, dur, seed: base + k * 101, peers }; });
      }
      seen.set(L, S);
    }
    return S[g.i]!;
  };
}
type Plan = ReturnType<typeof planner>;

/** 0–1 的随机数：同一个字、同一个用途永远一样。 */
const rnd = (s: Span, ...k: number[]) => hash(s.seed, s.i, ...k);
/** 平滑的噪声 0–1：每走 1 换一个新数，中间连续。 */
const wob = (x: number, s: Span, k: number) => 0.5 + 0.5 * noise1(x, s.seed * 13 + s.i * 7 + k);
/** 这个字有多大（px）：西文按 x 高，汉字、假名、谚文按字号，位移都拿它当单位。 */
const unit = (g: TGlyph, L: TLayout) => L.style.size * (CJK.test(g.ch) ? 1 : 0.53);
const stepOf = (t: number, s: Span, rate: number) => Math.floor((t - s.at) * rate + 1e-6);

/** 整行滑回来的曲线（1 → 0）：先慢慢爬一小段，猛地一下过去大半，再稳稳停住。 */
export function creep(u: number): number {
  if (u <= 0) return 1;
  if (u >= 1) return 0;
  return u < 0.42 ? 1 - 0.24 * (u / 0.42) ** 1.4 : 0.76 * Math.exp(-8.8 * (u - 0.42)) * (1 - ((u - 0.42) / 0.58) ** 4);
}

/** 进场共用的几件：没到时候看不见、整行滑进来、先是墨色再跳成本色。 */
function entrance(o: EnterOpts, plan: Plan): TextAnimator[] {
  const out: TextAnimator[] = [{ hold: FRAME, select: (g, L, t) => (t < plan(g, L).at - 1e-6 ? 1 : 0), opacity: 0 }];
  if (o.slide) {
    const [x, y] = o.slide;
    out.push({ position: (g, L, t) => { const s = plan(g, L), e = creep((t - s.at) / Math.max(0.3, s.dur)); return [x * e, y * e]; } });
  }
  if (o.ink) out.push({ hold: FRAME, select: (g, L, t) => (t < plan(g, L).at + (o.ink![1] ?? 0.13) - 1e-6 ? 1 : 0), fill: o.ink[0] });
  return out;
}

/**
 * 字母沿字母表一步步退回来：差几位、从哪边来是随机的，落定的时刻由 stop 给（0–1，占整段时长的几成）。
 * 差的位数按减速曲线走，所以头几步快，最后差一位的那一步停得最久，眼睛刚好来得及看出“差一点”。
 */
function walk(plan: Plan, stop: (s: Span) => readonly [from: number, to: number], reflow: boolean): TextAnimator {
  return {
    hold: FRAME, reflow,
    charOffset: (g, L, t) => {
      const s = plan(g, L), [a, b] = stop(s), y = 1 - clamp((t - s.at - a * s.dur) / Math.max(1e-6, (b - a) * s.dur));
      if (y <= 0) return 0;
      const steps = 1 + Math.floor(rnd(s, 1) * 4), jump = CJK.test(g.ch) ? 1 + (s.i % 2) : 1;
      return Math.ceil(steps * y ** 1.7 - 1e-6) * jump * (rnd(s, 2) < 0.78 ? 1 : -1);
    },
  };
}

// ---------------------------------------------------------------- 进场

/** 散开、拉长、错位，从左到右依次收拢；字母落定的先后是随机的，和位置的先后分开。 */
export function scatter(o: EnterOpts): TextAnimator[] {
  const amp = o.amp ?? 1, plan = planner(o, (n) => autoDur(n, 0.055, 0.36, 0.8));
  /** 还有多乱（1 → 0）、离收拢还有几秒。 */
  const mess = (s: Span, t: number): [number, number] => { const left = s.at + s.dur * (0.12 + 0.76 * (s.i + 1) / s.n) - t; return [clamp(left / Math.min(0.24, s.dur * 0.5)) ** 1.35, Math.max(0, left)]; };
  const beat = (s: Span, t: number) => (t - s.at) * 11 + s.i * 0.41;
  return [...entrance(o, plan), {
    position: (g, L, t) => {
      const s = plan(g, L), [e, left] = mess(s, t), u = unit(g, L) * amp, f = beat(s, t), h = CJK.test(g.ch);
      if (!left) return [0, 0];
      // 沿着行往行尾推开、横着这一行上下错开；竖排时两个方向对调
      const along = u * (0.17 * (left * 24) ** 0.85 + e * (wob(f * 0.8, s, 5) - 0.4) * 1.1), across = u * e * (wob(f * 0.7, s, 3) - 0.5) * (h ? 2.2 : 1.6);
      return L.style.vertical ? [across, along] : [along, across];
    },
    scale: (g, L, t) => {
      const s = plan(g, L), [e] = mess(s, t), h = CJK.test(g.ch), big = h ? 1 + e * 0.7 * amp * rnd(s, 6) : 1;
      const tall = Math.max(0, wob(beat(s, t), s, 1) - 0.4) * 5.4 * amp * (h ? 0.35 : 1);
      return [big * (1 - e * 0.16), big * (1 + e * tall)];
    },
    anchor: (g, L, t) => { const s = plan(g, L); return [0.5, CJK.test(g.ch) ? 0.38 : 0.56 * wob(beat(s, t) * 0.6, s, 2)]; },
  },
  walk(plan, (s) => [0, 0.3 + 0.7 * rnd(s, 21)], o.reflow ?? false),
  // 离收拢还远的字，隔几格断一下；头两格不断，第一帧就是满的
  { hold: FRAME, select: (g, L, t) => { const s = plan(g, L), k = stepOf(t, s, o.rate ?? 20); return k > 1 && mess(s, t)[0] > 0.5 && hash(k, s.i, s.seed) < 0.2 ? 1 : 0; }, opacity: 0 }];
}

/** 一个个冒出来（进二退一），每个字生下来偏几位，边数边退回来。 */
export function step(o: EnterOpts): TextAnimator[] {
  const plan = planner(o, (n) => 0.26 + n * 0.06), tail = (s: Span) => Math.min(0.5, 0.3 / s.dur);
  return [...entrance(o, plan), counted(plan, o.rate ?? 30, (s) => s.dur * (1 - tail(s))),
    walk(plan, (s) => { const a = (1 - tail(s)) * (s.i / s.n); return [a, a + tail(s)]; }, o.reflow ?? true),
    { position: (g, L, t) => { const s = plan(g, L), born = s.at + s.dur * (1 - tail(s)) * (s.i / s.n); return [unit(g, L) * 0.4 * (o.amp ?? 1) * (1 - clamp((t - born) / 0.12)) ** 2, 0]; } }];
}

/** 进二退一地露出来：没轮到的看不见。span 秒里露完（字多时一步露几个）。 */
function counted(plan: Plan, rate: number, span: (s: Span) => number): TextAnimator {
  return {
    hold: FRAME, opacity: 0,
    select: (g, L, t) => { const s = plan(g, L), k = stepOf(t, s, rate), chunk = Math.max(1, (2 * s.n) / Math.max(1, span(s) * rate)); return k * chunk >= 2 * s.n || s.i < Math.round(countAt(k) * chunk) ? 0 : 1; },
  };
}

/** 进二退一地打出来，字母不换。 */
export function type(o: EnterOpts): TextAnimator[] {
  const plan = planner(o, (n) => autoDur(n, 0.067, 0.2, 0.9));
  return [...entrance(o, plan), counted(plan, o.rate ?? 30, (s) => s.dur)];
}

/** 砸下来：实心满屏一下、空心一下，然后落到原大，字母跟着数回来。 */
export function slam(o: EnterOpts): TextAnimator[] {
  const plan = planner(o, () => 0.34), amp = o.amp ?? 1;
  const zoom = (s: Span, t: number) => { const u = (t - s.at) / s.dur; return u < 0.25 ? 1 + 1.25 * amp - 0.3 * amp * u : 1 + 0.3 * amp * (1 - clamp((u - 0.25) / 0.6)) ** 3; };
  const group = typeof o.at === 'function' ? 'word' : 'all';
  return [...entrance(o, plan),
    { hold: FRAME, group, anchor: [0.6, 0.3], scale: (g, L, t) => zoom(plan(g, L), t) },
    { hold: FRAME, select: (g, L, t) => { const s = plan(g, L), u = (t - s.at) / s.dur; return u >= 0.125 && u < 0.25 ? 1 : 0; }, hollow: (_g, L) => clamp(L.style.size / 80, 1.6, 4) },
    walk(plan, (s) => [0, landAt(s.n > 1 ? s.i / (s.n - 1) : 1, 0.45)], o.reflow ?? true)];
}

/** 字从一开始就是对的，只是相邻两个先换了位、上下错落，再滑过彼此站好：先快后慢，尾巴很长。至少有一对换位。 */
export function cross(o: EnterOpts): TextAnimator[] {
  const plan = planner(o, (n) => autoDur(n, 0.055, 0.46, 0.66)), amp = o.amp ?? 1;
  const trade = (s: Span) => { const pair = s.i >> 1; return pair === Math.floor(hash(s.seed, 4) * (s.n >> 1)) || hash(s.seed, pair, 7) < 0.55; };
  return [...entrance(o, plan), {
    position: (g, L, t) => {
      const s = plan(g, L), e = (1 - clamp((t - s.at) / s.dur)) ** 2.3 * amp, u = unit(g, L);
      if (!e) return [0, 0];
      // 往隔壁那个字的位置走一倍半（换位）或者一点点（不换）；竖排时隔壁在上下
      const j = s.peers[Math.min(s.n - 1, s.i % 2 ? s.i - 1 : s.i + 1)]!, far = j.line === g.line ? (trade(s) ? 1.5 : 0.2) : 0, r = [(rnd(s, 2) - 0.5) * 0.9, (rnd(s, 3) - 0.5) * 1.6], v = L.style.vertical ? 1 : 0;
      return [e * ((j.x + j.w / 2 - g.x - g.w / 2) * far + u * r[v]!), e * ((j.y - g.y) * far + u * r[1 - v]!)];
    },
  }];
}

/** 每个字各闪各的，越来越稳。tint：偶尔闪成这个颜色。 */
export function flick(o: EnterOpts & { tint?: string }): TextAnimator[] {
  const plan = planner(o, (n) => autoDur(n, 0.11, 0.45, 0.9)), rate = o.rate ?? 20;
  /** 走到这一步时过了几成、这个字有多稳（一步之内不变）。 */
  const past = (s: Span, t: number) => stepOf(t, s, rate) / rate / s.dur, calm = (s: Span, t: number) => clamp((past(s, t) - (0.25 * s.i) / s.n) / 0.75);
  const out: TextAnimator[] = [...entrance(o, plan), {
    hold: FRAME, opacity: 0,
    select: (g, L, t) => { const s = plan(g, L); return past(s, t) < (0.3 * s.i) / s.n ? 1 : 1 - flickerAt(stepOf(t, s, rate), s.i, s.seed, calm(s, t)); },
  }];
  if (o.tint) out.push({ hold: FRAME, fill: o.tint, select: (g, L, t) => { const s = plan(g, L), p = calm(s, t); return p < 1 && hash(stepOf(t, s, rate / 2), s.i, s.seed, 3) < 0.2 * (1.15 - p) ? 1 : 0; } });
  return out;
}

/** 先一个字一个字地轮流亮一遍，再进二退一地站住。face：轮到最后一个字时先用这个字体亮一下。 */
export function swap(o: EnterOpts & { face?: Face }): TextAnimator[] {
  const rate = o.rate ?? 30, plan = planner(o, (n) => Math.min(1.2, (3 * n) / rate));
  /** 第一遍走到第几个（≥ n 就是第二遍）、第二遍的第几步。 */
  const pass = (s: Span, t: number) => { const k = stepOf(t, s, rate), chunk = Math.max(1, (3 * s.n) / Math.max(1, s.dur * rate)); return k * chunk; };
  const out: TextAnimator[] = [...entrance(o, plan), {
    hold: FRAME, opacity: 0,
    select: (g, L, t) => { const s = plan(g, L), k = pass(s, t); if (k < s.n) return Math.floor(k) === s.i ? 0 : 1; const j = Math.floor(k - s.n); return j >= 2 * s.n || s.i < countAt(j) ? 0 : 1; },
  }];
  if (o.face) out.push({ hold: FRAME, face: o.face, reflow: false, select: (g, L, t) => { const s = plan(g, L); return s.i === s.n - 1 && pass(s, t) < s.n ? 1 : 0; } });
  return out;
}

/** 直接到。 */
export function pop(o: EnterOpts): TextAnimator[] { return entrance(o, planner(o, () => 0.3)); }

// ---------------------------------------------------------------- 停留

/** 这一次轮到哪个字母、跳去哪边：从随机的一个起往后找，要换上去的字母和它差不多宽，不然词里会豁开一个口子。 */
function pickTick(L: TLayout, seed: number, w: number): readonly [char: number, dir: number] | null {
  const G = L.glyphs.filter((g) => !g.space && !CJK.test(g.ch)), start = Math.floor(hash(w, seed, 5) * G.length), first = hash(w, seed, 9) < 0.5 ? 1 : -1;
  for (let i = 0; i < G.length; i++) {
    const g = G[(start + i) % G.length]!;
    for (const dir of [first, -first]) {
      const ch = shiftChar(g.ch, dir, (c) => faceHas(g.face, c));
      if (ch !== g.ch && Math.abs(advance(g.face, g.size, ch, g.stretch) - g.w) < 0.35 * g.w) return [g.char, dir];
    }
  }
  return null;
}

/** 站稳以后偶尔有一个字母跳到隔壁再跳回来（中文不跳）。每 every 秒里跳一次，具体哪一刻随机；till 之后不再跳。 */
export function idle(o: { from: number; till?: number; every?: number; seed?: number; rate?: number }): TextAnimator[] {
  const rate = o.rate ?? 8, slots = Math.max(1, Math.round((o.every ?? 2) * rate));
  return [{
    hold: FRAME, reflow: false,
    charOffset: (g, L, t) => {
      if (t < o.from || t >= (o.till ?? Infinity)) return 0;
      const k = Math.floor((t - o.from) * rate + 1e-6), w = Math.floor(k / slots), seed = textSeed(L.text) + (o.seed ?? 0) * 7919;
      if (k - w * slots !== Math.floor(hash(w, seed, 1) * slots)) return 0;
      const tick = pickTick(L, seed, w);
      return tick && tick[0] === g.char ? tick[1] : 0;
    },
  }];
}

// ---------------------------------------------------------------- 离场

/** 走完就看不见。 */
const gone = (plan: Plan): TextAnimator => ({ hold: FRAME, opacity: 0, select: (g, L, t) => { const s = plan(g, L); return t >= s.at + s.dur - 1e-6 ? 1 : 0; } });
const LEAVE = 0.2;

/** 直接没：到点那一帧就已经不在了。 */
export function cut(o: MoveOpts): TextAnimator[] { const plan = planner(o, () => 0); return [{ hold: FRAME, opacity: 0, select: (g, L, t) => (t >= plan(g, L).at - 1e-6 ? 1 : 0) }]; }

/** 拉长飞散：越来越快，字母一路往外数，最后几格断断续续。 */
export function stretch(o: MoveOpts): TextAnimator[] {
  const plan = planner(o, () => LEAVE), amp = o.amp ?? 1, q = (s: Span, t: number) => clamp((t - s.at) / s.dur);
  return [{
    position: (g, L, t) => { const s = plan(g, L); return [0, q(s, t) ** 1.7 * unit(g, L) * amp * (rnd(s, 9) - 0.5) * 5]; },
    scale: (g, L, t) => { const s = plan(g, L), e = q(s, t) ** 1.7; return [1 - 0.35 * e, 1 + e * 5 * amp * rnd(s, 8)]; },
    anchor: (g, L) => [0.5, CJK.test(g.ch) ? 0.38 : 0.5 * rnd(plan(g, L), 7)],
  },
  { hold: FRAME, reflow: false, charOffset: (g, L, t) => { const s = plan(g, L); return Math.floor(q(s, t) * 5) * (s.i % 2 ? 1 : -1); } },
  { hold: FRAME, opacity: 0, select: (g, L, t) => { const s = plan(g, L); return q(s, t) > 0.65 && (stepOf(t, s, o.rate ?? 30) + s.i) % 2 ? 1 : 0; } }, gone(plan)];
}

/** 倒着删，也是进二退一。 */
export function untype(o: MoveOpts): TextAnimator[] {
  const plan = planner(o, (n) => autoDur(n, 0.045, 0.16, 0.5)), rate = o.rate ?? 30;
  return [{
    hold: FRAME, opacity: 0,
    select: (g, L, t) => { const s = plan(g, L), k = stepOf(t, s, rate), chunk = Math.max(1, (2 * s.n) / Math.max(1, s.dur * rate)); return s.n - 1 - s.i < Math.round(countAt(k) * chunk) ? 1 : 0; },
  }, gone(plan)];
}

/** 各掉各的：先后随机，掉之前会闪一下。 */
export function drop(o: MoveOpts): TextAnimator[] {
  const plan = planner(o, () => 0.24);
  return [{
    hold: FRAME, opacity: 0,
    select: (g, L, t) => { const s = plan(g, L), q = clamp((t - s.at) / s.dur); return t < s.at || rnd(s, 11) > q || (q < 0.8 && (stepOf(t, s, o.rate ?? 30) + s.i) % 3 === 0) ? 0 : 1; },
  }, gone(plan)];
}

/** 烧掉：跳成红、再跳成暗红，灭一下，回闪一下暗的，没了。colors 换成别的颜色。 */
export function burn(o: MoveOpts & { colors?: readonly [hot: string, dark: string] }): TextAnimator[] {
  const plan = planner(o, () => LEAVE), [hot, dark] = o.colors ?? ['#f51a17', '#800d0f'];
  const q = (g: TGlyph, L: TLayout, t: number) => { const s = plan(g, L); return (t - s.at) / s.dur; };
  return [{ hold: FRAME, select: (g, L, t) => (q(g, L, t) >= 0 && q(g, L, t) < 0.3 ? 1 : 0), fill: hot }, { hold: FRAME, select: (g, L, t) => (q(g, L, t) >= 0.3 ? 1 : 0), fill: dark },
    { hold: FRAME, select: (g, L, t) => { const u = q(g, L, t); return u >= 0.55 && u < 0.78 ? 1 : 0; }, opacity: 0 }, { hold: FRAME, select: (g, L, t) => (q(g, L, t) >= 0.78 ? 1 : 0), opacity: 0.6 }, gone(plan)];
}

// ---------------------------------------------------------------- 一生

const ENTER = { scatter, step, type, slam, cross, flick, swap, pop };
const EXIT = { cut, stretch, untype, drop, burn };
export type Enter = keyof typeof ENTER;
export type Exit = keyof typeof EXIT;

/** 一个词的一生：进场、停留、离场写在一行。till 是开始离场的时刻；idle: true 停留时偶尔跳一下。 */
export function life(o: EnterOpts & { in?: Enter; out?: Exit; till?: number; idle?: boolean; bye?: Omit<MoveOpts, 'at'> }): TextAnimator[] {
  const list = ENTER[o.in ?? 'pop'](o);
  if (o.idle && typeof o.at === 'number') list.push(...idle({ from: o.at + (o.dur ?? 0.8) + 0.25, till: o.till, seed: o.seed }));
  if (o.till !== undefined) list.push(...EXIT[o.out ?? 'cut']({ seed: o.seed, ...o.bye, at: o.till }));
  return list;
}

// ---------------------------------------------------------------- 镜片框

export interface LensBox { x: number; y: number; w: number; h: number }

/**
 * 镜片框：框外画 outside，框里画 inside（各画一遍，各自裁掉另一半）。两边画同一个 TextBlock，字就对得上；
 * 框里想换字体时用 { face: …, reflow: false } 换，字格不动。框线自己画（library/kit/marks.ts 的 frame）。
 */
export function lens(c: CanvasRenderingContext2D, box: LensBox | Path2D, outside: () => void, inside: () => void) {
  const shape = new Path2D(), hole = new Path2D();
  if (box instanceof Path2D) shape.addPath(box); else shape.rect(box.x, box.y, box.w, box.h);
  hole.rect(-1e5, -1e5, 2e5, 2e5);
  hole.addPath(shape);
  c.save(); c.clip(hole, 'evenodd'); outside(); c.restore();
  c.save(); c.clip(shape); inside(); c.restore();
}
