// 文字动画器（AE 的 Text Animator），在 Canvas 2D 上逐字画。歌词动态排版、片名、字幕的进出场都用它。
// 成品动法（散开归位、进二退一、砸下来、换位滑入……，一行一个）在 textmoves.ts；什么时候用哪种看 docs/文字动法.md。
// 这个文件是它们底下的零件，想自己编动法时用。
//
// 和 AE 一样的概念：
//   一段字先排好版（TextBlock，排版在 textlayout.ts，只算一次），之后每帧只算动画。
//   一个动画器（TextAnimator）= 选择器（select）+ 一组属性。属性写的是「完全选中时」的样子，选中量 0 = 原样，1 = 属性值，
//   中间按比例（位置、旋转、模糊、字距加上去；缩放、透明度从 1 走向属性值；颜色在线性光里混）。几个动画器按顺序叠加。
//   属性可以是一个值，也可以逐字给：(g, L, t) => 值，g.char 是第几个字。每个字拉得不一样长、往不同方向散，就这么写。
//   一个动画器可以给几个选择器（数组），按各自的 mode 合起来：'add' 加、'sub' 减、'intersect' 乘、'min'、'max'、'diff' 差的绝对值；
//   第一个不看 mode。不给 select 就是全选。
// 全部是 t 的纯函数：起点、终点、偏移拿 kf(t, …) 打关键帧再传进来；抖动和换字只读传进来的 t。
// 字、平面元素传 shutterT(f.t, 0)（不被运动模糊糊掉）；想让飞过去的字带拖影就传 f.t，标了 hold 的动画器照样每帧只有一个样子。
//
// 用法：
//   const title = new TextBlock('文字动画器\nText Animator', { family: F.sans(700), size: 140, align: 'center', valign: 'middle' });
//   // render()：
//   const tc = shutterT(f.t, 0);
//   title.draw(c, W / 2, H / 2, tc, [
//     { select: settle({ t0: 0.2, from: 'start' }), position: (g) => [0, g.char % 2 ? 80 : -80], scale: [1, 3] },   // 位置和拉伸：连续地收
//     { hold: 12, select: settle({ t0: 0.2, seed: 4 }), charOffset: 5 },                                            // 换字：每秒 12 次，各自落定
//   ], { fill: '#f2ede3' });
//
// ── 排版 new TextBlock(text, style) ── 字体要先载入（场景 init() 之后用；建在字段里也行，第一次画时才排）
//   style.family      引擎字体名（F.sans(700)、F.tight(420)、F.mono(500)…），后面可以跟 @字重（'Lexend@300'）；中文自动落到思源
//   style.size        字号 px
//   style.fonts       逐字换字体：(第几个字, 字) => 字体，不同字体自动按 x 高对齐（textlayout.ts、textface.ts）
//   style.width       整行补到这么宽 px：行里有能伸缩的字就伸它，没有就整行缩放
//   style.tracking    字距 px（每两个字之间额外加），默认 0
//   style.lineHeight  行距（字号的倍数），默认 1.2
//   style.align       'left' | 'center' | 'right'：(x, y) 是每行的左端 / 中点 / 右端，默认 'left'
//   style.valign      (x, y) 在竖直方向对哪儿：'first' 第一行基线（默认）| 'top' 字顶 | 'middle' 整块中间 | 'bottom' 字底 | 'last' 末行基线
//   style.pivot       每个字旋转、缩放的中心在基线上方多高（字号的倍数），默认 0.36（中文和大写字母的视觉中心）
//   style.vertical    竖排：每行变成一列，从上往下排、列从右往左（第一列最右，列距 = lineHeight × size，字距照样加）。
//                     这时 align 管每列在竖直方向的对齐（'left' 顶、'center' 中、'right' 底），valign 管整块在水平方向：
//                     'first'（默认）第一列的中线在 x、'middle' 整块居中、'last' 最后一列的中线在 x。字一律立着排，标点不挪位
//   单位：'char' 字（中文一个字一个；空格不算）、'word' 词（英文按空格；中文按浏览器的分词词典，标点跟着前一个词）、'line' 行
//   .layout → { glyphs（每个字：ch、x 左边、y 基线、w 宽、line 行号、char / word / lineUnit 三种单位里的序号，空格是 -1）,
//              lines, count: { char, word, line }, top, bottom, left, right, width, height }（相对 (x, y)）
//   .count(unit)      单位数        .box(from, to, pad)  第几个字到第几个字的外框（贴方框、引线用）
//   .states(t, animators, paint)  每个字算好的状态（自己画、贴粒子、接形状层用；stateMatrix(s) 是它的变换）
//   .draw(c, x, y, t, animators = [], paint = {})
//   paint：{ fill = '#ffffff'（null 不填）, stroke, strokeWidth（不写按字号的 1/50）, strokeOver = false（描边默认在填充下面）,
//           hollow（只剩轮廓：true 或线宽 px）, opacity = 1, group = 'char', path, pathOffset = 0 }
//           group 是缩放 / 旋转 / 倾斜的中心按什么算（AE 的 Anchor Point Grouping）：
//           'char' 每个字自己、'word' 整个词、'line' 整行、'all' 整块（按 pivot 高度）
//           fill 也可以是 CanvasPattern / CanvasGradient（字里的网纹、渐变；这时动画器的 fill 不起作用，图案跟着每个字走）
//           path：沿路径排字（shape.ts 的 Path 或 Flat；路径坐标相对 draw 的 (x, y)，传 0, 0 就是画布坐标）。排好的横向位置变成沿路径的距离：块的 x = 0
//           落在路径上 pathOffset px 处（给它打帧，字就沿路径跑），每个字按自己中心那点的切线转；多行时后面的行往路径的法线方向挪。
//           闭合路径绕回。states() 返回的还是排版坐标，只有 draw() 沿路径画
//
// ── 动画器 TextAnimator ──（属性都可选，值是完全选中时的样子；标 * 的可以逐字给函数）
//   select       选择器或数组（下面一节）
//   hold         这个动画器的时间按步走，每秒几步（或 [几步, 从哪一刻数起]）：换字、明灭一跳一跳，别的动画器照样连续。
//                取能整除 60 的数（30、20、15、12、10、6），每步停的帧数才一样
//   position *   [dx, dy] px            scale *    倍数（数或 [sx, sy]，1 = 不变）     rotation *  弧度
//   group        这一个动画器绕什么缩放、旋转（不写跟 paint.group）    anchor *  不动点 [横向 0 左 – 1 右, 基线上方几个字号]
//   skew *       倾斜弧度（正 = 上端往右，像斜体）      skewAxis   倾斜方向（弧度，0 = 水平）
//   opacity *    0–1                    blur *     高斯模糊半径 px（逐字 filter，见性能）
//   tracking *   px：每个选中的字后面多出的距离，后面的字跟着挪；居中 / 右对齐的行会重新对齐（AE 的 Tracking Amount）
//   fill * / stroke  目标颜色（'#rrggbb'、'#rgb'、'rgb()'、'rgba()'），在线性光里混过去；原来没有描边时就从这个颜色起
//   strokeWidth  加的描边宽（不写又没有别处给宽度时，按字号的 1/50）
//   hollow *     选中的字只剩轮廓（true 或线宽 px）。是切换不是渐变：选中量到 0.5 才换。线宽不跟着拉伸变粗细
//   charOffset * 换字：沿字母表走几位（A→B→C，数字在 0–9 里转，大小写不变）；中文走相邻编码，偏旁多半相同，只落在字体里有的字上
//   face         选中的字换成这个字体（选中量到 0.5 才换）
//   reflow       换了字以后整行按新字宽重排（默认 true，行宽会跟着呼吸）；false 是字格不动、左边对齐（AE 的默认），
//                宽字压到隔壁、窄字空一块，但是整个词的轮廓从头到尾站得住
//   scramble     乱码：true（按字的种类换：大写、小写、数字、中文各用各的字表）或一个字符串（只用这些字）。
//                选中量就是这个字这一帧是乱码的概率。乱码前后没有关系，看不出「正在变对」，片名和歌词优先用 charOffset
//   scrambleRate 每秒换几次（默认 20）     seed  乱码种子
//
// ── 选择器参数（textselect.ts）── by：'char'（默认）| 'word' | 'line'；amount 选中量再乘的系数；mode 见上
//   range({ start = 0, end = 1, offset = 0, units = 'percent', shape = 'square', easeHigh = 0, easeLow = 0, smooth = 1, random, seed })
//     start / end / offset   0–1（units 'index' 时按单位个数），start > end 自动对调；偏移把整段一起挪，不绕回
//     shape                  'square' 方形 | 'rampUp' 上坡（起点前 0、终点后 1）| 'rampDown' 下坡 | 'triangle' 三角 | 'round' 圆 | 'smooth' 平滑
//                            每个单位取它占的那一小段上的平均值，所以范围动起来时选中量是连续的，不会一格一格跳
//     easeHigh / easeLow     -1–1（AE 的 Ease High / Ease Low ÷ 100）：正数 = 在 1 / 0 附近变化放慢（更柔），负数 = 更急
//     smooth                 只对 square：0 = 一个字要么全选要么不选，1 = 边上的字按覆盖比例（默认）
//     random / seed          按种子打乱单位顺序（AE 的 Randomize Order）
//   wiggly({ min = 0, max = 1, speed = 2, correlation = 0, phase = 0, seed = 0, mode = 'intersect' })
//     每个单位一条噪声，值在 min–max 之间，speed 每秒起伏几次；correlation 0 各抖各的，1 全都一起抖；phase 时间相位。
//     默认 mode 'intersect'：放在 range 后面就是「范围里的字才抖」（AE 默认 min / max 是 -100% / 100%，这里默认 0–1）
//   cascade({ t0, each = 0.05, dur = 0.5, ease = E.out, from = 'start', seed = 0, out = false })
//     第 k 个单位在 t0 + k · each 出发，dur 秒内选中量 1 → 0（进场：属性写成还没进来时的样子）；out: true 反过来 0 → 1（出场）。
//     from：'start' 从头 | 'end' 从尾 | 'center' 从中间往两边 | 'edges' 从两边往中间 | 'random' 按种子乱序
//   settle({ t0, dur, first = 0.3, from = 'random', ease, seed, out })
//     全体一起在 t0 出发，各自在不同时刻落定：最早的在 dur × first，最后一个正好在 dur。位移用 from: 'start'、换字用默认的随机，
//     两套先后分开，词就是「位置从左往右收，字母东一个西一个地对上」
//   count({ t0, rate = 20, dur, back = true, from, seed, out })
//     进二退一：露出的字数是 1 0 2 1 3 2 4 3 …，每个字都是亮一下、灭一下、再站住。没露出来的选中量是 1，配 opacity: 0。
//     dur 让它在这么多秒里打完（字多时一步出几个）；back: false 是普通打字机；out: true 倒着删
//   flicker({ t0, dur, rate = 20, level, seed, out })
//     各闪各的，从多半是暗的到越来越稳；level 固定稳定度就一直闪下去。配 opacity: 0
//
// 性能：排版只在第一次画时算（同一段字、同一套样式全局缓存）。每帧每个字一次 save / restore + fillText；
//   模糊用逐字的 Canvas filter（每个模糊的字单独开一层离屏；实测 210 px 的字 blur ≤ 28：1080p 每个约 0.2 ms，
//   4K（--scale 2）每个约 1.4 ms。几十个字同时大模糊时注意帧时间；模糊 < 0.05 px 时不开）。
//   空心字第一次用到时要算一次干净的轮廓：英文约 1 ms、中文 5–12 ms 一个，之后都走缓存。
// 限制：只按 \n 换行，不自动折行；逐字画没有连字（ligature），字偶距保留；竖排时字都立着、标点不挪位。
import { canDraw, font } from './type';
import { clamp, lerp, hash, mod, stepT } from './util';
import { css as cssColor, parseColor, toLinear, type RGBA } from './color';
import { Path, pathLength, pointAlong, type Flat } from './shape';
import { advance, CJK, faceHas, fillGlyph, HAN, matchSize, strokeGlyph, type Face, type Mat } from './textface';
import { layoutReady, type TextStyle, type TextUnit, type TGlyph, type TLayout } from './textlayout';
import { selectAmounts, type Selector } from './textselect';

export { layoutText } from './textlayout';
export type { TextAlign, TextStyle, TextUnit, TextVAlign, TGlyph, TLayout, TLine } from './textlayout';
export { autoDur, cascade, count, countAt, flicker, flickerAt, landAt, range, selectAmounts, settle, wiggly } from './textselect';
export type { CascadeOpts, CountOpts, FlickerOpts, Order, RangeOpts, RangeShape, Selector, SelectorFn, SelMode, SettleOpts, WigglyOpts } from './textselect';
export type { DrawnFace, Face } from './textface';

/** 属性值：一个数，或者逐字给。 */
export type Val<T> = T | ((g: TGlyph, L: TLayout, t: number) => T);
type Group = 'char' | 'word' | 'line' | 'all';

export interface TextAnimator {
  select?: Selector | readonly Selector[];
  hold?: number | readonly [rate: number, from: number];
  position?: Val<readonly [number, number]>;
  scale?: Val<number | readonly [number, number]>;
  rotation?: Val<number>;
  group?: Group;
  anchor?: Val<readonly [number, number]>;
  skew?: Val<number>;
  skewAxis?: number;
  opacity?: Val<number>;
  blur?: Val<number>;
  tracking?: Val<number>;
  fill?: Val<string>;
  stroke?: string;
  strokeWidth?: number;
  hollow?: Val<boolean | number>;
  charOffset?: Val<number>;
  face?: Face;
  reflow?: boolean;
  scramble?: boolean | string;
  scrambleRate?: number;
  seed?: number;
}

export interface TextPaint {
  fill?: string | CanvasPattern | CanvasGradient | null;
  stroke?: string;
  strokeWidth?: number;
  strokeOver?: boolean;
  hollow?: boolean | number;
  opacity?: number;
  group?: Group;
  /** Set the text along this path (see the top of the file). */
  path?: Path | Flat;
  /** Where the block's x = 0 sits along the path, px. */
  pathOffset?: number;
}

/** A glyph ready to draw: (x, y) its centre on the baseline after tracking, (px, py) the pivot, then the animated values. */
export interface GlyphState {
  g: TGlyph;
  ch: string;
  /** 眼前这个字的字体、大小、宽（换过字就和 g 里的不一样）。 */
  face: Face;
  size: number;
  w: number;
  x: number;
  y: number;
  px: number;
  py: number;
  dx: number;
  dy: number;
  sx: number;
  sy: number;
  rot: number;
  skew: number;
  skewAxis: number;
  alpha: number;
  blur: number;
  fill: string | CanvasPattern | CanvasGradient | null;
  stroke: string | null;
  strokeWidth: number;
  /** 空心字的线宽 px，0 = 实心。 */
  hollow: number;
}

// ---------------------------------------------------------------- 颜色：在线性光里混

/** CSS 颜色 → 线性光的 [r, g, b, 不透明度]；认不出来是 null。 */
function light(s: string): RGBA | null {
  const c = parseColor(s);
  return c && [toLinear(c[0]), toLinear(c[1]), toLinear(c[2]), c[3]];
}
/** base 往 target 走 a；没有底色就直接是 target。 */
function mixInto(base: RGBA | null, target: string, a: number): RGBA | null {
  const B = light(target);
  if (!B || !base) return base ?? B;
  return base.map((v, i) => lerp(v, B[i]!, clamp(a))) as RGBA;
}

// ---------------------------------------------------------------- 换字

/** Common Chinese characters a Chinese glyph scrambles through (all in GB2312; make_fonts_zh.py picks them up). */
export const SCRAMBLE_ZH = '的一是不了人我在有他这中大来上个国到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可她里后小么心多天而能好都然没日于起还发成事只作当想看文无开手十用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东';
const AZ = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', az = 'abcdefghijklmnopqrstuvwxyz', DIGITS = '0123456789';
const SC_UPPER = AZ.replace('I', ''), SC_LOWER = az.replace('l', ''), SC_SYM = '#$%&*+=<>/?!@';

/** Character set a glyph scrambles through, by its kind (null: it stays). */
function scrambleSet(ch: string): string | null {
  if (/^[A-Z]$/.test(ch)) return SC_UPPER;
  if (/^[a-z]$/.test(ch)) return SC_LOWER;
  if (/^[0-9]$/.test(ch)) return DIGITS;
  if (HAN.test(ch)) return SCRAMBLE_ZH;
  if (/^[!-~]$/.test(ch)) return SC_SYM;
  return null;
}

/** 按编码走的文字区：汉字（基本区、扩展 A）、平假名、片假名、谚文、希腊、西里尔（大小写各自成段）。 */
const BLOCKS: readonly (readonly [number, number])[] = [[0x4e00, 0x9fff], [0x3400, 0x4dbf], [0x3041, 0x3096], [0x30a1, 0x30fa], [0xac00, 0xd7a3],
  [0x391, 0x3a9], [0x3b1, 0x3c9], [0x410, 0x42f], [0x430, 0x44f]];

/**
 * 沿编码走 n 位，只数 has 说有的字，字体里没有的跳过去。A–Z、a–z、0–9 各自绕圈；汉字、假名、谚文走相邻编码
 * （编码按部首排，所以偏旁多半相同，像是差一点就对了），走到这一区的头就折回来。别的字符不变。
 */
export function shiftChar(ch: string, n: number, has: (ch: string) => boolean = () => true): string {
  if (!n) return ch;
  for (const set of [AZ, az, DIGITS]) {
    const i = ch.length === 1 ? set.indexOf(ch) : -1;
    if (i < 0) continue;
    const ring = Array.from(set).filter((c) => c === ch || has(c));
    return ring[mod(ring.indexOf(ch) + n, ring.length)]!;
  }
  const cp = ch.codePointAt(0)!, b = BLOCKS.find(([lo, hi]) => cp >= lo && cp <= hi);
  if (!b) return ch;
  for (const d of [Math.sign(n), -Math.sign(n)]) {
    let left = Math.abs(n);
    for (let c = cp + d; c >= b[0] && c <= b[1] && Math.abs(c - cp) < 2000; c += d) {
      const s = String.fromCodePoint(c);
      if (has(s) && --left === 0) return s;
    }
  }
  return ch;
}

// ---------------------------------------------------------------- 每帧的计算

/** 每个字累积下来的动画值。 */
interface Work {
  paint: TextPaint;
  dx: Float32Array; dy: Float32Array; sx: Float32Array; sy: Float32Array; rot: Float32Array; skew: Float32Array; skewAxis: Float32Array;
  alpha: Float32Array; blur: Float32Array; track: Float32Array; offset: Float32Array; strokeWidth: Float32Array; hollow: Float32Array;
  chars: string[];
  faces: (Face | null)[];
  /** 换过字的字要不要带着整行重排。 */
  reflow: boolean[];
  fills: (RGBA | null)[] | null;
  strokes: (RGBA | null)[] | null;
  /** 有自己的不动点的动画器：等字距和字宽定了再折算成位移。 */
  pins: { a: TextAnimator; t: number; k: Float32Array; m: [number, number, number][] }[];
}

const baseFill = (p: TextPaint) => (p.fill === undefined ? '#ffffff' : p.fill);
const autoStroke = (L: TLayout) => Math.max(1, L.style.size / 50);
const lineWidthOf = (h: boolean | number | undefined, L: TLayout) => (h === true ? autoStroke(L) : h || 0);

function startWork(L: TLayout, paint: TextPaint): Work {
  const N = L.glyphs.length, zero = () => new Float32Array(N), one = () => new Float32Array(N).fill(1);
  return {
    paint, dx: zero(), dy: zero(), sx: one(), sy: one(), rot: zero(), skew: zero(), skewAxis: zero(), alpha: one(), blur: zero(), track: zero(), offset: zero(),
    strokeWidth: zero().fill(paint.strokeWidth ?? (paint.stroke ? autoStroke(L) : 0)), hollow: zero().fill(lineWidthOf(paint.hollow, L)),
    chars: L.glyphs.map((g) => g.ch), faces: new Array(N).fill(null), reflow: new Array(N).fill(true), fills: null, strokes: null, pins: [],
  };
}

const at = <T>(v: Val<T> | undefined, g: TGlyph, L: TLayout, t: number, none: T): T => (v === undefined ? none : typeof v === 'function' ? (v as (g: TGlyph, L: TLayout, t: number) => T)(g, L, t) : v);
const NONE = [0, 0] as const;

/** 把一个动画器加到每个字上。 */
function applyAnimator(A: TextAnimator, L: TLayout, t0: number, S: Work) {
  const t = A.hold === undefined ? t0 : typeof A.hold === 'number' ? stepT(t0, A.hold) : stepT(t0, A.hold[0], A.hold[1]);
  const amounts = selectAmounts(A.select, L, t), G = L.glyphs, fill0 = baseFill(S.paint);
  const pin = A.group || A.anchor ? { a: A, t, k: amounts, m: G.map(() => [1, 1, 0] as [number, number, number]) } : null;
  if (pin) S.pins.push(pin);
  if (A.fill && !S.fills) S.fills = G.map(() => (typeof fill0 === 'string' ? light(fill0) : null));
  if (A.stroke && !S.strokes) S.strokes = G.map(() => (S.paint.stroke ? light(S.paint.stroke) : null));
  const width = A.strokeWidth ?? (A.stroke && !S.paint.stroke && !S.paint.strokeWidth ? autoStroke(L) : 0);
  const swaps = A.charOffset !== undefined || A.face !== undefined || !!A.scramble;
  for (const g of G) {
    const i = g.i, k = amounts[i]!;
    if (k === 0) continue;
    if (A.tracking) S.track[i] += k * at(A.tracking, g, L, t, 0);
    if (g.space) continue;                              // 空格只管字距
    if (A.position) { const p = at(A.position, g, L, t, NONE); S.dx[i] += k * p[0]; S.dy[i] += k * p[1]; }
    if (A.scale !== undefined) {
      const s = at(A.scale, g, L, t, 1), x = lerp(1, typeof s === 'number' ? s : s[0], k), y = lerp(1, typeof s === 'number' ? s : s[1], k);
      S.sx[i] *= x; S.sy[i] *= y;
      if (pin) { pin.m[i]![0] = x; pin.m[i]![1] = y; }
    }
    if (A.rotation) { const r = k * at(A.rotation, g, L, t, 0); S.rot[i] += r; if (pin) pin.m[i]![2] = r; }
    if (A.skew) { S.skew[i] += k * at(A.skew, g, L, t, 0); if (A.skewAxis !== undefined) S.skewAxis[i] = A.skewAxis; }
    if (A.opacity !== undefined) S.alpha[i] *= lerp(1, at(A.opacity, g, L, t, 1), k);
    if (A.blur) S.blur[i] += k * at(A.blur, g, L, t, 0);
    if (width) S.strokeWidth[i] += k * width;
    if (A.fill && S.fills && typeof fill0 === 'string') S.fills[i] = mixInto(S.fills[i]!, at(A.fill, g, L, t, ''), k);
    if (A.stroke && S.strokes) S.strokes[i] = mixInto(S.strokes[i]!, A.stroke, k);
    if (A.hollow !== undefined && k >= 0.5) S.hollow[i] = lineWidthOf(at(A.hollow, g, L, t, false), L);
    if (swaps && swapGlyph(A, g, L, t, k, S)) S.reflow[i] = A.reflow ?? true;
  }
}

/** 换字、换字体、乱码。返回这个字这一帧真的换了没有。 */
function swapGlyph(A: TextAnimator, g: TGlyph, L: TLayout, t: number, k: number, S: Work): boolean {
  const n = k * at(A.charOffset, g, L, t, 0), face = A.face !== undefined && k >= 0.5;
  S.offset[g.i] += n;
  if (face) S.faces[g.i] = A.face!;
  return (A.scramble ? scrambleGlyph(A, g, t, k, S) : false) || face || n !== 0;
}

function scrambleGlyph(A: TextAnimator, g: TGlyph, t: number, k: number, S: Work): boolean {
  const step = Math.round(t * (A.scrambleRate ?? 20) + 1e-6), seed = A.seed ?? 0;
  if (hash(g.i, step, seed, 7) >= k) return false;
  const set = typeof A.scramble === 'string' ? A.scramble : scrambleSet(g.ch);
  if (!set) return false;
  const arr = Array.from(set);
  S.chars[g.i] = arr[Math.floor(hash(g.i, step, seed, 11) * arr.length)]!;
  return true;
}

interface Shown { ch: string; face: Face; size: number; w: number }

/** 每个字眼前显示的是哪个字、用哪个字体、多大多宽。没换过的就是排版里的。 */
function shownGlyphs(L: TLayout, S: Work): Shown[] {
  const st = L.style, caps = !/\p{Ll}/u.test(L.text);
  const sizeIn = (f: Face, ch: string) => (typeof f === 'string' && CJK.test(ch) ? 1000 : matchSize(f, st.family, 1000, caps));
  return L.glyphs.map((g) => {
    const i = g.i, n = Math.round(S.offset[i]!);
    if (g.space || (!n && S.chars[i] === g.ch && !S.faces[i])) return { ch: g.ch, face: g.face, size: g.size, w: g.w };
    let face = S.faces[i] ?? g.face;
    const drawn = typeof face === 'string' ? null : face, wide = g.stretch > 0 && drawn?.stretchy?.(g.ch);
    const has = (c: string) => (drawn ? drawn.has(c) && (!wide || drawn.stretchy!(c)) : canDraw(face as string, c));
    const ch = shiftChar(S.chars[i]!, n, has);
    if (!faceHas(face, ch) && !(typeof face === 'string' && canDraw(face, ch))) face = st.family;
    const size = face === g.face ? g.size : (g.size * sizeIn(face, ch)) / sizeIn(g.face, g.ch);
    return { ch, face, size, w: advance(face, size, ch, g.stretch) };
  });
}

/** 每个字往后挪多少：动画出来的字距，加上换字以后多出来（少掉）的宽度。伸长的字换了字也占原来的格子。 */
function shifts(L: TLayout, S: Work, shown: Shown[]): Float32Array {
  const out = new Float32Array(L.glyphs.length), vert = L.style.vertical, align = L.style.align;
  for (const l of L.lines) {
    let cum = 0;
    for (let i = l.from; i < l.to; i++) {
      const g = L.glyphs[i]!;
      out[i] = cum;
      if (i < l.to - 1) cum += S.track[i]!;
      if (!vert && S.reflow[i] && !g.stretch) cum += shown[i]!.w - g.w;
    }
    const fix = align === 'center' ? -cum / 2 : align === 'right' ? -cum : 0;
    if (fix) for (let i = l.from; i < l.to; i++) out[i] += fix;
  }
  return out;
}

/** 每个字的缩放、旋转中心（分组见 paint.group）。 */
function pivots(L: TLayout, S: Work, shift: Float32Array, shown: Shown[], grp: Group): [number, number][] {
  const vert = L.style.vertical, ph = L.style.pivot * L.style.size;
  const cx = (g: TGlyph) => (vert ? g.x + g.w / 2 : g.x + shift[g.i]! + shown[g.i]!.w / 2), cy = (g: TGlyph) => g.y + (vert ? shift[g.i]! : 0) - ph;
  if (grp === 'char') return L.glyphs.map((g) => [cx(g), cy(g)]);
  const id = (g: TGlyph) => (grp === 'word' ? g.word : grp === 'line' ? g.lineUnit : 0), box = new Map<number, [number, number]>();
  for (const g of L.glyphs) {
    if (g.space) continue;
    // the group's extent along the text direction: x across a line, the glyph centres down a column
    const a0 = vert ? cy(g) : g.x + shift[g.i]!, a1 = vert ? a0 : a0 + shown[g.i]!.w, b = box.get(id(g));
    if (b) { b[0] = Math.min(b[0], a0); b[1] = Math.max(b[1], a1); } else box.set(id(g), [a0, a1]);
  }
  return L.glyphs.map((g) => {
    const b = box.get(id(g));
    if (g.space || !b) return [cx(g), cy(g)];
    const mid = (b[0] + b[1]) / 2;
    if (grp === 'all') return vert ? [(L.left + L.right) / 2, (L.top + L.bottom) / 2] : [mid, (L.top + L.bottom) / 2];
    return vert ? [cx(g), mid] : [mid, cy(g)];
  });
}

/**
 * 有自己不动点的动画器：绕 p 做变换 M，等于绕这个字平常的中心 p0 做 M、再挪 (I − M)(p − p0)。把这段位移加进 dx、dy。
 */
function applyPins(L: TLayout, S: Work, shift: Float32Array, shown: Shown[], base: [number, number][]) {
  const vert = L.style.vertical, left = (g: TGlyph) => g.x + (vert ? 0 : shift[g.i]!), foot = (g: TGlyph) => g.y + (vert ? shift[g.i]! : 0);
  for (const { a, t, k, m } of S.pins) {
    const grp = a.group ?? S.paint.group ?? 'char', own = pivots(L, S, shift, shown, grp), ends = new Map<number, [number, number]>();
    const id = (g: TGlyph) => (grp === 'char' ? g.i : grp === 'word' ? g.word : grp === 'line' ? g.lineUnit : 0);
    if (a.anchor) for (const g of L.glyphs) {
      if (g.space) continue;
      const x0 = left(g), x1 = x0 + shown[g.i]!.w, e = ends.get(id(g));
      if (e) { e[0] = Math.min(e[0], x0); e[1] = Math.max(e[1], x1); } else ends.set(id(g), [x0, x1]);
    }
    for (const g of L.glyphs) {
      const i = g.i, [sx, sy, rot] = m[i]!;
      if (g.space || k[i] === 0 || (sx === 1 && sy === 1 && !rot)) continue;
      let [px, py] = own[i]!;
      if (a.anchor) { const [u, h] = at(a.anchor, g, L, t, [0.5, L.style.pivot] as const), e = ends.get(id(g))!; px = lerp(e[0], e[1], u); py = foot(g) - h * L.style.size; }
      const vx = px - base[i]![0], vy = py - base[i]![1], cs = Math.cos(rot), sn = Math.sin(rot);
      S.dx[i] += vx - (cs * sx * vx - sn * sy * vy);
      S.dy[i] += vy - (sn * sx * vx + cs * sy * vy);
    }
  }
}

/** 一个字自己的变换（位移、旋转、倾斜、缩放），[a, b, c, d, e, f]，把排版坐标变到块的坐标。 */
export function stateMatrix(s: GlyphState): Mat {
  let a = 1, b = 0, c = 0, d = 1;
  const mul = (a2: number, b2: number, c2: number, d2: number) => { const [p, q, r, u] = [a, b, c, d]; a = p * a2 + r * b2; b = q * a2 + u * b2; c = p * c2 + r * d2; d = q * c2 + u * d2; };
  const turn = (r: number) => mul(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r));
  if (s.rot) turn(s.rot);
  if (s.skew) {
    if (s.skewAxis) turn(s.skewAxis);
    mul(1, 0, -Math.tan(clamp(s.skew, -1.5, 1.5)), 1);
    if (s.skewAxis) turn(-s.skewAxis);
  }
  mul(s.sx, 0, 0, s.sy);
  return [a, b, c, d, s.px + s.dx - a * s.px - c * s.py, s.py + s.dy - b * s.px - d * s.py];
}

// ---------------------------------------------------------------- TextBlock

/**
 * A block of animated text: laid out once (lazily, on first use), then states() / draw() per frame.
 * See the top of the file for the style, animators and selectors.
 */
export class TextBlock {
  private L: TLayout | null = null;
  constructor(readonly text: string, readonly style: TextStyle) {}

  get layout(): TLayout {
    if (this.L) return this.L;
    const [L, ready] = layoutReady(this.text, this.style);
    if (ready) this.L = L; // kept once the fonts were there
    return L;
  }
  count(unit: TextUnit): number { return this.layout.count[unit]; }

  /** 第 from 个字到第 to 个字（不含）的外框，从字顶到基线，四边再放 pad px；相对 draw 的 (x, y)。序号数空格、不数换行。 */
  box(from = 0, to = Infinity, pad = 0): { x: number; y: number; w: number; h: number } {
    const G = this.layout.glyphs.slice(from, to).filter((g) => !g.space);
    if (!G.length) return { x: 0, y: 0, w: 0, h: 0 };
    const x0 = Math.min(...G.map((g) => g.x)), x1 = Math.max(...G.map((g) => g.x + g.w)), y1 = Math.max(...G.map((g) => g.y));
    const y0 = Math.min(...G.map((g) => g.y)) - this.layout.cap;
    return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
  }

  /** Every glyph's state at t (whitespace included, flagged g.space). */
  states(t: number, anims: readonly TextAnimator[] = [], paint: TextPaint = {}): GlyphState[] {
    const L = this.layout, S = startWork(L, paint), vert = L.style.vertical, fill0 = baseFill(paint);
    for (const A of anims) applyAnimator(A, L, t, S);
    const shown = shownGlyphs(L, S), shift = shifts(L, S, shown), pivot = pivots(L, S, shift, shown, paint.group ?? 'char');
    if (S.pins.length) applyPins(L, S, shift, shown, pivot);
    return L.glyphs.map((g) => {
      const i = g.i, v = shown[i]!, f = S.fills?.[i], k = S.strokes?.[i];
      return {
        g, ch: v.ch, face: v.face, size: v.size, w: v.w, x: g.x + (vert ? g.w / 2 : shift[i]! + v.w / 2), y: g.y + (vert ? shift[i]! : 0), px: pivot[i]![0], py: pivot[i]![1],
        dx: S.dx[i]!, dy: S.dy[i]!, sx: S.sx[i]!, sy: S.sy[i]!, rot: S.rot[i]!, skew: S.skew[i]!, skewAxis: S.skewAxis[i]!,
        alpha: clamp(S.alpha[i]!), blur: Math.max(0, S.blur[i]!), hollow: S.hollow[i]!,
        fill: f ? cssColor(f) : fill0, stroke: k ? cssColor(k) : paint.stroke ?? null, strokeWidth: Math.max(0, S.strokeWidth[i]!),
      };
    });
  }

  /** Draw at (x, y) (see style.align / valign) in the context's current transform. */
  draw(c: CanvasRenderingContext2D, x: number, y: number, t: number, anims: readonly TextAnimator[] = [], paint: TextPaint = {}): GlyphState[] {
    const S = this.states(t, anims, paint);
    c.save();
    c.translate(x, y);
    c.textAlign = 'center';
    c.textBaseline = 'alphabetic';
    c.letterSpacing = '0px';
    c.lineJoin = 'round';
    const base = c.globalAlpha * clamp(paint.opacity ?? 1), place = paint.path ? alongPath(paint.path, paint.pathOffset ?? 0) : null;
    let css = '';
    for (const s of S) {
      const al = base * s.alpha;
      if (s.g.space || al < 1 / 512 || Math.abs(s.sx * s.sy) < 1e-6) continue;
      if (typeof s.face === 'string') { const f = font(s.face, s.size); if (f !== css) c.font = css = f; }
      c.save();
      place?.(c, s.x);
      c.globalAlpha = al;
      if (s.blur > 0.05) c.filter = `blur(${s.blur.toFixed(2)}px)`;
      drawGlyph(c, s, !!paint.strokeOver);
      c.restore();
    }
    c.restore();
    return S;
  }
}

/** 沿路径排字：把画布的原点搬到这个字在路径上的位置，方向跟着切线。 */
function alongPath(path: Path | Flat, offset: number): ((c: CanvasRenderingContext2D, x: number) => void) | null {
  const flat = path instanceof Path ? path.flat(0.5) : path, len = pathLength(flat), closed = !!flat[0]?.closed;
  if (!(len > 0)) return null;
  return (c, x) => {
    // the glyph's centre x becomes a distance along the path; its own frame turns with the tangent there
    // past the ends of an open path the glyphs carry on along the end tangents (they don't pile up on the end point)
    const d = offset + x, P = pointAlong(flat, d / len, closed);
    if (!closed && (d < 0 || d > len)) { const ex = d < 0 ? d : d - len; P.x += Math.cos(P.angle) * ex; P.y += Math.sin(P.angle) * ex; }
    c.translate(P.x, P.y);
    c.rotate(P.angle);
    c.translate(-x, 0);
  };
}

const UPRIGHT: Mat = [1, 0, 0, 1, 0, 0];
function drawGlyph(c: CanvasRenderingContext2D, s: GlyphState, strokeOver: boolean) {
  const m = stateMatrix(s), { face, size, ch, x, y, w } = s, stretch = s.g.stretch;
  if (s.hollow > 0) {
    c.strokeStyle = s.fill ?? s.stroke ?? '#ffffff';
    if (strokeGlyph(c, face, size, ch, stretch, x, y, w, m, s.hollow)) return;
    c.transform(...m);          // 系统字体拿不到轮廓：线宽按平均缩放折算，笔画重叠处的线会露出来
    c.lineWidth = s.hollow / Math.sqrt(Math.abs(s.sx * s.sy));
    c.strokeText(ch, x, y);
    return;
  }
  c.transform(...m);
  const stroke = () => {
    if (!s.stroke || s.strokeWidth <= 0) return;
    c.strokeStyle = s.stroke;
    // 描边露在外面（在填充上面，或者没有填充）时用并好的轮廓；藏在填充底下时 strokeText 就够，也更快
    if ((strokeOver || !s.fill || typeof face !== 'string') && strokeGlyph(c, face, size, ch, stretch, x, y, w, UPRIGHT, s.strokeWidth)) return;
    c.lineWidth = s.strokeWidth;
    c.strokeText(ch, x, y);
  };
  if (!strokeOver) stroke();
  if (s.fill) { c.fillStyle = s.fill; fillGlyph(c, face, size, ch, stretch, x, y, w); }
  if (strokeOver) stroke();
}
