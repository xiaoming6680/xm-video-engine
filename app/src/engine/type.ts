// Typography: font registry (Canvas2D via FontFace + outlines via opentype.js),
// glyph layout, text outlines as Path2D, and point sampling of text for particle effects.
import * as opentype from 'opentype.js';
import { cjkFor, CJK_FAMILIES } from './lang';
import { EXTRA_FONTS } from '../config';

/**
 * Font keys. Archivo comes in static width instances (w = wdth*10) x weights so we can
 * animate width in discrete steps: 620, 750, 875, 1000, 1125, 1250 and weights 300/500/700/900.
 */
export const ARCHIVO_WIDTHS = [620, 750, 875, 1000, 1125, 1250] as const;
export const ARCHIVO_WEIGHTS = [300, 500, 700, 900] as const;

/**
 * `features`: OpenType features switched on for the face (Canvas2D has no font-feature-settings).
 * `weight`: a variable font's weight range ('100 900'), so Canvas2D `600 120px "Family"` uses the wght axis.
 */
type FontDef = { family: string; file: string; features?: string; weight?: string };
const DEFS: FontDef[] = [];
for (const w of ARCHIVO_WIDTHS) for (const wt of ARCHIVO_WEIGHTS) DEFS.push({ family: `Archivo-${w}-${wt}`, file: `Archivo-w${w}-${wt}.ttf` });
for (const w of [750, 1000]) for (const wt of [400, 800]) DEFS.push({ family: `ArchivoItalic-${w}-${wt}`, file: `ArchivoItalic-w${w}-${wt}.ttf` });
// Cormorant defaults to old-style figures ("10" reads as "IO" at display sizes): lining figures instead
for (const wt of [400, 600]) {
  DEFS.push({ family: `Cormorant-${wt}`, file: `Cormorant-${wt}.ttf`, features: '"lnum" 1' });
  DEFS.push({ family: `CormorantItalic-${wt}`, file: `CormorantItalic-${wt}.ttf`, features: '"lnum" 1' });
}
for (const [n, f] of [['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'], ['600', 'SemiBold'], ['700', 'Bold']] as const)
  DEFS.push({ family: `Plex-${n}`, file: `src/IBMPlexMono-${f}.ttf` });
DEFS.push({ family: 'PlexItalic-400', file: 'src/IBMPlexMono-Italic.ttf' });
// pixel face (OFL, 8x8 grid): voxel lettering
DEFS.push({ family: 'PressStart2P', file: 'PressStart2P-Regular.ttf' });
// geometric sans with a large x-height (OFL, variable: weight 100–900 through the wght axis, e.g. '300 120px "Lexend"')
DEFS.push({ family: 'Lexend', file: 'Lexend-VF.ttf', weight: '100 900' });
// blackletter (OFL): single swash letters in mixed lettering
DEFS.push({ family: 'Unifraktur', file: 'UnifrakturMaguntia-Book.ttf' });
// 混排字用的几款（都是 OFL）：紧凑的中性无衬线、对比强的衬线斜体、窄而黑的哥特体、中文像素字
DEFS.push({ family: 'InterTight', file: 'InterTight-VF.ttf', weight: '100 900' });
DEFS.push({ family: 'PlayfairItalic', file: 'PlayfairDisplay-Italic-VF.ttf', weight: '400 900', features: '"lnum" 1' });
DEFS.push({ family: 'PirataOne', file: 'PirataOne-Regular.ttf' });
DEFS.push({ family: 'FusionPixel', file: 'FusionPixel10-zh_hans.ttf' });
// per-project extra fonts (src/config.ts EXTRA_FONTS): commercial system fonts stay in the project, not the base engine
const OPTIONAL = new Set<string>();
for (const d of EXTRA_FONTS) { DEFS.push(d); OPTIONAL.add(d.family); }

/** Convenience family names. */
export const F = {
  /** The default text face: Archivo at its normal width (Latin, digits) with 思源黑体 behind it for Chinese. weight 300..900 */
  sans(weight = 500): string {
    return `Archivo-1000-${nearest(ARCHIVO_WEIGHTS as unknown as number[], weight)}`;
  },
  /** Archivo at nearest available width/weight. width in [62..125] (percent), weight 300..900 */
  archivo(width = 100, weight = 700): string {
    const w = nearest(ARCHIVO_WIDTHS as unknown as number[], width * 10);
    const wt = nearest(ARCHIVO_WEIGHTS as unknown as number[], weight);
    return `Archivo-${w}-${wt}`;
  },
  archivoItalic(width = 100, weight = 800): string {
    return `ArchivoItalic-${width < 88 ? 750 : 1000}-${weight < 600 ? 400 : 800}`;
  },
  serif(weight = 400, italic = false): string {
    return `${italic ? 'CormorantItalic' : 'Cormorant'}-${weight < 500 ? 400 : 600}`;
  },
  mono(weight = 400, italic = false): string {
    if (italic) return 'PlexItalic-400';
    return `Plex-${nearest([300, 400, 500, 600, 700], weight)}`;
  },
  /** Inter Tight：紧凑的中性无衬线，字重 100–900 连续可选。混排字的正文 */
  tight: (weight = 500) => `InterTight@${weight}`,
  /** Lexend：x 高很大的几何无衬线，字重 100–900 连续可选 */
  lexend: (weight = 400) => `Lexend@${weight}`,
  /** Playfair Display 斜体：粗细对比强的衬线斜体，字重 400–900。混排时插一两个字母 */
  swash: (weight = 400) => `PlayfairItalic@${weight}`,
};

function nearest(list: number[], v: number) {
  let best = list[0]!;
  for (const x of list) if (Math.abs(x - v) < Math.abs(best - v)) best = x;
  return best;
}

/**
 * 字体名后面可以跟 @字重，给可变字体选粗细：'Lexend@300' → ['Lexend', 300]，'InterTight@650'。不写 @ 就是默认字重。
 * 所有收字体名的函数（font、layout、measure、textPath2D、hasGlyph、textanim 的 family / fonts）都认这个写法。
 */
export function splitFace(face: string): [family: string, weight: number | null] {
  const m = /^(.+)@(\d{1,4})$/.exec(face);
  return m ? [m[1]!, +m[2]!] : [face, null];
}

/**
 * CSS font string for Canvas2D. In the Chinese version the family is followed by its Chinese stand-in
 * (lang.ts cjkFor), so Chinese text set in any of the video's families falls back glyph by glyph.
 * `face`: a family name, with '@weight' for a variable font (see splitFace).
 */
export function font(face: string, sizePx: number): string {
  const [family, weight] = splitFace(face), head = weight === null ? `${sizePx}px` : `${weight} ${sizePx}px`;
  return family.startsWith('Noto') ? `${head} "${family}"` : `${head} "${family}", "${cjkFor(face)}"`;
}

const otCache = new Map<string, opentype.Font>();
const bufCache = new Map<string, ArrayBuffer>();

async function register(d: FontDef) {
  const buf = await (await fetch(`fonts/${d.file}`)).arrayBuffer();
  bufCache.set(d.family, buf);
  const desc: FontFaceDescriptors = {};
  if (d.features) desc.featureSettings = d.features;
  if (d.weight) desc.weight = d.weight;
  const ff = new FontFace(d.family, buf, desc);
  await ff.load();
  document.fonts.add(ff);
}

let cjkLoad: Promise<void> | null = null;
/**
 * Register the Chinese faces (lang.ts CJK_FAMILIES), once. The Chinese version loads them with the rest.
 * Each is one static weight declared for every weight: behind a '@650' Latin face the browser would otherwise fake a
 * bold on top of the face cjkFor already picked at that weight.
 */
export const loadCjkFonts = () => (cjkLoad ??= Promise.all(CJK_FAMILIES.map((f) => register({ family: f, file: `${f}.ttf`, weight: '1 1000' }))).then(() => {}));

export async function loadFonts(): Promise<void> {
  // an optional font that is missing only warns: one absent file must not stop the app from booting
  const reg = (d: FontDef) => OPTIONAL.has(d.family)
    ? register(d).catch((e) => console.warn(`optional font ${d.family} (fonts/${d.file}) not loaded: ${e}`))
    : register(d);
  await Promise.all([...DEFS.map(reg), loadCjkFonts()]);
  await document.fonts.ready;
}

const unreadable = new Set<string>();
/** 引擎登记过、opentype.js 也读得了的字体。浏览器画得出、这里读不了的（少见的格式）提醒一次，之后当成查不了的系统字体。 */
function readable(family: string): boolean {
  if (!bufCache.has(family) || unreadable.has(family)) return false;
  try { ot(family); return true; } catch (e) {
    unreadable.add(family);
    console.warn(`字体 ${family} 的轮廓读不了（${e}）：照样能画，但缺字检查、空心字和换字查不到它有哪些字`);
    return false;
  }
}

/** Does a family the engine registered have a glyph for ch? null: not one of ours (the browser uses a system font), or a file opentype.js can't read. */
export function hasGlyph(face: string, ch: string): boolean | null {
  const family = splitFace(face)[0];
  return readable(family) ? ot(family).charToGlyphIndex(ch) > 0 : null;
}

/** 用这个字体写 ch 时，画出来的是引擎的字形吗：字体自己有，或它的中文替身有。不是引擎登记的字体查不了，算有。 */
export const canDraw = (face: string, ch: string): boolean => hasGlyph(face, ch) !== false || hasGlyph(cjkFor(face), ch) === true;

/** Set by the glyph check (glyphcheck.ts): called for every outline glyph the family and its stand-in both lack. */
export const outlineMiss: { hook: ((ch: string, family: string) => void) | null } = { hook: null };

/** opentype.js Font for outline work (lazy-parsed). Takes 'Family@weight' too: the font is the same, the weight is picked per glyph (glyphCommands). */
export function ot(face: string): opentype.Font {
  const family = splitFace(face)[0];
  let f = otCache.get(family);
  if (!f) {
    const buf = bufCache.get(family);
    if (!buf) throw new Error(`font not loaded: ${family}`);
    f = opentype.parse(buf);
    otCache.set(family, f);
  }
  return f;
}

export interface Glyph {
  ch: string;
  i: number; // char index in string
  x: number; // left edge (px), relative to the text origin
  w: number; // advance width (px)
}
export interface TextLayout {
  text: string;
  family: string;
  size: number;
  width: number; // total advance width
  ascent: number;
  descent: number;
  glyphs: Glyph[];
}

let measureCtx: CanvasRenderingContext2D | null = null;
function mctx() {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!;
  return measureCtx;
}

/**
 * Per-glyph horizontal layout with the font's kerning, for drawing glyphs one by one.
 * Glyph i sits at the width of text[0..i] minus its own advance, so the kerning between it and the
 * previous glyph moves *it* (the width of text[0..i) alone leaves that pair out: every kern would land
 * one glyph late, e.g. the Y–o kern of "Your" pushing the u into the o). `w` is the glyph's own advance.
 * `tracking` is extra letter spacing in px.
 */
export function layout(text: string, family: string, size: number, tracking = 0): TextLayout {
  const c = mctx();
  c.font = font(family, size);
  const glyphs: Glyph[] = [];
  const chars = Array.from(text);
  let prefix = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    prefix += ch;
    const w = c.measureText(ch).width;
    glyphs.push({ ch, i, x: c.measureText(prefix).width - w + i * tracking, w });
  }
  const m = c.measureText(text || 'M');
  return {
    text, family, size,
    width: (text ? m.width : 0) + Math.max(0, chars.length - 1) * tracking,
    ascent: m.fontBoundingBoxAscent ?? size * 0.8,
    descent: m.fontBoundingBoxDescent ?? size * 0.2,
    glyphs,
  };
}

/**
 * x (px) of glyph `index` in `text` set as one kerned run — where to start drawing text[index..] when a
 * word is split into separately drawn pieces (sung/unsung colours, a clipped wipe). Measuring
 * text[0..index) instead would drop the kern between the two pieces. Past the end: the run's width.
 */
export function glyphX(text: string, index: number, family: string, size: number, tracking = 0): number {
  const chars = Array.from(text);
  if (index <= 0) return 0;
  if (index >= chars.length) return measure(text, family, size, tracking);
  const c = mctx();
  c.font = font(family, size);
  return c.measureText(chars.slice(0, index + 1).join('')).width - c.measureText(chars[index]!).width + index * tracking;
}

/**
 * Typographic punctuation for display text: curly apostrophes and quotes, the ellipsis character.
 * Leading elisions (’cause, ’til, ’em, ’90s) get an apostrophe, not an opening quote.
 */
export function smart(s: string): string {
  return s
    .replace(/\.\.\./g, '…')
    .replace(/(^|[\s([{—–-])'(?=(?:cause|cos|til|em|round|n|tis|twas|\d0s)\b)/gi, '$1’')
    .replace(/(^|[\s([{—–-])'/g, '$1‘')
    .replace(/'/g, '’')
    .replace(/(^|[\s([{—–-])"/g, '$1“')
    .replace(/"/g, '”');
}

/** Typewriter quotes back (mono UI text that shows a lyric as typed input or code). */
export const plain = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...');

export function measure(text: string, family: string, size: number, tracking = 0) {
  const c = mctx();
  c.font = font(family, size);
  return c.measureText(text).width + Math.max(0, Array.from(text).length - 1) * tracking;
}

/** Largest font size (<= max) at which text fits in maxWidth. */
export function fitSize(text: string, family: string, maxWidth: number, max = 400, tracking = 0) {
  const w = measure(text, family, 100, tracking * 100 / max);
  return Math.min(max, (100 * maxWidth) / Math.max(1, w));
}

/**
 * One glyph's outline as opentype commands, its origin at (x, baselineY), at the weight Canvas2D draws ('@weight', or 400
 * for a variable font without one). A glyph the family lacks (Chinese) is its Chinese stand-in's, as Canvas2D draws it.
 * null: the family is not one of ours, or its outlines can't be read.
 */
export function glyphCommands(face: string, ch: string, size: number, x = 0, y = 0): opentype.PathCommand[] | null {
  const [family, weight] = splitFace(face);
  if (!readable(family)) return null;
  let f = ot(family), glyph = f.charToGlyph(ch);
  if (glyph.index === 0 && readable(cjkFor(face))) { f = ot(cjkFor(face)); glyph = f.charToGlyph(ch); }
  if (glyph.index === 0 && outlineMiss.hook && ch.trim()) outlineMiss.hook(ch, face);
  const variable = !!(f.tables as Record<string, unknown>).fvar;
  return glyph.getPath(x, y, size, variable ? { variation: { wght: weight ?? 400 } } as opentype.RenderOptions : undefined, f).commands;
}

/**
 * Outline of text as opentype commands at (x, baselineY). Glyphs are placed one by one at the
 * Canvas2D-measured positions (so outlines line up with fillText) — this also sidesteps
 * opentype.js's unsupported GSUB lookups (e.g. Archivo's ccmp) that crash font.getPath().
 */
export function textPathCommands(text: string, family: string, size: number, x = 0, y = 0, tracking = 0) {
  const cmds: opentype.PathCommand[] = [];
  for (const g of layout(text, family, size, tracking).glyphs) {
    const cs = glyphCommands(family, g.ch, size, x + g.x, y);
    if (!cs) throw new Error(`font not loaded: ${family}`);
    cmds.push(...cs);
  }
  return cmds;
}

/** Outline of text as a Path2D at (x, baselineY). */
export function textPath2D(text: string, family: string, size: number, x = 0, y = 0, tracking = 0): Path2D {
  const p = new opentype.Path();
  p.commands = textPathCommands(text, family, size, x, y, tracking);
  return new Path2D(p.toPathData(3));
}

/**
 * Sample points inside the filled text (rasterized at `size`) on a jittered grid with spacing `step`.
 * Returns points relative to the text origin (left, baseline). Great for "text made of atoms".
 */
export function textPoints(text: string, family: string, size: number, step = 6, seed = 1): { x: number; y: number }[] {
  const lay = layout(text, family, size);
  const pad = Math.ceil(size * 0.3);
  const W = Math.ceil(lay.width + pad * 2), H = Math.ceil(size * 1.6);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const c = cv.getContext('2d', { willReadFrequently: true })!;
  c.font = font(family, size);
  c.fillStyle = '#fff';
  c.textBaseline = 'alphabetic';
  const base = Math.round(size * 1.15);
  c.fillText(text, pad, base);
  const data = c.getImageData(0, 0, W, H).data;
  const out: { x: number; y: number }[] = [];
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      const jx = x + (rnd() - 0.5) * step * 0.8, jy = y + (rnd() - 0.5) * step * 0.8;
      const ix = Math.max(0, Math.min(W - 1, Math.round(jx))), iy = Math.max(0, Math.min(H - 1, Math.round(jy)));
      if (data[(iy * W + ix) * 4 + 3]! > 128) out.push({ x: jx - pad, y: jy - base });
    }
  }
  return out;
}
