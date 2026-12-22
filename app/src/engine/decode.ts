// 乱码：字定下来之前先换成随机的字。「第几个字、第几步、露哪个乱字」只在这里算一次，终端标签、数字滚入、文字动画器都用它。
//
//   decode(t, t0, 'SYSTEM READY')     一行字逐字解开：先是乱字，一个个定下来，定了就不再变；长度始终不变，等宽字不会抖
//   rollDigits(t, t0, '98.6 °C')      只滚数字，正负号、小数点、单位不动
//   randomGlyph(字表, 第几个字, 第几步, 种子…)   自己做别的换字动作时用：同样的数永远是同一个字
import { clamp, hash, lerp, shutterT } from './util';

/** A glyph out of `set` picked by the numbers given (which character, which step, a seed): the same numbers, the same glyph. */
export const randomGlyph = (set: readonly string[], ...seeds: number[]) => set[Math.floor(hash(...seeds) * set.length)]!;

/** Glyphs a scrambled label cycles through (no I / O / Q: they read as digits). */
export const SCRAMBLE = 'ABCDEFGHJKLMNPRSTUVWXYZ0123456789#%&/<>';

export interface DecodeOpts {
  /** Seconds until every character has resolved (5 frames at 30 fps). */
  dur?: number;
  /** New random glyphs a second (30; pick a rate that divides 60). */
  rate?: number;
  /** Glyphs the unresolved characters show. */
  glyphs?: string;
  /** 0 = characters resolve in random order, 1 = strictly left to right. */
  order?: number;
  /** Characters that never scramble (whitespace never does). */
  keep?: RegExp;
  /** Seed: give each label its own, or labels decoding together scramble alike. */
  id?: number;
}

/**
 * A label decoding from t0: '' before, random glyphs that resolve character by character over `dur` (each stays once
 * it has resolved), then the text. Length never changes (mono type does not jitter). Crisp: one state per frame.
 */
export function decode(t: number, t0: number, text: string, o: DecodeOpts = {}): string {
  const c = shutterT(t, 0);
  if (c < t0) return '';
  const dur = o.dur ?? 1 / 6;
  if (c - t0 >= dur) return text;
  const chars = [...text], n = chars.length, id = o.id ?? 0, gl = [...(o.glyphs ?? SCRAMBLE)], ord = clamp(o.order ?? 0.3);
  const step = Math.floor((c - t0) * (o.rate ?? 30) + 1e-6), p = (c - t0) / dur;
  let out = '';
  for (let i = 0; i < n; i++) {
    const ch = chars[i]!;
    if (/\s/.test(ch) || o.keep?.test(ch)) { out += ch; continue; }
    // when this character resolves (0..0.9 of dur): part random, part its place in the line
    const at = 0.9 * lerp(hash(id, i, 17), n > 1 ? i / (n - 1) : 0, ord);
    out += p >= at ? ch : randomGlyph(gl, id, i, step, 9);
  }
  return out;
}

/** Digits of a reading rolling in (decode on the digits only: signs, points, units stay put). */
export const rollDigits = (t: number, t0: number, text: string, id = 0, dur = 0.2) =>
  decode(t, t0, text, { id, dur, glyphs: '0123456789', keep: /[^0-9]/ });
