// The engine: owns the renderer, loads scenes for the timeline, renders any song time
// deterministically (with preroll for stateful scenes), composites transitions, HUD, post.
import * as THREE from 'three';
import { AudioData } from './audio';
import { Lyrics } from './lyrics';
import { Compositor, FSPass, W, H, PW, PH, SCALE, SS_TAP, SUBFRAME, makeRT, clearRT, makeRenderer, rtScale } from './gl';
import { DEFAULT_POST, Post, SHOULDER_GLSL, loadPaper, type PostParams } from './post';
import { Hud } from './hud';
import type { Cue, Frame, Scene, SceneClass, SceneCtx, PostOverrides, TrackPoint } from './scene';
import { loadFonts } from './type';
import { glyphScope } from './glyphcheck';
import { kfe, trackScope } from './tracks';
import { Fx, type Edge, type EffectList } from './effects';
import { gradeOf } from './grade';
import { Comp, type Layer } from './layers';
import { Develop } from './develop';
import type { Key } from './anim';

/**
 * Where the song's files live: `?song=<dir>` (render.ts --song) reads <dir>/song.wav, audio.json, events.json and
 * lyrics.json instead of audio/song.wav and data/ (a reference film's music in refs/, or trying another song).
 */
export const SONG_DIR = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('song') : null;

export interface TimelineEntry {
  id: string;
  /**
   * Lazy module loader; the module's default export is the Scene class. Leave it out for an effect clip (see `effects`).
   */
  load?: () => Promise<{ default: SceneClass }>;
  /**
   * Effect clip (no `load`): an adjustment layer on the timeline, over whatever scenes are on screen, across cuts.
   * Called every frame in the window with the song time and the time since `start`; returns an effect stack
   * (engine/effects.ts) applied to the composited frame before post. Its `post` overrides apply while it is on screen
   * too (after the scenes' own). Clips apply in timeline order. E.g. two red frames and a smear before a cut:
   *   { id: 'cut3-flash', start: cut - 3 / 30, end: cut, effects: (t) => frameFrom(t, cut) === -2
   *       ? [{ type: 'gradientMap', stops: ['#580420', '#c1a1ad'] }] : [{ type: 'directionalBlur', length: 900 }] }
   */
  effects?: (t: number, lt: number) => EffectList;
  /** What an effect clip's effects see outside the frame (default 'clamp': edge pixels repeat). */
  edge?: Edge;
  /**
   * 效果条专用：红、绿、蓝取自先后三个时刻（红 t + lag、绿 t、蓝 t − lag），先各自压灰再叠。没变的地方还是灰的，变了的地方露出颜色；
   * 盖住切点时，切点前后几帧里两个镜头各占一两个颜色，就是换景那一下的错色重影。在 effects 之前算，只有场景的画面错开。
   *   { id: 'cut-ghost', start: cut - 0.09, end: cut + 0.09, rgbTime: { lag: 0.083, gray: 0.9 } }
   * 这几帧要渲三遍；屏上有 stateful 场景时不起作用。
   */
  rgbTime?: RgbTime | ((t: number, lt: number) => RgbTime | null);
  /**
   * Transition from the previous entry into this one over their overlap, instead of the crossfade: both pictures handed
   * over as layers (engine/layers.ts), placed however the function says. Called every frame (every sub-frame on
   * export) of the overlap with the song time and `x` = { from, to: the two whole frames as textures, lt: time since
   * this entry's start, dur: the overlap, p: lt / dur }; returns the layers, bottom first, e.g.
   *   transition: (t, x) => [{ texture: x.to }, { texture: x.from, scale: 1 - x.p, rotation: -20 * x.p }]
   * Properties written as functions of the time (`rotation: (tt) => …`) also feed motion blur, smear and the curve
   * readers; plain numbers work too. Whatever the layers leave uncovered is black.
   */
  transition?: (t: number, x: TransitionFrames) => readonly Layer[];
  /**
   * 字层条目：这个场景画的是字（歌词、标题、界面字），单独叠成一路，不参加镜头之间的转场，和画面在成像时才合到一起（develop.ts）。
   * 画面糊、灰、散掉的时候字不受影响。窗口可以和镜头错开：字比画面早到两帧、晚走一帧，或者一个条目管整首歌的歌词。
   */
  words?: boolean;
  start: number;
  end: number;
  /**
   * Default post overrides for this entry (the scene's own overrides win), or a function of the song time and the time
   * since `start` (a shake on one frame of an effect clip, a flash that decays).
   */
  post?: PostOverrides | ((t: number, lt: number) => PostOverrides);
  /** Free-form params handed to the scene as ctx.params. */
  params?: Record<string, any>;
  /** Cap on adaptive motion-blur sub-frames while this entry is on screen (for noise that converges slowly). */
  maxSamples?: number;
  /**
   * Time remap (AE's time remapping on a precomp): keyframes from song time to the time the scene sees, e.g.
   * [[s, s], [s + 1, s + 0.25, K.land], [s + 3, s + 3]] slows the first second to a quarter and catches up.
   * The scene gets the remapped time as f.t (and lt, p, beat, audio sample follow it). An editable track named
   * '时间重映射' in the curve editor (G). Not for stateful scenes.
   */
  remap?: Key<number>[];
}

/**
 * TimelineEntry.rgbTime：前后错开几秒；先压掉多少颜色（0–1，默认 0.9；0 = 三个通道原样错开）；amount 错几成（0–1，默认 1，
 * 小于 1 时和没错开的画面混在一起，切点前后一边是黑场时不会整屏变成纯黄、纯蓝）。
 */
export interface RgbTime { lag: number; gray?: number; amount?: number }

/** What a TimelineEntry.transition gets each frame. */
export interface TransitionFrames { from: THREE.Texture; to: THREE.Texture; lt: number; dur: number; p: number }

/** 一个条目的场景。scene 和 error 都没有 = 还没载入（用到才载，见 Engine.ensure）；两个都有 = 热更新后新版本建不起来，还画着旧的。 */
interface Loaded {
  entry: TimelineEntry;
  scene: Scene | null;
  error?: string;
  lastT: number;
  /** 场景自己套调色（SceneCtx.takeGrade），引擎就不替它套整幅。 */
  ownGrade?: boolean;
  /** 用的哪个类：场景文件改了，靠它认出谁要重建。 */
  cls?: SceneClass;
  /** 正在进行的载入。 */
  busy?: Promise<void>;
  /** 它渲染时占了几张纹理（见 Engine.leaked）。 */
  textures?: number;
}
/** 两版时间线里的同一个条目还是不是同一个镜头：窗口和参数都没变（函数参数每次都是新的，算变了）。 */
const sameShot = (a: TimelineEntry, b: TimelineEntry) => a.start === b.start && a.end === b.end && !!a.load === !!b.load && sameValue(a.params ?? {}, b.params ?? {});
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => k in b && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** 效果条这一刻的 rgbTime；没写、lag 是 0 就没有。 */
const rgbTimeOf = (e: TimelineEntry, t: number): RgbTime | null => {
  const s = typeof e.rgbTime === 'function' ? e.rgbTime(t, t - e.start) : e.rgbTime;
  return s && s.lag > 0 ? s : null;
};

/** An entry's post overrides at song time t. */
const entryPost = (e: TimelineEntry, t: number): PostOverrides => (typeof e.post === 'function' ? e.post(t, t - e.start) : e.post ?? {});

/**
 * Per-frame adaptive motion-blur sampling (see Engine.render): the sub-frame count steps through
 * 4, 12, 36, 108, 324 … from `min` up to at most `max` (both rounded to that series) until the frame's
 * estimated remaining sampling error is below `tol` 8-bit levels everywhere (worst 2x2-logical-px block).
 */
export interface AdaptiveSampling { min: number; max: number; tol: number }

/**
 * Shutter offsets (-0.5..0.5) of an adaptive run's sub-frames in rendering order: 4 evenly spread, then
 * each step splits every interval in three, adding a sub-frame either side of each old one. Every
 * prefix of 4·3^l is then evenly spread and centred on the frame's time, and so is each step's new set:
 * comparing the new set's average with the old one's measures sampling error, not a shift in time
 * (with doublings the new half sits half a step later, and any motion at all would read as error).
 */
function ternaryOffsets(steps: number) {
  const u = [0, 1, 2, 3].map((i) => (i + 0.5) / 4 - 0.5);
  for (let l = 0, n = 4; l < steps; l++, n *= 3)
    for (let m = 0; m < n; m++) u.push((3 * m + 0.5) / (3 * n) - 0.5, (3 * m + 2.5) / (3 * n) - 0.5);
  return u;
}

export class Engine {
  renderer: THREE.WebGLRenderer;
  ctx!: SceneCtx;
  audio!: AudioData;
  lyrics!: Lyrics;
  hud!: Hud;
  post!: Post;
  comp = new Compositor();
  loaded = new Map<string, Loaded>();
  private rts = [makeRT(), makeRT(), makeRT()];
  private mixRT = makeRT(W, H, { depthBuffer: false });
  // TimelineEntry.transition: a comp of the two pictures, into one of two targets (never the one it reads)
  private transComp: Comp | null = null;
  private transRT = [makeRT(W, H, { depthBuffer: false }), makeRT(W, H, { depthBuffer: false })];
  // effect clips (TimelineEntry.effects): their runner and two targets to ping-pong through
  private clipFx = new Fx();
  private clipRT = [makeRT(W, H, { depthBuffer: false }), makeRT(W, H, { depthBuffer: false })];
  // rgbTime：三个时刻的画面各加进一个通道；用到才建
  private ghostRT: THREE.WebGLRenderTarget | null = null;
  private ghostPass: FSPass | null = null;
  private warned = new Set<string>();
  // motion-blur sub-frame sums (float: up to hundreds of sub-frames), their average, and the error estimate
  private sumRT = makeRT(W, H, { depthBuffer: false, type: THREE.FloatType });
  private newRT = makeRT(W, H, { depthBuffer: false, type: THREE.FloatType });
  private avgRT = makeRT(W, H, { depthBuffer: false });
  // 字层（TimelineEntry.words）：每个条目一张、叠在一起的一张、子帧之和两张、平均一张；用到才建
  private wordRT: THREE.WebGLRenderTarget[] = [];
  private wordAcc: { mix: THREE.WebGLRenderTarget; sum: THREE.WebGLRenderTarget; next: THREE.WebGLRenderTarget; avg: THREE.WebGLRenderTarget; add: FSPass } | null = null;
  private develop: Develop | null = null;
  private errRT: THREE.WebGLRenderTarget;
  private maxRT: THREE.WebGLRenderTarget;
  private errPass: FSPass;
  private maxPass: FSPass;
  private errBuf: Float32Array;
  /** Sub-frames used for the last rendered frame, and its estimated sampling error after each step. */
  lastSamples = 1;
  lastErrors: number[] = [];
  private finalRT = new THREE.WebGLRenderTarget(PW, PH, { type: THREE.UnsignedByteType, depthBuffer: false });
  // phosphor persistence (post.phosphor): the frame and the decaying earlier refreshes, max-combined
  private persist = [makeRT(W, H, { depthBuffer: false }), makeRT(W, H, { depthBuffer: false })];
  private persistPass: FSPass;
  private blit: FSPass;
  private xfade: FSPass;
  private accum: FSPass;
  private average: FSPass;
  private lastT = -1;
  lastPost: PostParams = { ...DEFAULT_POST };
  /** 上一次 render() 里出错的地方（场景载不起来、渲染时报错……），一张图对应一份；空的 = 这一帧没问题。 */
  failures: { id: string; message: string }[] = [];
  /** 载入失败的场景，带错误原文。 */
  get errors(): string[] { return [...this.loaded.values()].filter((r) => r.error).map((r) => `[${r.entry.id}] ${r.error}`); }
  /** Suppress the HUD (the corner credit) — used for stills and covers. */
  hudOff = false;
  /** Draw the animatic slate (?animatic): bar number, shot id, section and beat squares in a corner. */
  slate = false;
  /** Post parameters from the URL (?post=k:v,…) that override the scenes' own. */
  private urlPost: Partial<PostParams> = {};

  timeline: TimelineEntry[] = [];
  /** Which entries this run keeps (init's filter). */
  private only: (e: TimelineEntry) => boolean = () => true;

  constructor(public canvas: HTMLCanvasElement, private makeTimeline: (lyrics: Lyrics, audio: AudioData) => TimelineEntry[]) {
    this.renderer = makeRenderer(canvas);
    this.renderer.autoClear = false;
    // (alpha 1: the canvas has an alpha channel, see gl.ts makeRenderer)
    this.blit = new FSPass(`uniform sampler2D src; void main(){ fragColor = vec4(texture(src, vUv).rgb, 1.0); }`, { src: { value: null } });
    this.xfade = new FSPass(`uniform sampler2D a; uniform sampler2D b; uniform float k;
      void main(){ fragColor = mix(texture(a, vUv), texture(b, vUv), k); }`, { a: { value: null }, b: { value: null }, k: { value: 0 } });
    // adds a sub-frame to a sum; a non-finite pixel (a stray NaN from some shader in one sub-frame out of
    // hundreds) is dropped, or it would poison the average and bloom into a disc
    this.accum = new FSPass(`uniform sampler2D src;
      void main() {
        vec4 c = texture(src, vUv);
        bool ok = abs(c.r) <= 6e4 && abs(c.g) <= 6e4 && abs(c.b) <= 6e4 && abs(c.a) <= 6e4;
        fragColor = ok ? c : vec4(0.0);
      }`, { src: { value: null } }, { blending: THREE.CustomBlending, transparent: true });
    // 和只渲一次的画面一样是不透明的：后面的效果（漏光、投影……）要看透明度，是 0 就当底下什么都没有
    this.average = new FSPass(`uniform sampler2D src; uniform float k; void main(){ fragColor = vec4(texture(src, vUv).rgb * k, 1.0); }`, { src: { value: null }, k: { value: 1 } });
    this.persistPass = new FSPass(`uniform sampler2D a; uniform sampler2D b; uniform vec3 w;
      void main(){ fragColor = vec4(max(texture(a, vUv).rgb, texture(b, vUv).rgb * w), 1.0); }`, { a: { value: null }, b: { value: null }, w: { value: new THREE.Vector3() } });
    const am = this.accum.mat;
    am.blendEquation = THREE.AddEquation;
    am.blendSrc = THREE.OneFactor; am.blendDst = THREE.OneFactor;
    am.blendSrcAlpha = THREE.ZeroFactor; am.blendDstAlpha = THREE.OneFactor;
    // sampling error: per block of B x B physical px (2x2 logical), how far the displayed average moves when a
    // step's new sub-frames (2n, summed in b) are merged with the n before them (summed in a): 2/3 of the gap
    const B = 2 * SCALE, ew = Math.ceil(PW / B), eh = Math.ceil(PH / B), R = 16;
    const small = { depthBuffer: false, type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, pxScale: 1 } as const;
    this.errRT = makeRT(ew, eh, small);
    this.maxRT = makeRT(Math.ceil(ew / R), Math.ceil(eh / R), small);
    this.errBuf = new Float32Array(this.maxRT.width * this.maxRT.height * 4);
    this.errPass = new FSPass(/* glsl */ `
      uniform sampler2D a; uniform sampler2D b; uniform float invA, invB;
      ${SHOULDER_GLSL}
      vec3 disp(vec3 x) { return toSRGB(sat(shoulder(max(x, 0.0)))); }
      void main() {
        ivec2 p0 = ivec2(gl_FragCoord.xy) * ${B}, lim = ivec2(${PW - 1}, ${PH - 1});
        vec3 sa = vec3(0.0), sb = vec3(0.0);
        for (int y = 0; y < ${B}; y++) for (int x = 0; x < ${B}; x++) {
          ivec2 p = min(p0 + ivec2(x, y), lim);
          sa += texelFetch(a, p, 0).rgb; sb += texelFetch(b, p, 0).rgb;
        }
        vec3 e = abs(disp(sa * (invA / ${B * B}.0)) - disp(sb * (invB / ${B * B}.0)));
        fragColor = vec4(170.0 * max(e.r, max(e.g, e.b)), 0.0, 0.0, 1.0);
      }`, { a: { value: null }, b: { value: null }, invA: { value: 1 }, invB: { value: 1 } });
    this.maxPass = new FSPass(/* glsl */ `
      uniform sampler2D e;
      void main() {
        ivec2 p0 = ivec2(gl_FragCoord.xy) * ${R};
        float m = 0.0;
        for (int y = 0; y < ${R}; y++) for (int x = 0; x < ${R}; x++) {
          ivec2 p = p0 + ivec2(x, y);
          if (p.x < ${ew} && p.y < ${eh}) m = max(m, texelFetch(e, p, 0).r);
        }
        fragColor = vec4(m, 0.0, 0.0, 1.0);
      }`, { e: { value: null } });
  }

  /**
   * Load the song, the fonts and the timeline. `only` keeps some entries (the others leave the timeline). `lazy`: no
   * scene is loaded yet, ensure(t) / loadNext(t) load them when they are needed; otherwise all of them now.
   */
  async init(only?: (e: TimelineEntry) => boolean, lazy = false) {
    const dir = SONG_DIR ? `${SONG_DIR.replace(/\/$/, '')}/` : undefined;
    [this.audio, this.lyrics] = await Promise.all([AudioData.load(dir), Lyrics.load(dir), loadFonts()]) as [AudioData, Lyrics, void];
    // ?beatcheck: the beat-check film instead of the project's timeline (docs/音乐分析.md);
    // ?animatic: the project's timeline with a slate (bar number, shot id, section) on every frame
    const q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
    this.timeline = q?.has('beatcheck')
      ? [{ id: 'beatcheck', load: () => import('./beatcheck'), start: 0, end: this.audio.duration }]
      : this.makeTimeline(this.lyrics, this.audio);
    this.slate = !!q?.has('animatic');
    // ?post=riso:1,risoInks:1 — post parameters over every scene's own (trying a look on any scene)
    for (const kv of (q?.get('post') ?? '').split(',').filter(Boolean)) {
      const [k, v] = kv.split(':');
      if (k && v !== undefined && typeof DEFAULT_POST[k as keyof PostParams] === 'number') (this.urlPost as any)[k] = +v;
    }
    this.ctx = { renderer: this.renderer, audio: this.audio, lyrics: this.lyrics, comp: this.comp, W, H, id: '', params: {}, start: 0, end: 0, takeGrade: () => { throw new Error('takeGrade 只能在场景里用'); } };
    this.post = new Post();
    // the paper scan takes a few hundred ms: load it before the first frame when the timeline or ?post= asks for it
    // (a scene that returns paperTex itself awaits loadPaper() in its own init)
    if ((this.urlPost.paperTex ?? 0) > 0 || this.timeline.some((e) => typeof e.post === 'function' || (e.post?.paperTex ?? 0) > 0)) await loadPaper();
    this.hud = new Hud();
    // with a filter (stills of chosen scenes) the others leave the timeline, so they don't composite as placeholders
    if (only) { this.only = only; this.timeline = this.timeline.filter(only); }
    for (const e of this.timeline) this.loaded.set(e.id, { entry: e, scene: null, lastT: -1 });
    if (!lazy) await Promise.all(this.unloaded().map((r) => this.load(r)));
  }

  /** The entries whose scene is still to be loaded (not effect clips, not the ones that failed). */
  private unloaded() { return [...this.loaded.values()].filter((r) => r.entry.load && !r.scene && !r.error); }
  /** How many scenes are still to be loaded (lazy init). */
  get waiting() { return this.unloaded().length; }
  /** Whether a scene module never loaded (a syntax error, a missing file): only a page reload can try it again. */
  get stuck() { return [...this.loaded.values()].some((r) => r.error && !r.cls); }

  /** Load an entry's scene (or build it again), once at a time. */
  private load(rec: Loaded): Promise<void> {
    return (rec.busy ??= this.build(rec).finally(() => { rec.busy = undefined; }));
  }
  /** 新场景建好了才换上；建不起来就把错误记下，原来有画面的还画原来的。 */
  private async build(rec: Loaded): Promise<void> {
    const e = rec.entry, old = rec.scene;
    glyphScope.id = `${e.id} (init)`;
    try {
      // （热更新换过类的不再问载入函数：时间线里的地址可能还指着写坏的那一版）
      const known = rec.cls && this.newest(rec.cls);
      const cls = rec.cls = known && known !== rec.cls ? known : this.newest((await e.load!()).default);
      let own = false;
      const takeGrade = () => { own = true; return { effects: () => gradeOf(e), apply: (rt: THREE.WebGLRenderTarget) => this.gradeInPlace(rt, gradeOf(e)) }; };
      const s = new cls({ ...this.ctx, id: e.id, params: e.params ?? {}, start: e.start, end: e.end, takeGrade });
      await s.init();
      if (this.loaded.get(e.id) !== rec) { s.dispose(); return; }        // 载入期间时间线换了，这个条目已经不要了
      if (this.newest(cls) !== cls) { s.dispose(); return this.build(rec); } // 载入期间场景文件又改了
      Object.assign(rec, { scene: s, ownGrade: own, error: undefined, lastT: -1 });
      if (old) this.drop(rec, old);
    } catch (err) {
      rec.error = String((err as Error)?.stack ?? err);
      console.error(`scene ${e.id} failed`, err);
    }
  }

  /**
   * The scenes the frame at t shows, loaded now if they are not yet (lazy init); null when they are all there. `margin`:
   * seconds before and after t to cover as well (sub-frames, phosphor reads up to 0.1 s back).
   */
  ensure(t: number, margin = 0.12): Promise<void> | null {
    const at = this.timesFor(t);
    const need = this.unloaded().filter((r) => at.some((x) => r.entry.end > x - margin && r.entry.start < x + margin));
    return need.length ? Promise.all(need.map((r) => this.load(r))).then(() => {}) : null;
  }
  /** Load one more scene, the next one coming up after t first (the preview fills in the rest while idle); false: none left. */
  async loadNext(t: number): Promise<boolean> {
    const away = (e: TimelineEntry) => (e.end > t ? Math.max(0, e.start - t) : 1e6 + t - e.end);
    const next = this.unloaded().sort((a, b) => away(a.entry) - away(b.entry))[0];
    if (next) await this.load(next);
    return !!next;
  }

  // ---- 热更新（src/hot.ts 调）：换掉场景、换掉时间线，不重启引擎
  /** 场景类的旧版本 → 新版本。时间线里的载入函数可能还指着旧模块，拿到旧类就顺着找到最新的。 */
  private replaced = new Map<SceneClass, SceneClass>();
  private newest(cls: SceneClass): SceneClass {
    let c = cls;
    for (let n = this.replaced.get(c); n; n = this.replaced.get(c)) c = n;
    return c;
  }
  /** 换下来的场景没有还回来的纹理，累计几张：dispose 由场景自己写，常常没写，要等浏览器回收。 */
  leaked = 0;
  private drop(rec: Loaded, s: Scene) {
    const mem = this.renderer.info.memory, n = mem.textures;
    s.dispose();
    this.leaked += Math.max(0, (rec.textures ?? 0) - (n - mem.textures));
    rec.textures = 0;
  }
  /** 场景文件有了新版本：`old` 换成 `now`，用到它的条目重建场景。 */
  async swapScene(old: SceneClass, now: SceneClass): Promise<void> {
    if (old === now) return;
    this.replaced.set(old, now);
    this.replaced.delete(now); // （它就是最新的；留着旧的指向会绕成圈）
    const stale = (r: Loaded) => r.cls !== undefined && this.newest(r.cls) !== r.cls;
    await Promise.all([...this.loaded.values()].filter(stale).map(async (r) => { await r.busy; if (stale(r)) await this.load(r); }));
  }
  /** 换上新的时间线。窗口、参数、场景都没变的条目留着不动（不用重新载入），其余的等用到时再载。 */
  async setTimeline(make: (lyrics: Lyrics, audio: AudioData) => TimelineEntry[]): Promise<void> {
    const next = make(this.lyrics, this.audio).filter(this.only), before = new Map(this.loaded), kept: Loaded[] = [];
    this.loaded.clear();
    for (const e of next) {
      const r = before.get(e.id);
      if (r?.scene && sameShot(r.entry, e)) { r.entry = e; this.loaded.set(e.id, r); before.delete(e.id); kept.push(r); } else this.loaded.set(e.id, { entry: e, scene: null, lastT: -1 });
    }
    this.timeline.splice(0, this.timeline.length, ...next); // （原地换：预览、曲线编辑器拿着的是同一个数组）
    this.lastT = -1;
    for (const r of before.values()) if (r.scene) this.drop(r, r.scene);
    // 条目没变、场景文件换了一个的：载入看看是不是还是那个类
    await Promise.all(kept.map(async (r) => {
      let cls: SceneClass | undefined;
      try { cls = this.newest((await r.entry.load!()).default); } catch { /* 载不起来：交给 load 记错误 */ }
      if (cls !== r.cls) { await r.busy; await this.load(r); }
    }));
  }

  /** The song's length, or the timeline's end if it runs longer (a reference re-creation timed to another film). */
  get duration() { return Math.max(this.audio.duration, ...this.timeline.map((e) => e.end)); }

  /**
   * Every loaded scene's cues (Scene.cues), plus a 'cut' cue at each timeline entry's start (meant to land on a
   * beat), in time order. Exported by render.ts `cues` for tools/qa/cuecheck.py.
   */
  cues(): (Cue & { scene: string })[] {
    const out: (Cue & { scene: string })[] = [];
    for (const e of this.timeline) {
      if (e.start > 0.001 && e.load && !e.words) out.push({ t: e.start, name: `cut → ${e.id}`, on: 'beat', scene: e.id });
      const s = this.loaded.get(e.id)?.scene;
      if (s) for (const c of s.cues()) out.push({ ...c, scene: e.id });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  /**
   * Where the active scenes' tracked elements are at t (Scene.track), keyed `entry/name`. Exported per frame by
   * render.ts `track` for tools/qa/trackcheck.py.
   */
  track(t: number): Record<string, TrackPoint> {
    const out: Record<string, TrackPoint> = {};
    for (const e of this.timeline) {
      if (t < e.start || t >= e.end) continue;
      const s = this.loaded.get(e.id)?.scene;
      trackScope.id = e.id; trackScope.t = t;
      if (s) for (const [k, v] of Object.entries(s.track(e.remap ? kfe(t, '时间重映射', e.remap) : t))) out[`${e.id}/${k}`] = v;
    }
    return out;
  }

  /**
   * Let the scenes load what the frame at t needs before it renders (Scene.prepare): every scene on screen anywhere
   * in the frame's shutter (dt x shutter around t, as render() spreads its sub-frames; just t for one sample) gets
   * the frame time and that span, clipped to its window. Resolves when they all have loaded, or null when none had
   * anything to wait for: render right away (callers that may not await, like render.ts sheet, keep working). The
   * export awaits it before every render() with the same dt, samples and shutter; the preview fires it without waiting.
   * A scene whose prepare fails is logged, not fatal: its render() draws what it has.
   */
  prepare(t: number, dt = 1 / 60, samples: number | AdaptiveSampling = 1, shutter = 0.5): Promise<void> | null {
    const w = samples === 1 ? 0 : dt * shutter;
    const waits: Promise<void>[] = [];
    for (const c of this.timesFor(t)) {
      // (sub-frame times are clamped at 0 in render())
      const t0 = Math.max(0, c - w / 2), t1 = Math.max(0, c + w / 2);
      for (const e of this.timeline) {
        if (t1 < e.start || t0 >= e.end) continue;
        const s = this.loaded.get(e.id)?.scene;
        if (!s) continue;
        const fail = (err: unknown) => console.error(`scene ${e.id} prepare error`, err);
        try {
          const p = s.prepare(c, Math.max(t0, e.start), Math.min(t1, e.end));
          if (p) waits.push(p.catch(fail));
        } catch (err) { fail(err); }
      }
    }
    return waits.length ? Promise.all(waits).then(() => {}) : null;
  }

  /** The song times whose scenes the frame at t shows: t, and the two rgbTime reads around a cut. */
  private timesFor(t: number): number[] {
    const lags = this.timeline.filter((e) => !e.load && t >= e.start && t < e.end).map((e) => rgbTimeOf(e, t)?.lag ?? 0);
    const lag = lags.find((d) => d > 0);
    return lag ? [t, t + lag, Math.max(0, t - lag)] : [t];
  }

  private frameFor(e: TimelineEntry, ts: number, dt: number, seeked: boolean, preroll: boolean, under: THREE.Texture | null, tin: number, tout: number): Frame {
    // draggable tracks (kfe) in this scene are named after the entry and placed on the song's time (tracks.ts)
    trackScope.id = e.id; trackScope.t = ts;
    const t = e.remap ? kfe(ts, '时间重映射', e.remap) : ts;
    const beat = this.audio.beatAt(t), bar = this.audio.barAt(t);
    return {
      t, dt, lt: t - e.start, p: (t - e.start) / (e.end - e.start), start: e.start, end: e.end, seeked, preroll,
      beat, bar, beatPhase: beat - Math.floor(beat), barPhase: bar - Math.floor(bar),
      a: this.audio.sample(t), under, tin, tout,
    };
  }

  /**
   * Render song time t. `dt` is the nominal frame step (1/fps). A non-sequential t counts as a
   * seek: stateful scenes are reset and fast-forwarded.
   *
   * Motion blur (offline export; the preview uses 1 sample): `samples` > 1 renders that many sub-frames
   * spread evenly over `shutter` x dt around t and averages them before post-processing, which gives real
   * motion blur plus temporal anti-aliasing. With an AdaptiveSampling the count is chosen per frame:
   * sub-frames are added in nested steps (4, 12, 36 … each set evenly spread over the shutter, see
   * ternaryOffsets) until the estimated remaining error is below `tol` levels. Stepped copies of a moving
   * edge shrink as 1/count, so when a step changes the frame by e, what is left is about e/2
   * (e·(1/3 + 1/9 + …)). A still frame stops at 3 x min; a whip pan goes on until its streaks are
   * continuous instead of stepped copies.
   * Returns the number of sub-frames used.
   */
  render(t: number, dt = 1 / 60, toScreen = true, samples: number | AdaptiveSampling = 1, shutter = 0.5): number {
    const r = this.renderer;
    this.failures = [];
    const seeked = this.lastT < 0 || t < this.lastT - 1e-6 || t - this.lastT > Math.max(0.25, dt * 4);
    this.lastT = t;
    let outTex: THREE.Texture;
    let words: THREE.Texture | null = null;
    let post: PostParams = { ...DEFAULT_POST };
    let n = 1;
    if (samples === 1) {
      SS_TAP.value = -1;
      ({ outTex, words, post } = this.composite(t, dt, seeked));
    } else {
      const adaptive = typeof samples !== 'number';
      let maxAdaptive = adaptive ? samples.max : 0;
      if (adaptive) {
        // sub-frames are rendered out of time order: fine for pure functions of t, not for scenes that integrate state
        const w = dt * shutter;
        const on = this.timeline.filter((e) => t + w / 2 >= e.start && t - w / 2 < e.end);
        const st = on.find((e) => this.loaded.get(e.id)?.scene?.stateful);
        if (st) throw new Error(`adaptive sampling needs stateless scenes; '${st.id}' is stateful (use a fixed --samples)`);
        for (const e of on) if (e.maxSamples) maxAdaptive = Math.min(maxAdaptive, e.maxSamples);
      }
      // shaders that supersample share their 4 taps across the sub-frames when every set holds a multiple
      // of 4 (rotated by k/4 so a tap doesn't always land in the same part of the shutter)
      const cycle = adaptive || samples % 4 === 0;
      // post parameters (shake, flash, zoom, fades, the HUD's paper mode) are read at one point of the shutter,
      // 1/8 of it after t: where the video was tuned (4 sub-frames, the third) and a point every adaptive set
      // includes. (A flash that starts between t and there shows at its peak on this frame, not one frame on.)
      const POST_U = 0.125;
      let nearest = Infinity, wordsOn = false;
      // sub-frame k at shutter offset u (-0.5..0.5), summed into `into`; `step` = the sub-frame spacing
      const sub = (k: number, u: number, into: THREE.WebGLRenderTarget, step: number) => {
        SS_TAP.value = cycle ? (k + (k >> 2)) % 4 : -1;
        SUBFRAME.k = k;
        SUBFRAME.s = cycle ? u + 0.5 : -1;
        // (clamped at 0: before the song no scene is active, and frame 0 would come out half black)
        SUBFRAME.t = Math.max(0, t + dt * shutter * u);
        const res = this.composite(SUBFRAME.t, step, seeked && k === 0);
        this.accum.u.src!.value = res.outTex;
        this.accum.render(r, into);
        if (res.words) {
          const w = this.wordTargets();
          if (!wordsOn) { clearRT(r, w.sum, [0, 0, 0], 0); wordsOn = true; }
          w.add.u.src!.value = res.words;
          w.add.render(r, into === this.sumRT ? w.sum : w.next);
        }
        const d = Math.abs(u - POST_U);
        if (d < nearest - 1e-9 || (d < nearest + 1e-9 && u > POST_U)) { nearest = d; post = res.post; }
      };
      clearRT(r, this.sumRT, [0, 0, 0], 0);
      SUBFRAME.frame = t;
      try {
        if (!adaptive) {
          n = samples;
          for (let k = 0; k < n; k++) sub(k, (k + 0.5) / n - 0.5, this.sumRT, dt / n);
        } else {
          const lg3 = (x: number) => Math.log(x / 4) / Math.log(3);
          const lo = Math.max(0, Math.round(lg3(samples.min))), hi = Math.max(lo, Math.floor(lg3(maxAdaptive) + 1e-9));
          const u = ternaryOffsets(hi);
          n = 4 * 3 ** lo;
          this.lastErrors = [];
          for (let k = 0; k < n; k++) sub(k, u[k]!, this.sumRT, dt / n);
          for (let l = lo; l < hi; l++) {
            clearRT(r, this.newRT, [0, 0, 0], 0);
            if (wordsOn) clearRT(r, this.wordTargets().next, [0, 0, 0], 0);
            for (let k = n; k < 3 * n; k++) sub(k, u[k]!, this.newRT, dt / (3 * n));
            let err = this.sampleError(n, this.sumRT, this.newRT) / 2;
            if (wordsOn) { const w = this.wordTargets(); err = Math.max(err, this.sampleError(n, w.sum, w.next) / 2); w.add.u.src!.value = w.next.texture; w.add.render(r, w.sum); }
            this.lastErrors.push(err);
            this.comp.draw(r, this.newRT.texture, this.sumRT, { mode: 'add', opacity: 1, premult: false });
            n *= 3;
            if (err < samples.tol) break;
          }
        }
      } finally {
        // a scene that throws must not leave the sub-frame state half set (the next frame would read it)
        SS_TAP.value = -1;
        SUBFRAME.k = SUBFRAME.s = -1;
        SUBFRAME.frame = SUBFRAME.t = NaN;
      }
      this.average.u.src!.value = this.sumRT.texture; this.average.u.k!.value = 1 / n;
      this.average.render(r, this.avgRT);
      outTex = this.avgRT.texture;
      if (wordsOn) { const w = this.wordTargets(); this.comp.draw(r, w.sum.texture, w.avg, { mode: 'replace', opacity: 1 / n, premult: false }); words = w.avg.texture; }
    }
    this.lastSamples = n;
    if ((post.phosphor ?? 0) > 0) outTex = this.phosphor(t, outTex, post.phosphor);
    outTex = this.finish(outTex, words, post);
    const hudTex = this.hud.draw(t, { opacity: this.hudOff ? 0 : post.hud, watermark: post.watermark, paper: post.paper, slate: this.slate ? this.slateAt(t) : null });
    this.post.render(r, outTex, hudTex, this.finalRT, post, t);
    this.lastPost = post;
    if (toScreen) {
      this.blit.u.src!.value = this.finalRT.texture;
      this.blit.render(r, null);
    }
    return n;
  }

  /**
   * CRT phosphor persistence (post.phosphor = p): the light of the refreshes before this one is still fading on the
   * glass. The frame is rendered again at t − k/60 (one sample each) and combined as max(frame, p^k · earlier
   * frame): static things stay as they are, a bright thing that moves leaves fading copies, a bright pixel turning
   * dark lags. Blue fades faster (p^1.6k). Still a pure function of t; skipped with stateful scenes on screen.
   */
  private phosphor(t: number, cur: THREE.Texture, p: number): THREE.Texture {
    const r = this.renderer, q = Math.min(p, 0.9);
    const on = this.timeline.filter((e) => t >= e.start - 0.1 && t < e.end);
    if (this.anyStateful(on, 'phosphor persistence')) return cur;
    const K = Math.min(6, Math.ceil(Math.log(0.03) / Math.log(q)));
    this.blit.u.src!.value = cur;
    this.blit.render(r, this.persist[0]!);
    let a = 0;
    SS_TAP.value = -1;
    for (let k = 1; k <= K; k++) {
      const g = this.composite(Math.max(0, t - k / 60), 1 / 60, false).outTex;
      const w = q ** k;
      this.persistPass.u.a!.value = this.persist[a]!.texture;
      this.persistPass.u.b!.value = g;
      (this.persistPass.u.w!.value as THREE.Vector3).set(w, w, q ** (1.6 * k));
      this.persistPass.render(r, this.persist[1 - a]!);
      a = 1 - a;
    }
    return this.persist[a]!.texture;
  }

  /**
   * How far the displayed frame (8-bit levels, worst block) moves when the 2n sub-frames summed in `next`
   * are merged with the n summed in `sum`. Stepped copies of a fast edge differ between the two
   * interleaved sets; a converged streak does not.
   */
  private sampleError(n: number, sum: THREE.WebGLRenderTarget, next: THREE.WebGLRenderTarget) {
    const r = this.renderer;
    this.errPass.u.a!.value = sum.texture;
    this.errPass.u.b!.value = next.texture;
    this.errPass.u.invA!.value = 1 / n;
    this.errPass.u.invB!.value = 1 / (2 * n);
    this.errPass.render(r, this.errRT);
    this.maxPass.u.e!.value = this.errRT.texture;
    this.maxPass.render(r, this.maxRT);
    r.readRenderTargetPixels(this.maxRT, 0, 0, this.maxRT.width, this.maxRT.height, this.errBuf);
    let m = 0;
    for (let i = 0; i < this.errBuf.length; i += 4) m = Math.max(m, this.errBuf[i]!);
    return m;
  }

  /** 字层累加要用的几张渲染目标。 */
  private wordTargets() {
    if (!this.wordAcc) {
      const rt = (type: THREE.TextureDataType = THREE.HalfFloatType) => makeRT(W, H, { depthBuffer: false, type });
      const add = new FSPass(`uniform sampler2D src;
        void main() { vec4 c = texture(src, vUv); fragColor = abs(c.r) <= 6e4 && abs(c.g) <= 6e4 && abs(c.b) <= 6e4 && abs(c.a) <= 6e4 ? c : vec4(0.0); }`,
        { src: { value: null } }, { blending: THREE.CustomBlending, transparent: true }), m = add.mat;
      m.blendSrc = m.blendDst = m.blendSrcAlpha = m.blendDstAlpha = THREE.OneFactor;
      this.wordAcc = { mix: rt(), sum: rt(THREE.FloatType), next: rt(THREE.FloatType), avg: rt(), add };
    }
    return this.wordAcc;
  }

  /** 一帧叠好以后做一次的事：画面的效果（post.picture）、成像（post.look）、把字合上来。都没写就原样返回。 */
  private finish(pic: THREE.Texture, words: THREE.Texture | null, post: PostParams): THREE.Texture {
    const r = this.renderer;
    if (post.picture.some(Boolean)) {
      const dst = this.clipRT.find((x) => x.texture !== pic)!;
      try { this.clipFx.run(r, pic, dst, post.picture, { pxs: SCALE, edge: 'clamp' }); pic = dst.texture; } catch (err) { this.fail('post.picture', '画面效果出错', err); }
    }
    if (post.look) return (this.develop ??= new Develop()).run(r, pic, words, post.look);
    if (!words) return pic;
    const dst = this.transRT.find((x) => x.texture !== pic)!;
    this.comp.draw(r, pic, dst, { mode: 'replace', premult: false });
    this.comp.draw(r, words, dst, { premult: false });
    return dst.texture;
  }

  /** 这一帧里有东西出错：打进控制台，也记进 failures。 */
  private fail(id: string, what: string, err: unknown) {
    console.error(what, err);
    this.note(id, `${what}: ${(err as Error)?.stack ?? err}`);
  }
  /** 记进 failures；同一处的同一个错一帧只记一次（子帧会重复很多遍）。 */
  private note(id: string, message: string) {
    if (!this.failures.some((f) => f.id === id && f.message === message)) this.failures.push({ id, message });
  }

  /** Whether one of `on` integrates state (it cannot be rendered at another time); says once what is skipped for it. */
  private anyStateful(on: TimelineEntry[], what: string) {
    const st = on.find((e) => this.loaded.get(e.id)?.scene?.stateful);
    if (st && !this.warned.has(what)) { this.warned.add(what); console.warn(`${what} skipped: '${st.id}' is stateful`); }
    return !!st;
  }

  /**
   * The entries on screen at t: decided by the frame's own time, so in a multi-sample render every sub-frame of a frame
   * sees the same scenes, and a hard cut on a frame stays a cut instead of a half-and-half dissolve (AE: a layer starts
   * on a frame). Each scene still gets the sub-frame's time, kept inside its own window.
   */
  private onAt(t: number) {
    const tf = Number.isNaN(SUBFRAME.frame) ? t : SUBFRAME.frame;
    return this.timeline.filter((e) => tf >= e.start && tf < e.end);
  }

  /**
   * Everything on screen at t as one HDR texture (no post): the scenes, then the effect clips over them. `dt` is the
   * step handed to scenes (the frame step, or the sub-frame spacing); `seeked` says time jumped before this call.
   */
  private composite(t: number, dt: number, seeked: boolean): { outTex: THREE.Texture; words: THREE.Texture | null; post: PostParams } {
    const clips = this.onAt(t).filter((e) => !e.load);
    let { outTex, post } = this.scenes(t, dt, seeked);
    const split = clips.map((e) => rgbTimeOf(e, t)).find((s) => s);
    if (split) outTex = this.splitTime(t, dt, outTex, split);
    // effect clips: adjustment layers over the whole frame, across cuts
    let k = 0;
    for (const e of clips) {
      post = { ...post, ...entryPost(e, t), ...this.urlPost };
      const list = e.effects?.(t, t - e.start) ?? [];
      if (!list.some(Boolean)) continue;
      const dst = this.clipRT[k]!;
      try {
        this.clipFx.run(this.renderer, outTex, dst, list, { pxs: SCALE, edge: e.edge ?? 'clamp' });
        outTex = dst.texture;
        k ^= 1;
      } catch (err) { this.fail(e.id, `effect clip ${e.id} error`, err); }
    }
    // 字最后画：画它时可能要用掉上面的临时目标，画面已经在自己那张里了
    const w = this.wordLayer(t, dt, seeked, post);
    return { outTex, words: w.tex, post: w.post };
  }

  /** 屏上的字层条目（TimelineEntry.words），按时间线的顺序叠成一张（预乘、线性）；没有就是 null。 */
  private wordLayer(t: number, dt: number, seeked: boolean, post: PostParams): { tex: THREE.Texture | null; post: PostParams } {
    const on = this.onAt(t).filter((e) => e.load && e.words);
    if (!on.length) return { tex: null, post };
    const r = this.renderer, texs = on.map((e, i) => {
      const rt = (this.wordRT[i] ??= makeRT(W, H)), rec = this.loaded.get(e.id);
      if (rec?.error) this.note(e.id, rec.error);
      clearRT(r, rt, [0, 0, 0], 0);
      if (!rec?.scene) return rt.texture;
      const ov = this.drawEntry(e, rec, rt, t, dt, seeked, null, 1, 0, [0, 0, 0, 0]);
      post = { ...post, ...entryPost(e, t), ...(ov ?? {}), ...this.urlPost };
      return rt.texture;
    });
    if (texs.length === 1) return { tex: texs[0]!, post };
    const { mix } = this.wordTargets();
    clearRT(r, mix, [0, 0, 0], 0);
    for (const x of texs) this.comp.draw(r, x, mix, { premult: false });
    return { tex: mix.texture, post };
  }

  /** TimelineEntry.rgbTime：t + lag、t、t − lag 三个时刻的画面各进一个通道。`now` 是已经渲好的 t 时刻。 */
  private splitTime(t: number, dt: number, now: THREE.Texture, s: RgbTime): THREE.Texture {
    if (this.anyStateful(this.timeline.filter((e) => t + s.lag >= e.start && t - s.lag < e.end), 'rgbTime')) return now;
    this.ghostRT ??= makeRT(W, H, { depthBuffer: false });
    if (!this.ghostPass) {
      this.ghostPass = new FSPass(`uniform sampler2D src; uniform vec3 mask; uniform float gray;
        void main() { vec4 c = texture(src, vUv); fragColor = vec4(mix(c.rgb, vec3(luma(c.rgb)), gray) * mask, mask.g); }`,
        { src: { value: null }, mask: { value: new THREE.Vector3() }, gray: { value: 0 } }, { blending: THREE.CustomBlending, transparent: true });
      const m = this.ghostPass.mat;
      m.blendSrc = m.blendDst = m.blendSrcAlpha = m.blendDstAlpha = THREE.OneFactor; // 三遍相加
    }
    const p = this.ghostPass;
    clearRT(this.renderer, this.ghostRT, [0, 0, 0], 0);
    const add = (tex: THREE.Texture, rgb: [number, number, number]) => {
      p.u.src!.value = tex; (p.u.mask!.value as THREE.Vector3).set(...rgb); p.u.gray!.value = s.gray ?? 0.9;
      p.render(this.renderer, this.ghostRT);
    };
    // （先抄 now：再渲别的时刻会用掉它所在的渲染目标）。amount < 1：now 三个通道都留一部分
    const k = Math.min(1, Math.max(0, s.amount ?? 1)), g = 1 - k;
    if (g > 0) { const gray = s.gray; s = { ...s, gray: 0 }; add(now, [g, 0, g]); s = { ...s, gray }; }
    add(now, [0, 1, 0]);
    const { frame, t: sub } = SUBFRAME;
    try {
      for (const [d, rgb] of [[s.lag, [k, 0, 0]], [-s.lag, [0, 0, k]]] as [number, [number, number, number]][]) {
        SUBFRAME.frame = frame + d; SUBFRAME.t = sub + d;
        add(this.scenes(Math.max(0, t + d), dt, false).outTex, rgb);
      }
    } finally { SUBFRAME.frame = frame; SUBFRAME.t = sub; }
    return this.ghostRT.texture;
  }

  /** 调色套在一张渲染目标上，原地换掉（grade.ts）；没调过的条目什么都不做。 */
  private gradeInPlace(rt: THREE.WebGLRenderTarget, list: EffectList) {
    if (!list.length) return;
    const pxs = rtScale(rt), tmp = this.clipFx.acquire(rt.width, rt.height, pxs);
    this.clipFx.run(this.renderer, rt.texture, tmp, list, { pxs });
    this.comp.draw(this.renderer, tmp.texture, rt, { mode: 'replace', premult: false });
    this.clipFx.release(tmp);
  }

  /** 画一个条目：有状态的场景先补跑，出错涂暗红（字层涂透明）并记下来。返回它给的后期参数。 */
  private drawEntry(e: TimelineEntry, rec: Loaded, rt: THREE.WebGLRenderTarget, t: number, dt: number, seeked: boolean, under: THREE.Texture | null, tin: number, tout: number,
    failed: [number, number, number, number] = [0.25, 0, 0, 1]): PostOverrides | void {
    const r = this.renderer, s = rec.scene!;
    const ts = Math.min(Math.max(t, e.start), e.end - 1e-6);
    // (sub-frames of one frame may step back within its shutter: not a seek)
    const sceneSeeked = seeked || rec.lastT < 0 || Math.abs(t - rec.lastT) > 0.25;
    let ov: PostOverrides | void = undefined;
    glyphScope.id = e.id; glyphScope.t = t;
    const held = r.info.memory.textures;
    try {
      if (s.stateful && sceneSeeked) {
        s.reset();
        const from = Math.max(e.start, t - s.prerollMax);
        const step = 1 / 60;
        let first = true;
        for (let pt = from; pt < t - step * 0.5; pt += step) {
          s.render(this.frameFor(e, pt, first ? 0 : step, first, true, null, 1, 0), rt);
          first = false;
        }
      }
      ov = s.render(this.frameFor(e, ts, sceneSeeked ? 0 : dt, sceneSeeked && !s.stateful, false, under, tin, tout), rt);
      if (!rec.ownGrade) this.gradeInPlace(rt, gradeOf(e));
    } catch (err) {
      this.fail(e.id, `scene ${e.id} render error`, err);
      clearRT(r, rt, [failed[0], failed[1], failed[2]], failed[3]);
    }
    rec.textures = (rec.textures ?? 0) + r.info.memory.textures - held;
    rec.lastT = t;
    return ov;
  }

  /** Render and composite the scenes active at t, transitions included. */
  private scenes(t: number, dt: number, seeked: boolean): { outTex: THREE.Texture; post: PostParams } {
    const r = this.renderer;
    const active = this.onAt(t).filter((e) => e.load && !e.words).sort((a, b) => a.start - b.start);
    let post: PostParams = { ...DEFAULT_POST };
    let under: THREE.Texture | null = null;
    let outTex: THREE.Texture | null = null;

    active.forEach((e, idx) => {
      const rec = this.loaded.get(e.id);
      const rt = this.rts[idx % this.rts.length]!;
      const prev = active[idx - 1], next = active[idx + 1];
      const tin = prev ? Math.min(1, (t - e.start) / Math.max(1e-3, prev.end - e.start)) : 1;
      const tout = next ? Math.max(0, (t - next.start) / Math.max(1e-3, e.end - next.start)) : 0;
      if (rec?.error) this.note(e.id, rec.error);
      if (!rec?.scene) {
        // dark red: it failed; black: not loaded yet (the preview's first moments)
        clearRT(r, rt, rec?.error ? [0.25, 0.0, 0.0] : [0, 0, 0]);
        under = rt.texture; outTex = rt.texture;
        return;
      }
      const s = rec.scene;
      const ov = this.drawEntry(e, rec, rt, t, dt, seeked, idx > 0 ? under : null, tin, tout);
      post = { ...post, ...entryPost(e, t), ...(ov ?? {}), ...this.urlPost };
      if (idx > 0 && !s.handlesTransition && under && e.transition) {
        const dur = Math.max(1e-3, prev!.end - e.start), lt = t - e.start;
        const target = this.transRT.find((x) => x.texture !== under)!;
        this.transComp ??= new Comp({ renderer: r, comp: this.comp }, { bg: '#000000' });
        try {
          this.transComp.render(t, target, e.transition(t, { from: under, to: rt.texture, lt, dur, p: Math.min(1, Math.max(0, lt / dur)) }));
          outTex = target.texture;
        } catch (err) {
          this.fail(e.id, `transition into ${e.id} error`, err);
          outTex = rt.texture;
        }
      } else if (idx > 0 && !s.handlesTransition && under) {
        // default: crossfade from the previous scene over the overlap
        this.xfade.u.a!.value = under;
        this.xfade.u.b!.value = rt.texture;
        this.xfade.u.k!.value = tin;
        this.xfade.render(r, this.mixRT);
        outTex = this.mixRT.texture;
      } else outTex = rt.texture;
      under = outTex;
    });

    if (!outTex) { clearRT(r, this.rts[0]!, [0, 0, 0]); outTex = this.rts[0]!.texture; }
    return { outTex: outTex as THREE.Texture, post };
  }

  /** What the animatic slate shows at t. */
  private slateAt(t: number) {
    const bar = this.audio.barAt(t), bars = Math.max(1, Math.round(this.audio.barAt(this.duration)));
    const on = this.timeline.filter((e) => t >= e.start && t < e.end);
    return {
      bar: `${String(Math.floor(bar) + 1).padStart(2, '0')}/${bars}`,
      line: `${on.map((e) => e.id).join(' + ') || '—'} · ${this.audio.section(t)?.name ?? ''} · ${t.toFixed(2)}s`,
      beat: Math.floor((bar - Math.floor(bar)) * 4 + 1e-6),
    };
  }

  /** RGBA8 pixels of the last rendered frame (bottom-up rows), PW x PH. */
  readPixels(buf?: Uint8Array) {
    const out = buf ?? new Uint8Array(PW * PH * 4);
    this.renderer.readRenderTargetPixels(this.finalRT, 0, 0, PW, PH, out);
    return out;
  }

  /**
   * Same pixels as readPixels(), read through a pixel-pack buffer and a fence instead of a blocking
   * readPixels: several times faster in Chrome (~15 ms instead of ~40 ms at 1080p, ~150 ms at 4K).
   */
  async readPixelsAsync(buf?: Uint8Array) {
    const out = buf ?? new Uint8Array(PW * PH * 4);
    await this.renderer.readRenderTargetPixelsAsync(this.finalRT, 0, 0, PW, PH, out);
    return out;
  }
}
