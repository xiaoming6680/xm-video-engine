// 镜头表：一行写一个镜头。后景、人、前景、字、情境、镜头怎么走、怎么进来怎么走，写清楚就能出一个像样的画面；
// 光、空气、成像、运动模糊、字和画面分开处理，都由它接好。src/shots.ts 里：
//
//   import { shots } from './engine/shot';
//   export const SHOTS = shots([
//     {
//       id: 'door', from: 12, to: 14.5, mood: 'night',
//       back: '/assets/blender/hall',                                       // 图片、Blender 渲的镜头、抽好的视频帧，或者自己画的图层
//       subject: { art: '/assets/cut/hero.png', height: 900, at: [960, 1060] },
//       front: [{ depth: 0.4, texture: …, opacity: 0.8 }],                  // 离镜头近的东西，自动虚掉
//       words: [{ text: 'NIGHT', at: [120, 860], size: 150, move: 'scatter' }],   // 字层：画面糊掉、散掉时它照样利落
//       camera: { push: 0.12 }, enter: 'flash', leave: 'dots',
//     },
//   ]);
// timeline.ts 里：import { SHOTS } from './shots'，makeTimeline 返回 [...timelineOf(SHOTS), …别的条目]。镜头表和自己写的场景类可以混着用。
//
// 时间：from / to 是歌曲秒。镜头里的一切（图层的 t、camera、light……）用镜头自己的时间，从 0 开始。
// 坐标：逻辑像素（1920×1080），y 向下。depth 是离镜头多远：人在 1，后景 3，前景 0.4。摄像机一动，远近自然错开；
//   每一层写它在开头那一刻看起来的位置和大小就行，摆多深都不用换算。不写 depth 的图层钉在画面上，不跟摄像机。
//
// 每一项：
//   back      一个路径、一层、一串图层，或 (g) => 其中之一（可以是 async；g 见下）。路径：图片铺满整幅（放在 depth 3）；
//             tools/blender/render.py 渲的镜头目录（有 frames.json）、tools/footage.py 抽的帧目录（有 meta.json）原样铺满，用它自己的机位
//   subject   立绘或道具，一个或几个：Actor 的参数（art、eyes、shut、strands）加摆法（height、at、anchor、wind、ground……），见 actor.ts
//   front     前景图层。depth 小于 1 的按 focus 虚掉
//   words     一行一段字（rows.ts：内容或歌词行号、位置、字体、动法），也可以混着放图层，或者 drawWords((c, t, g) => 自己画)。wordsLead / wordsLinger：字比画面早到、晚走几秒。画出来的字一帧画一次，
//             整层移动有拖影、字自己动没有；要飞得很快的大字带拖影，给那一层 cache: false
//   mood      情境（moods.ts）；light、look、air、grain、pulse 改其中几项
//   camera    { push 推近多少（0.12 = 走完放大约 12%）, pan [x, y] 横移 px, roll 度, hand 手持晃动 0–1, ease 曲线 }，或 (t) => 摄像机
//   focus     { at 对焦在多远（默认 1，人身上）, blur 虚得多厉害 px（默认 7，0 = 不虚） }
//   enter     进场：'cut' 'flash' 跳切闪 | 'pulse' 只亮和糊 | 'strobe' 灰彩交替 | 'develop' 从黑里亮起来、先灰后彩 | 'flare' 冲到过亮 |
//             'blaze' 切进来就过曝；要改参数写 ['flash', { … }]（look.ts 同名函数的参数），或 (t) => 效果列表
//   leave     离场：'cut' 'noise' 散成颗粒 | 'dots' 散成网点 | 'fling' 甩走 | 'gleam' 只剩高光再散 | 'black' 压黑；也能写 ['noise', { … }]
//   ghost     和上一个镜头之间红绿蓝错开的重影：true，或 { lag 秒, gray, amount }。旧镜头的离场不参与错色，不会出整屏纯黄纯蓝
//   effects   (t) => 效果列表：这个镜头整幅画面（不含字）再加什么，一帧做一次
//   transition  和上一个镜头重叠时怎么换（timeline 条目的 transition）
//   cues      登记卡点（scene.ts 的 Cue），时间用镜头自己的秒
//
// g（ShotKit）：start / end / dur、audio、lyrics、hit('kick', t) 这一刻的鼓点强弱、sung(行号) 一行歌词逐词的时间（镜头自己的秒）、
//   lyricRows(样式) 这个镜头里唱到的每一行、image(路径, 图层属性)、plates(目录, 每组灯的亮度)、footage(目录)。
import * as THREE from 'three';
import { Actor, type ActorLight, type ActorOptions, type ActorPlace } from './actor';
import type { AudioData } from './audio';
import type { Look } from './develop';
import type { EffectList } from './effects';
import type { RgbTime, TimelineEntry } from './engine';
import { H, SUBFRAME, W, makeRT } from './gl';
import { Comp, type Layer, type Prop } from './layers';
import { blaze, develop, flare, jumpFlash, leave as leaving, line } from './look';
import type { Lyrics } from './lyrics';
import { airEffects, mixMood, type Air, type Mood, type MoodName } from './moods';
import { loadFootage, loadPlateSet, type Gains } from './plate';
import { Pyramid } from './pyramid';
import { isRow, rowsPainter, type TextRow } from './rows';
import { Scene, type Cue, type Frame, type PostOverrides, type SceneCtx } from './scene';
import { defaultZoom, type Camera } from './space';
import { ease, fbm1, shutterT } from './util';

/** 带远近的图层：depth 1 是人站的地方，越大越远；开头那一刻的位置、大小照写的来。 */
export type ShotLayer = Layer & { depth?: number };
export interface Move { push?: number; pan?: readonly [number, number]; roll?: number; hand?: number; ease?: keyof typeof ease }
export type Subject = ActorOptions & Omit<ActorPlace, 'light'> & { light?: Prop<Partial<ActorLight>> };
type Words = ShotLayer | TextRow;
type OneOf<T> = T | ((g: ShotKit) => T | Promise<T>);

export interface Shot {
  id: string;
  from: number;
  to: number;
  mood?: MoodName | Mood;
  back?: OneOf<string | ShotLayer | readonly ShotLayer[] | null>;
  subject?: OneOf<Subject | readonly Subject[] | null>;
  front?: OneOf<ShotLayer | readonly ShotLayer[] | null>;
  words?: OneOf<Words | readonly Words[] | null> | WordsDraw;
  wordsLead?: number;
  wordsLinger?: number;
  camera?: Move | ((t: number) => Camera);
  focus?: { at?: Prop<number>; blur?: Prop<number> };
  enter?: Named<typeof ENTER>;
  leave?: Named<typeof LEAVE>;
  ghost?: boolean | RgbTime;
  light?: Partial<ActorLight>;
  look?: Look | ((t: number) => Look);
  air?: Air;
  grain?: number;
  pulse?: number;
  effects?: (t: number, g: ShotKit) => EffectList;
  transition?: TimelineEntry['transition'];
  cues?: readonly Cue[];
  post?: PostOverrides;
}
/** 直接画字的函数；写 drawWords((c, t, g) => …) 和拿 g 造图层的函数区分开。 */
export interface WordsDraw { drawWords: (c: CanvasRenderingContext2D, t: number, g: ShotKit) => void }
export const drawWords = (f: WordsDraw['drawWords']): WordsDraw => ({ drawWords: f });

type Named<T extends Record<string, (...a: never[]) => EffectList>> = keyof T | readonly [keyof T, Record<string, unknown>] | ((t: number) => EffectList);
const ENTER = {
  cut: () => [],
  flash: (t: number, o: object) => jumpFlash(t, 0, o),
  pulse: (t: number, o: object) => jumpFlash(t, 0, { light: [1.55, 0.25], blur: [4.2, 0.37], gray: [0, 0], ...o }),
  strobe: (t: number, o: object) => jumpFlash(t, 0, { light: [1.5, 0.25], blur: [4.4, 0.37], gray: [0.92, 0], blink: [1, 3, 4], fringe: [5, 0.06], tear: [1, 0.06], ...o }),
  develop: (t: number, o: object) => develop(t, 0, o),
  flare: (t: number, o: object) => flare(t, 0, o),
  blaze: (t: number, o: object) => blaze(t, 0, o),
} satisfies Record<string, (t: number, o: object) => EffectList>;
const LEAVE = {
  cut: () => [],
  noise: (t: number, end: number, o: object) => leaving(t, end, 'noise', o),
  dots: (t: number, end: number, o: object) => leaving(t, end, 'dots', o),
  fling: (t: number, end: number, o: object) => leaving(t, end, 'fling', o),
  gleam: (t: number, end: number, o: object) => leaving(t, end, 'gleam', o),
  black: (t: number, end: number, o: object) => leaving(t, end, 'black', o),
} satisfies Record<string, (t: number, end: number, o: object) => EffectList>;
/** 从黑里亮起来的几种：字跟着虚头几帧。跳切时字一直是清楚的。 */
const FROM_DARK = new Set(['develop', 'flare']);

const ev = <T>(p: Prop<T> | undefined, t: number, d: T): T => (p === undefined ? d : typeof p === 'function' ? (p as (t: number) => T)(t) : p);
const list = <T>(x: T | readonly T[] | null | undefined): readonly T[] => (x == null ? [] : Array.isArray(x) ? (x as readonly T[]) : [x as T]);

/** 给镜头里的图层、函数用的一套东西。时间都是镜头自己的秒。 */
export class ShotKit {
  /** 每帧渲之前要先载好的素材（序列帧）。 */
  readonly wait: { prepare(t: number, t0?: number, t1?: number): Promise<void> | undefined }[] = [];
  constructor(readonly ctx: SceneCtx, readonly shot: Shot) {}
  get audio(): AudioData { return this.ctx.audio; }
  get lyrics(): Lyrics { return this.ctx.lyrics; }
  get renderer() { return this.ctx.renderer; }
  get start() { return this.shot.from; }
  get end() { return this.shot.to; }
  get dur() { return this.shot.to - this.shot.from; }
  /** 这一刻某种鼓点有多强（0–1，打完往下掉）。按这一帧自己的时刻算，落拍那一帧就到顶。 */
  hit(kind: string, t: number, halfLife = 0.11) { return this.audio.hit(kind, shutterT(t, 0) + this.start, halfLife); }
  /** 第 n 行歌词逐词的起止，换成镜头自己的秒；交给 textmoves 的 sung()。 */
  line(n: number) { return (this.lyrics.lines[n]?.words ?? []).map((w) => ({ ...w, start: w.start - this.start, end: w.end - this.start })); }

  /** 这个镜头里唱到的每一行歌词，样式都照 row（位置、字号、动法……）；同时有翻译要再列一遍 { translated: true }。 */
  lyricRows(row: Omit<TextRow, 'text' | 'lyric'>): TextRow[] { return this.lyrics.lines.filter((l) => l.end > this.start && l.start < this.end).map((l) => ({ ...row, lyric: l.i })); }

  /** 一张图铺满整幅（裁掉多余的），四边多留一点，摄像机动了不露边。more 是图层属性，默认放在 depth 3。 */
  async image(url: string, more: ShotLayer & { bleed?: number } = {}): Promise<ShotLayer> {
    const r = await fetch(url);
    if (!r.ok || /text\/html/.test(r.headers.get('content-type') ?? '')) throw new Error(`图读不到：${url}（放在 assets/ 下，写 /assets/…）`);
    const bmp = await createImageBitmap(await r.blob(), { imageOrientation: 'flipY', colorSpaceConversion: 'none' }), { bleed = 0.08, ...rest } = more;
    const tex = new THREE.Texture(bmp);
    tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.anisotropy = 4; tex.needsUpdate = true;
    const k = Math.max(W / bmp.width, H / bmp.height) * (1 + bleed);
    return { name: url.split('/').pop(), texture: tex, size: [bmp.width * k, bmp.height * k], depth: 3, ...rest };
  }
  /** Blender 渲的一个镜头（tools/blender/render.py）；gains 是每组灯这一刻多亮、什么颜色。 */
  async plates(dir: string, gains: (t: number) => Gains = () => ({}), more: ShotLayer = {}): Promise<ShotLayer> {
    const set = await loadPlateSet(this.renderer, dir, { at: 0 });
    return this.footageLayer(set.lit(gains), more);
  }
  /** 抽好的视频帧（tools/footage.py）。 */
  async footage(dir: string, more: ShotLayer = {}): Promise<ShotLayer> { return this.footageLayer(await loadFootage(this.renderer, dir), more); }
  private footageLayer(f: NonNullable<Layer['footage']>, more: ShotLayer): ShotLayer {
    // 素材的像素不一定是整幅那么大：铺满，裁掉多余的
    const fit = () => (f.width ? Math.max(W / f.width, H / f.height) : 1);
    return { name: 'footage', footage: f, scale: fit, ...more };
  }
  /** back 写成一个路径时：按目录里有什么决定怎么读。 */
  async open(path: string): Promise<ShotLayer> {
    if (/\.(png|jpe?g|webp|avif|bmp)$/i.test(path)) return this.image(path);
    const has = async (f: string) => { const r = await fetch(`${path.replace(/\/+$/, '')}/${f}`); return r.ok && !/text\/html/.test(r.headers.get('content-type') ?? ''); };
    if (await has('frames.json')) return this.plates(path);
    if (await has('meta.json')) return this.footage(path);
    throw new Error(`「${path}」认不出来：写一张图的路径，或者 tools/blender/render.py、tools/footage.py 出的目录（要从 /assets/ 开始写）`);
  }
}

/** 把写了 depth 的图层放到它的深度上：开头那一刻的位置、大小不变。没写 depth 的原样钉在画面上。 */
export function deep(l: ShotLayer): Layer {
  const { depth, ...rest } = l;
  if (depth === undefined) return rest;
  const d = Math.max(0.05, depth), z = (d - 1) * defaultZoom(W), cx = W / 2, cy = H / 2, P = rest.position, S = rest.scale;
  return {
    ...rest, threeD: true,
    position: (t) => { const p = ev(P, t, [cx, cy] as readonly number[]); return [cx + (p[0]! - cx) * d, cy + (p[1]! - cy) * d, (p[2] ?? 0) + z]; },
    scale: (t) => { const s = ev(S, t, 1 as number | readonly number[]); return typeof s === 'number' ? s * d : [s[0]! * d, (s[1] ?? s[0]!) * d]; },
  };
}

/** Move → 摄像机。推近是真的往前走，不是放大：近的东西涨得快，远的几乎不动。 */
export function moveCamera(m: Move, t: number, dur: number): Camera {
  const zoom = defaultZoom(W), k = ease[m.ease ?? 'linear'](Math.min(1, Math.max(0, t / Math.max(1e-3, dur)))), push = m.push ?? 0, near = 1 - 1 / (1 + Math.abs(push));
  const go = push >= 0 ? near * k : near * (1 - k), h = m.hand ?? 0;                     // 负的 push：从近处拉开，落在原来的位置
  const shake = (seed: number) => h * (fbm1(t * 0.55 + seed * 17, 3, seed) * 26 + fbm1(t * 1.9 + seed * 5, 2, seed + 9) * 5);
  return { zoom, position: [W / 2 + (m.pan?.[0] ?? 0) * k + shake(1), H / 2 + (m.pan?.[1] ?? 0) * k + shake(2), -zoom * (1 - go)], rotation: [0, 0, (m.roll ?? 0) * k + h * fbm1(t * 0.4 + 3, 2, 5) * 0.35] };
}

const run = <T>(x: OneOf<T> | undefined, g: ShotKit): T | Promise<T> | undefined => (typeof x === 'function' ? (x as (g: ShotKit) => T | Promise<T>)(g) : x);

/** 一个镜头的画面：后景 → 人 → 前景，叠在一张线性光的图里；光、空气、成像交给引擎一帧做一次（render 返回的 look、picture）。 */
export class ShotScene extends Scene {
  private shot = this.ctx.params.shot as Shot;
  private g = new ShotKit(this.ctx, this.shot);
  private mood = mixMood(this.shot.mood, { ...this.shot, look: typeof this.shot.look === 'function' ? undefined : this.shot.look });
  private grade = this.ctx.takeGrade();
  private camera = (t: number): Camera => {
    const s = this.shot, cam = typeof s.camera === 'function' ? s.camera(t) : moveCamera(s.camera ?? {}, t, this.g.dur), zoom = cam.zoom ?? defaultZoom(W), blur = ev(s.focus?.blur, t, 7);
    const z = cam.position?.[2] ?? -zoom;
    return blur > 0 ? { ...cam, dof: { focus: (ev(s.focus?.at, t, 1) - 1) * zoom - z, radius: blur } } : cam;
  };
  private back = new Comp(this.ctx, { bg: '#000000', start: this.shot.from, camera: this.camera });
  private stage = new Comp(this.ctx, { bg: '#000000', start: this.shot.from, camera: this.camera });
  private backRT = makeRT(W, H, { depthBuffer: false });
  private wide = new Pyramid(7);
  private seen = NaN;
  private actors: Actor[] = [];

  override async init() {
    const { shot: s, g } = this, b = await run(s.back, g);
    const back = typeof b === 'string' ? [await g.open(b)] : list(b), front = list(await run(s.front, g)), subs = list(await run(s.subject, g));
    this.back.layers = back.map(deep);
    this.actors = await Promise.all(subs.map(({ art, shut, eyes, strands }) => Actor.load(g.renderer, { art, shut, eyes, strands })));
    const people = this.actors.flatMap((a, i) => {
      const p = subs[i]!, light = (t: number): ActorLight => this.lit(t, ev(p.light, t, {}));
      return a.layers({ name: subs.length > 1 ? `subject${i + 1}` : 'subject', ...p, light, layer: { threeD: true, ...p.layer } });
    });
    this.stage.layers = [{ name: 'back', texture: this.backRT.texture, premultiplied: true }, ...people, ...front.map(deep)];
  }

  /** 这一刻打在人身上的光：情境 + 镜头改的 + 这个人自己改的，轮廓光跟着底鼓涨。 */
  private lit(t: number, own: Partial<ActorLight>): ActorLight {
    const L = { ...this.mood.light, ...own }, k = 1 + 0.18 * this.mood.pulse * this.g.hit('kick', t);
    return { ...L, rims: L.rims?.map((r) => ({ ...r, power: (r.power ?? 1) * k })) };
  }

  override prepare(t: number, t0: number, t1: number) {
    const waits = [this.back.prepare(t, t0, t1), this.stage.prepare(t, t0, t1)].filter((p) => p !== undefined);
    return waits.length ? Promise.all(waits).then(() => {}) : undefined;
  }

  render(f: Frame, out: THREE.WebGLRenderTarget): PostOverrides {
    const r = this.ctx.renderer, s = this.shot;
    this.back.render(f.t, this.backRT);
    if (this.actors.length) {
      // 环境色一帧取一次就够
      const now = Number.isNaN(SUBFRAME.frame) ? NaN : SUBFRAME.frame;
      if (Number.isNaN(now) || now !== this.seen) { this.wide.shrink(r, this.backRT.texture, [this.backRT.width, this.backRT.height]); this.seen = now; }
      for (const a of this.actors) { a.env = { near: this.wide.levels[3]!.texture, wide: this.wide.levels[6]!.texture }; a.camera = this.camera(f.t - s.from); }
    }
    this.stage.render(f.t, out);
    return this.finish(shutterT(f.t, 0) - s.from);
  }

  /** 这一帧的效果和成像参数。t 是镜头自己的秒。 */
  private finish(t: number): PostOverrides {
    const s = this.shot, m = this.mood, kick = m.pulse * this.g.hit('kick', t);
    const look = typeof s.look === 'function' ? mixMood(m, { look: s.look(t) }).look : { ...m.look, words: { ...m.look.words } };
    if (kick > 0) { look.exposure = (look.exposure ?? 1) * (1 + 0.06 * kick); look.bloom = (look.bloom ?? 0) * (1 + 0.15 * kick); }
    const [enter] = nameOf(s.enter);
    if (enter && FROM_DARK.has(enter)) look.words = { ...look.words, blur: (look.words?.blur ?? 0) + line(t * 24, [[0, 6.3], [1, 4.8], [2, 2.5], [3, 1.3], [4, 0]]) };
    const plain = !Object.keys(m.look).length && typeof s.look !== 'function';
    return {
      ...s.post, grain: s.post?.grain ?? m.grain, look: plain ? null : look,
      picture: [...this.grade.effects(), ...airEffects(m.air, t + s.from), ...(s.effects?.(t, this.g) ?? []), ...entering(s.enter, t), ...leavingOf(s.leave, t, this.g.dur)],
    };
  }

  override cues() { return (this.shot.cues ?? []).map((c) => ({ ...c, t: c.t + this.shot.from })); }
  override dispose() { this.actors.forEach((a) => a.dispose()); this.back.dispose?.(); this.stage.dispose?.(); this.backRT.dispose(); this.wide.dispose(); }
}

/** 镜头的字：单独一个条目，窗口可以比画面早到、晚走。 */
export class WordsScene extends Scene {
  private shot = this.ctx.params.shot as Shot;
  private g = new ShotKit(this.ctx, this.shot);
  private comp = new Comp(this.ctx, { bg: null, start: this.shot.from, camera: (t) => (typeof this.shot.camera === 'function' ? this.shot.camera(t) : moveCamera(this.shot.camera ?? {}, t, this.g.dur)) });
  override async init() {
    const w = this.shot.words, draw = w && typeof w === 'object' && 'drawWords' in w ? (w as WordsDraw).drawWords : null;
    const items: readonly Words[] = draw ? [{ name: 'words', draw: (c, t) => draw(c, t, this.g) }] : list(await run(w as OneOf<Words | readonly Words[] | null>, this.g));
    // 一行一段的字合到一张画布上画，别的图层照原来的先后
    const rows = items.filter(isRow), layers: ShotLayer[] = items.filter((x): x is ShotLayer => !isRow(x));
    if (rows.length) layers.push({ name: 'words', draw: rowsPainter(rows, this.ctx.lyrics, this.shot.from) });
    // 字一帧画一次：重画、上传一张整幅画布很贵。要字自己带拖影（飞得很快的大字）给那一层 cache: false
    this.comp.layers = layers.map((l) => deep(l.draw && l.cache === undefined ? { cache: 'frame', ...l } : l));
  }
  override prepare(t: number, t0: number, t1: number) { return this.comp.prepare(t, t0, t1); }
  render(f: Frame, out: THREE.WebGLRenderTarget) { this.comp.render(f.t, out); }
  override dispose() { this.comp.dispose?.(); }
}

const nameOf = (x: Named<typeof ENTER> | Named<typeof LEAVE> | undefined): [string | null, object] => (typeof x === 'string' ? [x, {}] : Array.isArray(x) ? [x[0] as string, x[1] as object] : [null, {}]);
function entering(x: Named<typeof ENTER> | undefined, t: number): EffectList {
  if (typeof x === 'function') return x(t);
  const [n, o] = nameOf(x);
  return n ? pick(ENTER, n, 'enter')(t, o) : [];
}
function leavingOf(x: Named<typeof LEAVE> | undefined, t: number, dur: number): EffectList {
  if (typeof x === 'function') return x(t);
  const [n, o] = nameOf(x);
  return n ? pick(LEAVE, n, 'leave')(t, dur, o) : [];
}
function pick<T>(table: Record<string, T>, name: string, what: string): T {
  const f = table[name];
  if (!f) throw new Error(`${what} 没有「${name}」这种。可以写：${Object.keys(table).join('、')}`);
  return f;
}

/** 检查一遍镜头表：重名、时间倒着、写错的名字，在载入时就说清楚，不等渲到那一刻。 */
export function shots(table: readonly Shot[]): Shot[] {
  const seen = new Set<string>(), bad: string[] = [];
  for (const s of table) {
    if (seen.has(s.id)) bad.push(`「${s.id}」重名了`);
    seen.add(s.id);
    if (!(s.to > s.from)) bad.push(`「${s.id}」的 to（${s.to}）要大于 from（${s.from}）`);
    for (const [k, t] of [['enter', ENTER], ['leave', LEAVE]] as const) { const [n] = nameOf(s[k]); if (n && !(n in t)) bad.push(`「${s.id}」的 ${k} 没有「${n}」这种，可以写：${Object.keys(t).join('、')}`); }
    try { mixMood(s.mood); } catch (e) { bad.push(`「${s.id}」：${(e as Error).message}`); }
  }
  if (bad.length) throw new Error(`镜头表有问题：\n${bad.map((x) => `  ${x}`).join('\n')}`);
  return [...table];
}

/** 镜头表 → 时间线条目：画面一条，字一条，要错色的再加一条。 */
export function timelineOf(table: readonly Shot[]): TimelineEntry[] {
  return table.flatMap((shot) => {
    const out: TimelineEntry[] = [{ id: shot.id, load: async () => ({ default: ShotScene }), start: shot.from, end: shot.to, params: { shot }, transition: shot.transition }];
    if (shot.words) out.push({ id: `${shot.id}-words`, words: true, load: async () => ({ default: WordsScene }), start: Math.max(0, shot.from - (shot.wordsLead ?? 0)), end: shot.to + (shot.wordsLinger ?? 0), params: { shot } });
    if (shot.ghost) {
      const g: RgbTime = { lag: 1 / 24, gray: 0.9, amount: 0.55, ...(typeof shot.ghost === 'object' ? shot.ghost : {}) };
      out.push({ id: `${shot.id}-ghost`, start: Math.max(0, shot.from - g.lag), end: shot.from + g.lag, rgbTime: g });
    }
    return out;
  });
}
