// 一个字用什么样子：哪个字体、多大、多宽、怎么画。排版（textlayout.ts）和文字动画器（textanim.ts）共用。
//
// 字体（Face）有两种写法，一行里可以逐字混用：
//   'InterTight@380'   type.ts 登记过的字体名，@ 后面是字重（可变字体）；F.tight(380)、F.sans(700) 给的就是这种名字
//   DrawnFace          代码画出来的字形（拉宽的像素字、直线切角的哥特体……，现成的在 library/kit/glyphs.ts）
//
// 混排怎么对齐：同样的字号，各家小写 x 的高从 0.39 到 0.59 个字号都有，直接并排会一大一小。matchSize 换算出「看着一样大」
//   的字号：文字里有小写就按 x 高对齐，全是大写和数字就按大写的高对齐。汉字、假名、谚文不缩放，几款中文字体的字面和中线本来就对得上
//   （实测相差不到 0.03 个字号）。
//
// 空心字（glyphOutline）：浏览器的 strokeText 会把笔画重叠处的线也描出来（可变字体、思源、像素字都有重叠），看着像没做完。
//   这里先把一个字的各块轮廓并成一条干净的外轮廓再描，每个字只算一次。不是引擎登记的字体拿不到轮廓，退回 strokeText。
import { canDraw, font, glyphCommands, hasGlyph, splitFace } from './type';
import { Path, type PathCmd } from './shape';
import { flatPath2D, mergedOutline } from './pathops';

/** 代码画的一套字形。单位是 x 高（小写 x 的高 = 1），y 向下，基线在 0。 */
export interface DrawnFace {
  /** 名字：排版和轮廓缓存的键，不要重名。 */
  name: string;
  /** 有没有这个字；没有的字改用整行的字体。 */
  has(ch: string): boolean;
  /** 步进宽。stretch 是横梁伸到多长，只对能伸缩的字有意义。 */
  advance(ch: string, stretch: number): number;
  /** 闭合多边形的路径命令，按 nonzero 填：外轮廓一个方向，洞是反方向。 */
  path(ch: string, stretch: number): PathCmd[];
  /** 能伸缩的字：给了整行宽度（TextStyle.width）就伸它来补齐。 */
  stretchy?(ch: string): boolean;
  /** 横梁平时多长、最短、最长。 */
  stretch?: { rest: number; min: number; max: number };
}
export type Face = string | DrawnFace;

/** 汉字。 */
export const HAN = /\p{Script=Han}/u;
/** 占满字框的字：汉字、假名、谚文。混排时不按 x 高缩放，动起来位移按整个字号算。 */
export const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export const faceName = (f: Face) => (typeof f === 'string' ? f : f.name);

let mctx: CanvasRenderingContext2D | null = null;
/** 量字用的画布上下文（整个引擎的文字排版共用一个）。 */
export const measureCtx = () => (mctx ??= document.createElement('canvas').getContext('2d')!);
/** 这个字体载入好了吗（没载入时量出来的是系统字体的宽，不能缓存）。 */
export const faceReady = (f: Face, text = 'M') => typeof f !== 'string' || typeof document === 'undefined' || !document.fonts || document.fonts.check(font(f, 100), text);

const advances = new Map<string, number>();
/** 一个字的步进宽（px）。size：字体是字号，代码画的字形是 x 高的像素数（matchSize 给的就是这个）。 */
export function advance(face: Face, size: number, ch: string, stretch = 0): number {
  if (typeof face !== 'string') return face.advance(ch, stretch) * size;
  const key = `${size}\u0000${face}\u0000${ch}`, hit = advances.get(key);
  if (hit !== undefined) return hit;
  const c = measureCtx();
  c.font = font(face, size);
  const w = c.measureText(ch).width;
  if (faceReady(face, ch)) { if (advances.size > 8192) advances.clear(); advances.set(key, w); }
  return w;
}

const heights = new Map<string, { x: number; cap: number }>();
/** 小写 x、大写 H 的高，单位是字号。 */
export function faceHeights(face: string): { x: number; cap: number } {
  const hit = heights.get(face);
  if (hit) return hit;
  const c = measureCtx();
  c.font = font(face, 1000);
  const h = { x: c.measureText('x').actualBoundingBoxAscent / 1000 || 0.5, cap: c.measureText('H').actualBoundingBoxAscent / 1000 || 0.7 };
  if (faceReady(face)) heights.set(face, h);
  return h;
}

/** 混在 base（字号 size）里的 face 要多大才一样高。caps：整段没有小写字母，改按大写的高对齐。 */
export function matchSize(face: Face, base: string, size: number, caps = false): number {
  const b = faceHeights(base);
  if (typeof face !== 'string') return size * b.x;
  if (splitFace(face)[0] === splitFace(base)[0]) return size;
  const f = faceHeights(face);
  return size * (caps ? b.cap / f.cap : b.x / f.x);
}

/** face 自己画得出 ch 吗（不算中文替身；不是引擎登记的字体查不了，算画得出）。 */
export const faceHas = (face: Face, ch: string): boolean => (typeof face === 'string' ? hasGlyph(face, ch) !== false : face.has(ch));

// ---------------------------------------------------------------- 轮廓和画法

/** 轮廓按这个大小算一次（1 个字号或 1 个 x 高 = 1000 单位），用时再缩放。 */
const UNIT = 1000;
const fills = new Map<string, Path2D>(), outlines = new Map<string, Path2D | null>();
const glyphKey = (face: Face, ch: string, stretch: number) => `${faceName(face)}\u0000${ch}\u0000${typeof face === 'string' ? 0 : Math.round(stretch * 100)}`;

function commands(face: Face, ch: string, stretch: number): PathCmd[] | null {
  if (typeof face === 'string') return canDraw(face, ch) ? (glyphCommands(face, ch, UNIT) as PathCmd[] | null) : null;
  const s = (v: number) => v * UNIT;
  return face.path(ch, stretch).map((c) => (c.type === 'Z' ? c : c.type === 'C' ? { ...c, x1: s(c.x1), y1: s(c.y1), x2: s(c.x2), y2: s(c.y2), x: s(c.x), y: s(c.y) }
    : c.type === 'Q' ? { ...c, x1: s(c.x1), y1: s(c.y1), x: s(c.x), y: s(c.y) } : { ...c, x: s(c.x), y: s(c.y) }));
}

/** 一个字并好的外轮廓（UNIT 单位，原点在字的左边、基线上）；拿不到轮廓返回 null。 */
export function glyphOutline(face: Face, ch: string, stretch = 0): Path2D | null {
  const key = glyphKey(face, ch, stretch);
  let p = outlines.get(key);
  if (p === undefined) {
    const cs = commands(face, ch, stretch);
    p = cs && cs.length ? flatPath2D(mergedOutline([new Path(cs).flat(0.6)], 'add', 'nonzero', 9)) : null;
    if (outlines.size > 2048) outlines.clear();
    outlines.set(key, p);
  }
  return p;
}

/** 2D 变换 [a, b, c, d, e, f]，和 canvas 的 transform() 同一个顺序。 */
export type Mat = readonly [number, number, number, number, number, number];

/**
 * 画一个实心字：中线在 cx、基线在 y，w 是它的步进宽，用 c 当前的 fillStyle 和变换。
 * 字体类的字要先把 c.font 设成 font(face, size)、textAlign 设成 'center'（逐字设很慢，由调用方在换字体时设一次）。
 */
export function fillGlyph(c: CanvasRenderingContext2D, face: Face, size: number, ch: string, stretch: number, cx: number, y: number, w: number) {
  if (typeof face === 'string') { c.fillText(ch, cx, y); return; }
  const key = glyphKey(face, ch, stretch);
  let p = fills.get(key);
  if (!p) {
    p = flatPath2D(new Path(commands(face, ch, stretch)!).flat(0.6));
    if (fills.size > 2048) fills.clear();
    fills.set(key, p);
  }
  c.save();
  c.translate(cx - w / 2, y);
  c.scale(size / UNIT, size / UNIT);
  c.fill(p);
  c.restore();
}

/**
 * 画一个空心字：只描外轮廓，线宽 lw 不跟着字的拉伸变粗细。m 是这个字自己的变换（拉伸、旋转、位移），c 当前的变换里不要再带它。
 * 返回 false：拿不到轮廓（不是引擎登记的字体），没画。
 */
export function strokeGlyph(c: CanvasRenderingContext2D, face: Face, size: number, ch: string, stretch: number, cx: number, y: number, w: number, m: Mat, lw: number): boolean {
  const p = glyphOutline(face, ch, stretch);
  if (!p) return false;
  const k = size / UNIT, x = cx - w / 2, q = new Path2D();
  q.addPath(p, { a: m[0] * k, b: m[1] * k, c: m[2] * k, d: m[3] * k, e: m[0] * x + m[2] * y + m[4], f: m[1] * x + m[3] * y + m[5] });
  c.lineWidth = lw;
  c.stroke(q);
  return true;
}
