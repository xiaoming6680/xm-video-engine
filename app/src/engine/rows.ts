// 一行写一段字：内容、位置、字体、怎么进来、停多久、怎么走。镜头表的 words 里直接列，不用自己排版、算时间、写画布代码：
//
//   words: [
//     { text: 'NIGHT SIGNAL', at: [120, 860], size: 150, face: '55wg5555g5', move: 'scatter', from: 0.1, out: 'drop', till: 1.8 },
//     { text: '夜航信号', at: [124, 950], size: 56, face: 'CCkC', move: 'cross', from: 0.25 },
//     { lyric: 12, at: [960, 980], align: 'center', size: 64, move: 'scatter' },          // 第 12 行歌词：唱到哪个词，哪个词进来
//   ]
//   words: (g) => g.lyricRows({ at: [960, 980], align: 'center', size: 60 })                // 这个镜头里唱到的每一行
//
// 歌词只写行号：内容由引擎从 data/lyrics.json 取，不用打开歌词文件，也不会进对话。
// face  一串代号，一个代号管一个字，不够长就重复最后一个：1–6 正文由细到粗，p 像素字，w 拉宽的像素字，g 哥特体，o 圆角宽体，
//       i 衬线斜体；中文 c 宋体、C 粗宋、h 黑体、k 像素字。也可以写一个字体名（'InterTight@700'、'NotoSansSC-900'）。
//       怎么混才好看：形状可以各样，粗细要接近（像素字、哥特体配 5；中文像素字配 C）；一个词最多插一个 w、一个 g；挨着的数字用同一种（docs/文字动法.md）
// move  进场（textmoves.ts）：scatter 散开归位 | step 边数边对上 | type 进二退一打出来 | slam 砸下来 | cross 换位滑入（中文短句首选）|
//       flick 各闪各的 | swap 轮流亮 | pop 直接到（默认）
// out   离场：cut（默认）| stretch 拉长飞散 | untype 倒着删 | drop 各掉各的 | burn 变红烧掉。till 是开始走的时刻，不写就一直在
// from、till 是镜头自己的秒。at 是第一行基线的左端（align 'center' / 'right' 时是中点 / 右端），可以是 (t) => [x, y]。
import type { Prop } from './layers';
import type { Lyrics } from './lyrics';
import { mix } from './glyphs';
import { TextBlock, type TextStyle } from './textanim';
import { life, sung, type Enter, type EnterOpts, type Exit } from './textmoves';
import { F } from './type';

export interface TextRow {
  text?: string;
  /** 第几行歌词，从 0 数。 */
  lyric?: number;
  /** 歌词写翻译那一行（lyrics.json 的 zh）。 */
  translated?: boolean;
  at: Prop<readonly [number, number]>;
  size?: number;
  face?: string;
  align?: TextStyle['align'];
  valign?: TextStyle['valign'];
  /** 整行补到这么宽（px）。 */
  width?: number;
  tracking?: number;
  lineHeight?: number;
  vertical?: boolean;
  color?: string;
  /** 只剩轮廓：true 或线宽 px。 */
  hollow?: boolean | number;
  move?: Enter;
  from?: number;
  dur?: number;
  amp?: number;
  slide?: EnterOpts['slide'];
  ink?: EnterOpts['ink'];
  idle?: boolean;
  out?: Exit;
  till?: number;
  /** 度，顺时针；−90 是从下往上读。 */
  rotate?: number;
  opacity?: Prop<number>;
  seed?: number;
}

const CODES = /^[1-6pwgoicChk]+$/, HAN = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const ev = <T>(p: Prop<T> | undefined, t: number, d: T): T => (p === undefined ? d : typeof p === 'function' ? (p as (t: number) => T)(t) : p);
export const isRow = (x: unknown): x is TextRow => !!x && typeof x === 'object' && 'at' in x && ('text' in x || 'lyric' in x);

/** face 写的是代号还是字体名 → 排版用的字体。 */
export function faceStyle(face: string | undefined, text: string): Pick<TextStyle, 'family' | 'fonts'> {
  const han = HAN.test(text);
  if (!face) return { family: han ? 'NotoSansSC-700' : F.tight(700) };
  return CODES.test(face) ? { family: han ? 'NotoSerifSC-400' : F.tight(400), fonts: mix(face) } : { family: face };
}

/** 几行字 → 一个画的函数（一张画布画完，不用一行一个图层）。start：t = 0 在歌曲第几秒，歌词按它换算。 */
export function rowsPainter(rows: readonly TextRow[], lyrics: Lyrics, start: number): (c: CanvasRenderingContext2D, t: number) => void {
  const ready = rows.flatMap((r) => {
    const line = r.lyric === undefined ? null : lyrics.lines[r.lyric];
    if (r.lyric !== undefined && !line) { console.warn(`words：没有第 ${r.lyric} 行歌词（一共 ${lyrics.lines.length} 行，从 0 数）`); return []; }
    const text = r.text ?? (r.translated ? line?.zh ?? '' : line?.text ?? '');
    if (!text) return [];
    const { at, size = 96, align, valign, width, tracking, lineHeight, vertical } = r;
    const block = new TextBlock(text, { ...faceStyle(r.face, text), size, align, valign, width, lineHeight, vertical, tracking: tracking ?? (HAN.test(text) && r.face ? size * 0.07 : 0) });
    const words = line && !r.translated ? line.words.map((w) => ({ w: w.w, start: w.start - start })) : null;
    const from = r.from ?? (line ? line.start - start : 0), till = r.till ?? (line ? line.end - start + 0.12 : undefined);
    const moves = life({ in: r.move ?? 'pop', at: words && r.from === undefined ? sung(words, 0.04) : from, out: r.out, till, idle: r.idle, dur: r.dur, amp: r.amp, slide: r.slide, ink: r.ink, seed: r.seed });
    return [{ r, at, block, moves, on: from - 1, off: (till ?? Infinity) + 1.2 }];
  });
  return (c, t) => {
    for (const { r, at, block, moves, on, off } of ready) {
      if (t < on || t > off) continue;
      const [x, y] = ev(at, t, [0, 0] as const), alpha = ev(r.opacity, t, 1);
      if (alpha <= 0) continue;
      c.save(); c.translate(x, y);
      if (r.rotate) c.rotate((r.rotate * Math.PI) / 180);
      block.draw(c, 0, 0, t, moves, { fill: r.color ?? '#ffffff', hollow: r.hollow, opacity: alpha });
      c.restore();
    }
  };
}
