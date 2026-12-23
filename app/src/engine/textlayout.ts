// 文字排版：把一段字排成一个个有位置的字形（TLayout）。同一段字、同一套样式只排一次，之后每帧只算动画（textanim.ts）。
//
//   const L = layoutText('Signal\n信号', { family: F.tight(420), size: 120, align: 'center' });
//   L.glyphs：每个字的 ch、x 左边、y 基线、w 宽、第几个字 / 词 / 行；L.lines、L.count、L.top / bottom / left / right
// 平时不用直接调它，new TextBlock(text, style) 里就是它。样式每一项的意思写在 textanim.ts 开头。
//
// 混排（style.fonts）：逐字挑字体，(第几个字, 字) => 字体。字号按 x 高自动对齐（textface.ts 的 matchSize），同一款字体连着的
//   几个字保留字偶距。挑中的字体没有这个字，就退回整行的字体。
//     fonts: (i) => (i === 2 ? 'PirataOne' : i % 3 ? 'InterTight@300' : 'InterTight@650')
//   按代号写更快（engine/glyphs.ts）：fonts: mix('33wg24')
// 整行宽度（style.width）：行里有能伸缩的字（代码画的拉宽字）就伸它来补齐，没有（或者伸到头还不够）就整行一起缩放。只管每行，不折行。
import { font } from './type';
import { advance, CJK, faceHas, faceName, faceReady, matchSize, measureCtx, type Face } from './textface';

export type TextUnit = 'char' | 'word' | 'line';
export type TextAlign = 'left' | 'center' | 'right';
export type TextVAlign = 'first' | 'top' | 'middle' | 'bottom' | 'last';

export interface TextStyle {
  family: string;
  size: number;
  tracking?: number;
  lineHeight?: number;
  align?: TextAlign;
  valign?: TextVAlign;
  pivot?: number;
  vertical?: boolean;
  fonts?: (i: number, ch: string) => Face | null | undefined;
  width?: number;
}
type FullStyle = Required<Omit<TextStyle, 'fonts' | 'width'>> & Pick<TextStyle, 'fonts' | 'width'>;

/** One laid-out glyph (grapheme). x: left edge, y: baseline, relative to the block's (x, y). */
export interface TGlyph {
  ch: string;
  /** Index among all glyphs (spaces included, line breaks not). */
  i: number;
  x: number;
  y: number;
  w: number;
  line: number;
  /** Index in each kind of unit (-1 for whitespace; lineUnit skips blank lines). */
  char: number;
  word: number;
  lineUnit: number;
  space: boolean;
  /** 用哪个字体、画多大（字体是字号 px，代码画的字形是 x 高 px）、横梁伸多长（只有能伸缩的字用）。 */
  face: Face;
  size: number;
  stretch: number;
}

export interface TLine { y: number; x: number; width: number; from: number; to: number }

export interface TLayout {
  text: string;
  style: FullStyle;
  glyphs: TGlyph[];
  lines: TLine[];
  count: Record<TextUnit, number>;
  /** 大写字母和汉字从基线往上有多高（px）。 */
  cap: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const WORDS = new Intl.Segmenter('zh', { granularity: 'word' });
const isSpace = (s: string) => /^\s+$/u.test(s);
const cache = new Map<string, TLayout>();
const CACHE_MAX = 512;

/** Lay out text once (cached globally by text + style). Fonts must be loaded; until they are, nothing is cached. */
export function layoutText(text: string, style: TextStyle): TLayout { return layoutReady(text, style)[0]; }

/** layoutText，外加「字体都载入好了吗」：没载入时量的宽不准，不要留着用。 */
export function layoutReady(text: string, style: TextStyle): [TLayout, boolean] {
  // （值是 undefined 的当没写，不能盖掉默认值，不然位置全算成 NaN、字叠成一团）
  const given = Object.fromEntries(Object.entries(style).filter(([, v]) => v !== undefined)) as TextStyle;
  const st: FullStyle = { tracking: 0, lineHeight: 1.2, align: 'left', valign: 'first', pivot: 0.36, vertical: false, ...given };
  const lines = text.split('\n').map((l) => [...GRAPHEMES.segment(l)]);
  const faces = pickFaces(lines, st);
  const key = JSON.stringify([text, st.family, st.size, st.tracking, st.lineHeight, st.align, st.valign, st.pivot, st.vertical, st.width ?? 0, faces ? faces.map(faceName) : 0]);
  const hit = cache.get(key);
  if (hit) return [hit, true];
  const probe = text.replace(/\s+/g, '') || 'M';
  const ready = faceReady(st.family, probe) && (!faces || faces.every((f) => faceReady(f, 'M')));
  const L = st.vertical ? columns(text, st, setLines(text, lines, faces, st)) : rows(text, st, setLines(text, lines, faces, st));
  if (ready) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(key, L);
  }
  return [L, ready];
}

/** 每个字用哪个字体（没有混排返回 null）：挑中的字体没有这个字就用整行的。 */
function pickFaces(lines: Intl.SegmentData[][], st: FullStyle): Face[] | null {
  if (!st.fonts) return null;
  let i = 0;
  return lines.flatMap((l) => l.map((g) => {
    const f = st.fonts!(i++, g.segment);
    return f && !isSpace(g.segment) && faceHas(f, g.segment) ? f : st.family;
  }));
}

type Raw = { glyphs: TGlyph[]; lines: TLine[]; count: Record<TextUnit, number> };

/** 每个字属于第几个词（按 UTF-16 下标）：标点跟着前一个词，行首的跟着后一个。next 发词的编号。 */
function wordIndex(line: string, next: () => number): Int32Array {
  const wordOf = new Int32Array(line.length).fill(-1);
  let last = -1, pend: { index: number; segment: string }[] = [];
  const mark = (sg: { index: number; segment: string }, id: number) => { for (let k = sg.index; k < sg.index + sg.segment.length; k++) wordOf[k] = id; };
  for (const sg of WORDS.segment(line)) {
    if (isSpace(sg.segment)) { last = -1; continue; }
    if (sg.isWordLike) { const id = next(); for (const p of pend) mark(p, id); pend = []; mark(sg, id); last = id; }
    else if (last >= 0) mark(sg, last);
    else pend.push(sg);
  }
  if (pend.length) { const id = next(); for (const p of pend) mark(p, id); }
  return wordOf;
}

/** 从左往右把每一行排开（行首在 x = 0，行的 y 按行距）。 */
function setLines(text: string, segs: Intl.SegmentData[][], faces: Face[] | null, st: FullStyle): Raw {
  const caps = !/\p{Ll}/u.test(text), out: Raw = { glyphs: [], lines: [], count: { char: 0, word: 0, line: 0 } };
  const sizes = new Map<string, number>();
  const sizeOf = (f: Face, ch: string) => {
    if (typeof f === 'string' && CJK.test(ch)) return st.size;
    const k = faceName(f);
    let v = sizes.get(k);
    if (v === undefined) sizes.set(k, (v = matchSize(f, st.family, st.size, caps)));
    return v;
  };
  text.split('\n').forEach((line, li) => {
    const wordOf = wordIndex(line, () => out.count.word++), gs = segs[li]!, from = out.glyphs.length;
    const lu = gs.some((g) => !isSpace(g.segment)) ? out.count.line++ : -1;
    for (const g of gs) {
      const i = out.glyphs.length, sp = isSpace(g.segment), face = faces ? faces[i]! : st.family;
      const stretch = typeof face !== 'string' && face.stretchy?.(g.segment) ? face.stretch?.rest ?? 0 : 0;
      out.glyphs.push({ ch: g.segment, i, x: 0, y: li * st.lineHeight * st.size, w: 0, line: li, char: sp ? -1 : out.count.char++, word: sp ? -1 : wordOf[g.index]!, lineUnit: sp ? -1 : lu, space: sp, face, size: sizeOf(face, g.segment), stretch });
    }
    const L: TLine = { y: li * st.lineHeight * st.size, x: 0, width: 0, from, to: out.glyphs.length };
    setRow(out.glyphs, L, st.tracking);
    if (st.width && !st.vertical) fillWidth(out.glyphs, L, st.tracking, st.width);
    out.lines.push(L);
  });
  return out;
}

/** 一行从 x = 0 排开。同一款字体连着的几个字一起量，字偶距才在。 */
function setRow(G: TGlyph[], L: TLine, tracking: number) {
  const c = measureCtx();
  let x = 0;
  for (let i = L.from; i < L.to;) {
    const g = G[i]!, face = g.face;
    if (typeof face !== 'string') {
      g.w = advance(face, g.size, g.ch, g.stretch); g.x = x; x += g.w + tracking; i++;
      continue;
    }
    c.font = font(face, g.size);
    let run = '', w = 0;
    for (; i < L.to && G[i]!.face === face && G[i]!.size === g.size; i++) {
      const q = G[i]!;
      run += q.ch;
      w = c.measureText(run).width;
      q.w = c.measureText(q.ch).width;
      // glyph k ends where text[0..k] ends: the kern between it and the one before moves it (type.ts layout())
      q.x = x + w - q.w;
      x += tracking;
    }
    x += w;
  }
  L.width = L.to > L.from ? x - tracking : 0;
}

/** 把一行补到 want 宽：有能伸缩的字就一起伸（步进宽对伸长是线性的，量两次就能解），剩下的差整行按比例缩放。 */
function fillWidth(G: TGlyph[], L: TLine, tracking: number, want: number) {
  if (L.width <= 0) return;
  const flex = G.slice(L.from, L.to).filter((g) => g.stretch > 0);
  if (flex.length) {
    const w0 = L.width;
    for (const g of flex) g.stretch += 1;
    setRow(G, L, tracking);
    const per = L.width - w0;
    for (const g of flex) {
      const s = typeof g.face === 'string' ? undefined : g.face.stretch;
      g.stretch = Math.min(s?.max ?? Infinity, Math.max(s?.min ?? 0, g.stretch - 1 + (per > 0 ? (want - w0) / per : 0)));
    }
    setRow(G, L, tracking);
  }
  const k = want / L.width;
  if (Math.abs(k - 1) < 1e-6) return;
  for (let i = L.from; i < L.to; i++) { const g = G[i]!; g.x *= k; g.w *= k; g.size *= k; }
  L.width = want;
}

/** 横排：行内按 align 对齐，整块按 valign 上下挪。 */
function rows(text: string, st: FullStyle, raw: Raw): TLayout {
  const { glyphs, lines, count } = raw, c = measureCtx();
  c.font = font(st.family, st.size);
  const capTop = c.measureText('H中').actualBoundingBoxAscent || st.size * 0.8;
  const desc = c.measureText('gjpy中').actualBoundingBoxDescent || st.size * 0.2;
  for (const l of lines) {
    l.x = st.align === 'center' ? -l.width / 2 : st.align === 'right' ? -l.width : 0;
    for (let k = l.from; k < l.to; k++) glyphs[k]!.x += l.x;
  }
  const lastBase = (lines.length - 1) * st.lineHeight * st.size;
  let top = -capTop, bottom = lastBase + desc, dy = 0;
  if (st.valign === 'top') dy = capTop;
  else if (st.valign === 'middle') dy = -(top + bottom) / 2;
  else if (st.valign === 'bottom') dy = -bottom;
  else if (st.valign === 'last') dy = -lastBase;
  for (const g of glyphs) g.y += dy;
  for (const l of lines) l.y += dy;
  top += dy; bottom += dy;
  let left = Infinity, right = -Infinity;
  for (const l of lines) if (l.width > 0) { left = Math.min(left, l.x); right = Math.max(right, l.x + l.width); }
  if (left > right) left = right = 0;
  return { text, style: st, glyphs, lines, count, cap: capTop, top, bottom, left, right, width: right - left, height: bottom - top };
}

/**
 * Vertical setting: every line a column, glyphs top to bottom (each centred on the column, the same advance for all:
 * size + tracking; a space half that), columns right to left lineHeight x size apart. align runs along the column
 * (left = top, center, right = bottom), valign across (first column / middle / last column on x).
 */
function columns(text: string, st: FullStyle, raw: Raw): TLayout {
  const { glyphs, count } = raw, c = measureCtx();
  c.font = font(st.family, st.size);
  const capTop = c.measureText('H中').actualBoundingBoxAscent || st.size * 0.8;
  const lh = st.lineHeight * st.size, adv = st.size + st.tracking, lines: TLine[] = [];
  let top = Infinity, bottom = -Infinity;
  raw.lines.forEach((hl, li) => {
    const cx = -li * lh;
    let y = 0;
    const ys: number[] = [];
    for (let i = hl.from; i < hl.to; i++) { ys.push(y); y += glyphs[i]!.space ? adv / 2 : adv; }
    const len = Math.max(0, y - st.tracking);
    const y0 = st.align === 'center' ? -len / 2 : st.align === 'right' ? -len : 0;
    for (let i = hl.from; i < hl.to; i++) {
      const g = glyphs[i]!;
      g.x = cx - g.w / 2;
      // baseline so the cap height sits centred in the glyph's size x size cell
      g.y = y0 + ys[i - hl.from]! + (st.size + capTop) / 2;
    }
    lines.push({ x: cx, y: y0, width: len, from: hl.from, to: hl.to });
    if (len > 0) { top = Math.min(top, y0); bottom = Math.max(bottom, y0 + len); }
  });
  if (top > bottom) top = bottom = 0;
  const n = lines.length;
  let dx = 0;
  if (st.valign === 'middle') dx = ((n - 1) * lh) / 2;
  else if (st.valign === 'last' || st.valign === 'bottom') dx = (n - 1) * lh;
  for (const g of glyphs) g.x += dx;
  for (const l of lines) l.x += dx;
  const left = -(n - 1) * lh + dx - st.size / 2, right = dx + st.size / 2;
  return { text, style: st, glyphs, lines, count, cap: capTop, top, bottom, left, right, width: right - left, height: bottom - top };
}
