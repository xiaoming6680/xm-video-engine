// 序列帧和视频素材（底座）：Blender、AE 或别的渲染器出的 PNG / JPG / EXR 序列，或者 tools/footage.py 把视频抽成的帧，
// 按时间取帧成纹理。场景里自己画（Plate.draw / texture），或者当合成的图层来源（layers.ts 的 footage：带变换、蒙版、效果、3D）。
// 整条时间线就是一段序列帧时用参考柜的 PlateScene（library/kit/plate.ts）。
//
// 为什么要它：写实的光影、布料、流体这些在网页里实时做不了也不值得做，交给离线渲染器出帧，引擎只管叠字、叠图形、卡点和后期；
// 实拍和录屏也一样当素材叠。思路来自 mg-styles-15（MIT）的 demos/04-3d-render：Blender 渲序列帧，网页只叠字和颗粒。
// 卡点：渲染是同步的，整段预载又放不下（1080p 一帧解码后 8 MB，半浮点 EXR 16 MB），所以逐帧预取：
// Scene.prepare(t) 在渲这一帧之前把要用的帧解码、上传成纹理（导出时引擎等它，预览不等、先显示上一张），
// 顺着时间方向多读几帧，LRU 只留几张。用在合成里时场景的 prepare 转给 comp.prepare（layers.ts）。
// 序列帧自带运动模糊：一帧之内所有子帧用同一张（shutterT(t, 0)），引擎自己画的东西照常按子帧糊。
// 可选每帧相机 JSON（位置、朝向、fov，可附带物体位置）：applyCamera 让 three 相机和渲染器的对上，
// 再用 Space.camera（engine/space.ts）交给合成的摄像机，3D 图层和 three 场景就都跟着 Blender 的相机走。
// 序列放在开发服务器服务的目录里（audio、data、assets、refs，见 vite.config.ts）；大序列别进 git。
//
// 三个可选项（默认都关，关着时一帧就是一张原图）：
//   blend    相邻两帧按时间混合（AE 的帧混合）：慢放、24 帧素材放进 60 帧时不一顿一顿。动得快的地方会看到两个影子，
//            那种用 tools/retime.py 按光流补帧；帧率和导出一样、又不变速的序列不用开
//   mipmaps  多级缩略图：序列显示得比自己小很多（小窗、远处的屏幕）时不闪
//   tone     场景线性的序列在这里做色调映射：'khronos' 和 Blender 里默认的 Khronos PBR Neutral 一样
//
// 分灯光组的镜头用 PlateSet（tools/blender/render.py 的 groups：每组灯单独渲一套，在线性光里相加就是整图）。合成时每组随时间
// 给亮度和颜色，灯跟着音乐亮灭不用重渲：
//
//   hall = await loadPlateSet(this.ctx.renderer, '/assets/blender/hall');                       // init 里；读 frames.json、cam.json
//   prepare(t, t0, t1) { return this.hall.prepare(t, t0, t1); }
//   render(f, out) { this.hall.draw(this.ctx.comp, out, f.t, { lamps: 1 + 2 * kick(shutterT(f.t, 0)), sun: 0.4, neon: { gain: 2, color: '#ff4060' } }); }
//   comp.layers = [{ name: 'hall', footage: this.hall.lit((t) => ({ lamps: 1 + 2 * kick(shutterT(t, 0)) })), effects: […] }];   // 或当一个图层
//
//   没写的组按 1（渲出来多亮就多亮）。颜色是乘上去的，想在合成时随便换颜色的灯，渲的时候用白光。
//   卡在拍子上的闪，亮度按这一帧自己的时刻取（shutterT(t, 0)）：按子帧取的话，落拍那一帧只有一半子帧是亮的，闪晚一帧才到顶。
//   渲的时候没写 linear 的镜头，相加后按 Khronos PBR Neutral 映射，和不分组渲出来一个样子；写了 linear 的不映射，自己在后期压高光。
//   帧号是歌曲帧号：默认第 n 帧在歌曲第 n / fps 秒。放进从镜头开头起算时间的合成（Comp 的 start）里，给 { at: 0 }。
//
//   plate = new Plate(this.ctx.renderer, { src: '/assets/blender/shot1/####.png', fps: 60, last: 480, camera: '/assets/blender/shot1/cam.json' });
//   await plate.init();                                                     // 场景 init 里；相机 JSON 这时读
//   prepare(t, t0, t1) { return this.plate.prepare(t, t0, t1); }            // 场景的 prepare
//   render(f, out) { this.plate.draw(this.ctx.comp, out, f.t); … }
//   clip = await loadFootage(this.ctx.renderer, '/assets/footage/clip');     // tools/footage.py 抽的帧（meta.json 给 fps、帧数、尺寸）
import * as THREE from 'three';
import { FSPass, W, H, SUBFRAME, type BlendMode, type Compositor } from './gl';
import { shutterT } from './util';

type V3 = [number, number, number];

/** How the plate fills the frame: crop to fill ('cover'), fit whole with bars ('contain'), or distort ('stretch'). */
export type PlateFit = 'cover' | 'contain' | 'stretch';
export type PlateTone = 'khronos';

/** What a Comp layer's `footage` takes (layers.ts): a Plate, or a PlateSet with its lights (PlateSet.lit). */
export interface Footage {
  /** Frame size (px) once known, 0 before. */
  readonly width: number;
  readonly height: number;
  /** PlateOptions.shutter: how much of the export's shutter picks the frame (0 = one frame for all sub-frames). */
  readonly shutter?: number;
  prepare(t: number, t0?: number, t1?: number): Promise<void> | undefined;
  /** The picture at source time t; `clock` is the layer's comp time, which lights follow (a remapped source keeps the beat). */
  texture(t: number, clock?: number): THREE.Texture | null;
  /** Whether that texture's colour is already multiplied by its alpha. */
  premultiplied(tex: THREE.Texture): boolean;
}

export interface PlateOptions {
  /**
   * Frame URL template: a run of '#' is the zero-padded frame number ('/refs/shot1/####.png'), or printf '%04d' / '%d'.
   * PNG and JPG decode with createImageBitmap (sRGB unless `linear`), .exr with three's EXRLoader (half float, linear).
   */
  src: string;
  /** The sequence's frame rate. */
  fps: number;
  /** First and last frame numbers on disk (inclusive). first defaults to 1 (Blender's default start). */
  first?: number;
  last: number;
  /** Song time at which frame `first` shows (default 0; PlateScene uses the entry's start). */
  at?: number;
  /** Playback speed (0.5 = half speed, each frame held twice as long). */
  speed?: number;
  /** Before the first / after the last frame: hold the end frame (default), loop the sequence, or draw nothing. */
  outside?: 'hold' | 'loop' | 'none';
  /** Per-element shutter for picking frames: 0 (default) = one frame for all of an export frame's sub-frames (the
   *  sequence carries its own motion blur); 1 = each sub-frame picks its own (a high-fps sequence rendered sharp). */
  shutter?: number;
  /** How the frames fill the W x H frame (default 'cover'); applyCamera matches it. */
  fit?: PlateFit;
  /** 8-bit images hold linear values, not sRGB (data passes). EXR is always linear. */
  linear?: boolean;
  /** Colour is premultiplied by alpha (default: EXR yes, PNG / JPG no). */
  premultiplied?: boolean;
  /** Mix the two neighbouring frames by time instead of holding one until the next (default false). */
  blend?: boolean;
  /** Mipmaps, for a plate shown much smaller than its pixels (default false). */
  mipmaps?: boolean;
  /** Tone-map scene-linear frames: 'khronos' is Blender's Khronos PBR Neutral (default: shown as they are). */
  tone?: PlateTone;
  /** Decoded frames kept (LRU, default 8) and frames read ahead in the direction time moves (default 2). */
  cache?: number;
  ahead?: number;
  /** URL of the per-frame camera JSON (see PlateCam). */
  camera?: string;
}

/**
 * One frame's camera from the camera JSON: `{ fps?, first?, fov?, axes?, frames: [{ f?, p, q? | at?, up?, fov?, near?,
 * far?, points? }] }`. `f` is the frame number (default: first + index). Three.js conventions (Y up, the camera looks
 * down its −Z, `q` a quaternion [x, y, z, w], `fov` vertical degrees); `"axes": "blender"` takes Blender's Z-up world
 * instead (positions as Blender shows them, `q` from matrix_world, still [x, y, z, w]) and converts. `points`: world
 * positions of things in the shot at that frame (empties, a tracked object), for overlays that stick to them.
 */
export interface PlateCam {
  p: V3;
  q?: [number, number, number, number];
  at?: V3;
  up?: V3;
  fov?: number;
  near?: number;
  far?: number;
  points?: Record<string, V3>;
}

// ------------------------------------------------------------------ pure helpers (tests/plate.test.ts)

/** The URL of frame `n`: the template's '#' run or printf %d / %0Nd replaced by the number. */
export function frameUrl(src: string, n: number): string {
  const hash = /#+/.exec(src);
  if (hash) return src.slice(0, hash.index) + String(n).padStart(hash[0].length, '0') + src.slice(hash.index + hash[0].length);
  const pf = /%(0?)(\d*)d/.exec(src);
  if (pf) return src.slice(0, pf.index) + String(n).padStart(pf[1] ? +(pf[2] || 0) : 0, '0') + src.slice(pf.index + pf[0].length);
  throw new Error(`plate: no frame number in '${src}' (use #### or %04d)`);
}

export type PlateTiming = Pick<PlateOptions, 'fps' | 'first' | 'last' | 'at' | 'speed' | 'outside'>;

/** Frames since `first` at time x, unbounded (the stepped clock: a frame holds from its time until the next one's). */
export function plateIndex(x: number, o: PlateTiming): number {
  return Math.floor((x - (o.at ?? 0)) * o.fps * (o.speed ?? 1) + 1e-6);
}

/** Frame number for an index from plateIndex, after `outside` (null: none shown). */
export function plateNumber(i: number, o: PlateTiming): number | null {
  const first = o.first ?? 1, count = o.last - first + 1;
  if (count <= 0) return null;
  if (i >= 0 && i < count) return first + i;
  const out = o.outside ?? 'hold';
  if (out === 'none') return null;
  if (out === 'loop') return first + (((i % count) + count) % count);
  return i < 0 ? first : o.last;
}

/** The frame number shown at time x (no shutter applied: pass shutterT(t, …) for the time inside a render). */
export function plateFrame(x: number, o: PlateTiming): number | null {
  return plateNumber(plateIndex(x, o), o);
}

/** The frames on either side of time x and how much of the later one shows (w, 0 on a frame's own time): what `blend` mixes. */
export function platePair(x: number, o: PlateTiming): { a: number | null; b: number | null; w: number } {
  const i = plateIndex(x, o), a = plateNumber(i, o), b = plateNumber(i + 1, o);
  const w = (x - (o.at ?? 0)) * o.fps * (o.speed ?? 1) - i;
  return { a, b, w: a === null || b === null || a === b || w < 1e-4 ? 0 : w };
}

/**
 * How much of the frame the plate spans, [sx, sy] (fractions of W and H; above 1 = cropped). `pa` / `fa`: the
 * plate's and the frame's aspect (width / height).
 */
export function fitScale(pa: number, fa: number, fit: PlateFit = 'cover'): [number, number] {
  if (fit === 'stretch' || !(pa > 0) || Math.abs(pa - fa) < 1e-9) return [1, 1];
  const wider = pa > fa;
  if (fit === 'cover') return wider ? [pa / fa, 1] : [1, fa / pa];
  return wider ? [1, fa / pa] : [pa / fa, 1];
}

/**
 * The engine camera's vertical fov (deg) and aspect that line up with a plate shot at `fov` (vertical deg), drawn with
 * fitScale's [sx, sy]: the plate's view, cropped or letterboxed the same way.
 */
export function fitCamera(fov: number, pa: number, s: [number, number]): { fov: number; aspect: number } {
  const T = Math.tan((fov * Math.PI) / 360);
  return { fov: (2 * Math.atan(T / s[1]) * 180) / Math.PI, aspect: (pa * s[1]) / s[0] };
}

// Blender's Z-up world to three's Y-up one: a −90° turn about X, (x, y, z) → (x, z, −y)
const Q_BLENDER = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const fromBlender = (v: V3): V3 => [v[0], v[2], -v[1]];

/** The camera JSON as frame number → PlateCam, in three.js conventions (see PlateCam). */
export function parseCameras(json: any, first = 1): Map<number, PlateCam> {
  const out = new Map<number, PlateCam>();
  const blender = json?.axes === 'blender', f0 = json?.first ?? first;
  (json?.frames ?? []).forEach((r: any, i: number) => {
    let c: PlateCam = { p: r.p, q: r.q, at: r.at, up: r.up, fov: r.fov ?? json.fov, near: r.near, far: r.far, points: r.points };
    if (blender) {
      const q = c.q ? new THREE.Quaternion(...c.q).premultiply(Q_BLENDER) : null;
      c = {
        ...c, p: fromBlender(c.p), q: q ? [q.x, q.y, q.z, q.w] : undefined, at: c.at && fromBlender(c.at), up: c.up ? fromBlender(c.up) : c.at ? [0, 1, 0] : undefined,
        points: c.points && Object.fromEntries(Object.entries(c.points).map(([k, v]) => [k, fromBlender(v)])),
      };
    }
    out.set(r.f ?? f0 + i, c);
  });
  return out;
}

const mix3 = (a: V3, b: V3, w: number): V3 => [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];

/** The camera between two frames' records (`blend`): overlays stay on the mixed picture. */
export function mixCam(a: PlateCam, b: PlateCam, w: number): PlateCam {
  const q = a.q && b.q ? new THREE.Quaternion(...a.q).slerp(new THREE.Quaternion(...b.q), w) : null;
  return {
    ...a, p: mix3(a.p, b.p, w), q: q ? [q.x, q.y, q.z, q.w] : a.q, at: a.at && b.at ? mix3(a.at, b.at, w) : a.at, up: a.up && b.up ? mix3(a.up, b.up, w) : a.up,
    fov: a.fov !== undefined && b.fov !== undefined ? a.fov + (b.fov - a.fov) * w : a.fov,
    points: a.points && Object.fromEntries(Object.entries(a.points).map(([k, v]) => [k, b.points?.[k] ? mix3(v, b.points[k], w) : v])),
  };
}

/** A light group at one moment: a brightness factor, linear rgb factors, or a factor and a colour (CSS or linear rgb). */
export type Gain = number | V3 | { gain?: number; color?: string | V3 };
/** Gains by group name; a group that is not named stays as rendered (1). */
export type Gains = Record<string, Gain>;

/** A gain as linear rgb factors. */
export function gainRGB(g: Gain | undefined): V3 {
  if (g === undefined) return [1, 1, 1];
  if (typeof g === 'number') return [g, g, g];
  if (Array.isArray(g)) return g;
  const k = g.gain ?? 1, c = typeof g.color === 'string' ? new THREE.Color(g.color).toArray() : g.color ?? [1, 1, 1];
  return [c[0]! * k, c[1]! * k, c[2]! * k];
}

/** GET a JSON file; `hint` says what writes it. (A dev server may answer a missing file with its index page.) */
async function fetchJson<T>(url: string, hint: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok || /text\/html/.test(r.headers.get('content-type') ?? '')) throw new Error(`${url} not found (${hint})`);
  return (await r.json()) as T;
}

// ------------------------------------------------------------------ adding frames up

/** One picture in a sum: its colour times `rgb`, its alpha times `a`; `straight`: colour not multiplied by alpha yet. */
interface Term { tex: THREE.Texture; rgb: V3; a: number; straight: boolean }

const MAX_TERMS = 8, SLOTS = Array.from({ length: MAX_TERMS }, (_, i) => i), COVER = '2.0';
const SUM_FRAG = /* glsl */ `
  ${SLOTS.map((i) => `uniform sampler2D uT${i};`).join(' ')}
  uniform vec4 uK[${MAX_TERMS}]; uniform bool uStraight[${MAX_TERMS}]; uniform int uN; uniform bool uTone;
  vec4 term(sampler2D t, int i) {
    if (i >= uN) return vec4(0.0);
    vec4 c = texelFetch(t, ivec2(gl_FragCoord.xy), 0);
    return vec4(uStraight[i] ? c.rgb * c.a : c.rgb, c.a) * uK[i];
  }
  // Khronos PBR Neutral (https://github.com/KhronosGroup/ToneMapping): the curve of Blender's view of that name
  vec3 neutral(vec3 c) {
    float x = min(c.r, min(c.g, c.b)), d = 0.24;
    c -= x < 0.08 ? x - 6.25 * x * x : 0.04;
    float peak = max(c.r, max(c.g, c.b));
    if (peak < 0.76) return c;
    float top = 1.0 - d * d / (peak + d - 0.76);
    return mix(c * top / peak, vec3(top), 1.0 - 1.0 / (0.15 * (peak - top) + 1.0));
  }
  // A partly covered pixel (tools/blender/lib/comp.py does the same): what covers it is mapped by its own colour, not the
  // one multiplied by alpha, so edges get no tinted fringe. Its colour counts up to COVER / (1 - a) times white; light
  // above that lies on something see-through (a highlight on glass) and is mapped apart, or the small alpha would swallow it.
  vec3 toneOver(vec3 c, float a) {
    if (a >= 1.0) return neutral(c);
    vec3 s = a > 0.0 ? c / a : vec3(0.0);
    float clear = 1.0 - a;
    s *= min(1.0, ${COVER} / max(clear * max(s.r, max(s.g, s.b)), 1e-6));
    return neutral(s) * a + neutral(max(c - s * a, 0.0) / clear) * clear;
  }
  void main() {
    vec4 s = ${SLOTS.map((i) => `term(uT${i}, ${i})`).join(' + ')};
    fragColor = uTone ? vec4(toneOver(max(s.rgb, 0.0), s.a), s.a) : s;
  }`;

/**
 * Frames added up in linear light into one premultiplied half-float picture: two neighbours by time (blend), a shot's
 * light groups; optionally tone-mapped and with mipmaps. The same terms again give the same picture without a pass.
 */
class FrameSum {
  private pass: FSPass | null = null;
  private rt: THREE.WebGLRenderTarget | null = null;
  private tmp: THREE.WebGLRenderTarget[] = [];
  private key = '';
  constructor(private o: { mipmaps?: boolean; tone?: PlateTone }) {}

  get texture(): THREE.Texture | null { return this.rt?.texture ?? null; }

  run(r: THREE.WebGLRenderer, terms: Term[], w: number, h: number): THREE.Texture {
    const key = `${w}x${h}|` + terms.map((t) => `${t.tex.uuid},${t.rgb},${t.a}`).join('|');
    if (this.rt && key === this.key) return this.rt.texture;
    const prev = r.getRenderTarget();
    // more pictures than one pass holds: the first ones into a scratch picture, which then stands for them
    for (let k = 0; terms.length > MAX_TERMS; k ^= 1) {
      const t = (this.tmp[k] = this.target(this.tmp[k], w, h, false));
      this.add(r, t, terms.slice(0, MAX_TERMS), false);
      terms = [{ tex: t.texture, rgb: [1, 1, 1], a: 1, straight: false }, ...terms.slice(MAX_TERMS)];
    }
    this.rt = this.target(this.rt, w, h, !!this.o.mipmaps);
    if (this.o.mipmaps) this.rt.texture.anisotropy = Math.min(8, r.capabilities.getMaxAnisotropy());
    this.add(r, this.rt, terms, this.o.tone === 'khronos');
    r.setRenderTarget(prev);
    this.key = key;
    return this.rt.texture;
  }

  private target(old: THREE.WebGLRenderTarget | null | undefined, w: number, h: number, mips: boolean) {
    if (old && old.width === w && old.height === h) return old;
    old?.dispose();
    // (three makes a target's mipmaps by itself at the end of each render into it)
    return new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: mips, minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
  }

  private add(r: THREE.WebGLRenderer, out: THREE.WebGLRenderTarget, terms: Term[], tone: boolean) {
    const p = (this.pass ??= new FSPass(SUM_FRAG, {
      ...Object.fromEntries(SLOTS.map((i) => [`uT${i}`, { value: null }])), uK: { value: SLOTS.map(() => new THREE.Vector4()) }, uStraight: { value: SLOTS.map(() => false) }, uN: { value: 0 }, uTone: { value: false },
    }));
    SLOTS.forEach((i) => {
      const t = terms[i];
      p.u[`uT${i}`]!.value = t?.tex ?? null;
      if (!t) return;
      (p.u.uK!.value as THREE.Vector4[])[i]!.set(...t.rgb, t.a);
      (p.u.uStraight!.value as boolean[])[i] = t.straight;
    });
    p.u.uN!.value = terms.length;
    p.u.uTone!.value = tone;
    p.render(r, out);
  }

  dispose() {
    for (const t of [this.rt, ...this.tmp]) t?.dispose();
    this.pass?.mat.dispose();
    this.rt = null; this.tmp = []; this.pass = null; this.key = '';
  }
}

/** Draw a picture of this aspect over `out`, fitted to the frame. */
function drawFitted(r: THREE.WebGLRenderer, comp: Compositor, out: THREE.WebGLRenderTarget, tex: THREE.Texture, premultiplied: boolean, aspect: number,
  o: { opacity?: number; mode?: BlendMode; fit?: PlateFit }) {
  const [sx, sy] = fitScale(aspect, W / H, o.fit);
  comp.draw(r, tex, out, { mode: o.mode ?? 'normal', opacity: o.opacity ?? 1, scale: [1 / sx, 1 / sy], premult: !premultiplied });
}

// ------------------------------------------------------------------ the plate

interface Slot {
  n: number;
  tex: THREE.Texture | null;
  /** Settled (loaded or failed). */
  done: boolean;
  failed: boolean;
  promise: Promise<void>;
}

/** Release a frame: the GPU texture and its decoded bitmap. */
function free(tex: THREE.Texture | null) {
  if (!tex) return;
  tex.dispose();
  (tex.userData.bitmap as ImageBitmap | undefined)?.close();
}

let exrLoader: Promise<{ parse(b: ArrayBuffer): { data?: ArrayBufferView; width?: number; height?: number; format?: THREE.PixelFormat; type?: THREE.TextureDataType } }> | null = null;

/**
 * An image sequence as textures by song time. Call prepare() before rendering a frame (Scene.prepare, which the engine
 * awaits on export), then draw() or texture() in render(); camera() / applyCamera() give the per-frame camera.
 */
export class Plate implements Footage {
  readonly o: PlateOptions & { first: number; at: number; fit: PlateFit };
  /** Frame size (px) once one has loaded (0 before). */
  width = 0;
  height = 0;
  /** Frames that failed to load (missing files, bad data), for a scene to report. */
  failed = new Set<number>();
  private cache = new Map<number, Slot>();
  private cams: Map<number, PlateCam> | null = null;
  /** The last frame drawn: the preview's stand-in while the next one loads (never evicted). */
  private shown: Slot | null = null;
  private lastI = NaN;
  private dir = 1;
  private warned = false;
  private disposed = false;
  private sum: FrameSum | null = null;

  constructor(private renderer: THREE.WebGLRenderer, opts: PlateOptions) {
    this.o = { ...opts, first: opts.first ?? 1, at: opts.at ?? 0, fit: opts.fit ?? 'cover' };
    frameUrl(this.o.src, this.o.first); // fail early on a template without a frame number
  }

  get shutter() { return this.o.shutter ?? 0; }

  /** Loads the camera JSON, if any. */
  async init() {
    if (this.o.camera) this.cams = parseCameras(await fetchJson(this.o.camera, 'the per-frame camera'), this.o.first);
  }

  /** The frame number shown at song time t (inside a render, through the plate's shutter). */
  frameAt(t: number): number | null {
    return plateFrame(shutterT(t, this.o.shutter ?? 0), this.o);
  }

  /**
   * Load the frames for an export frame at t whose sub-frames span t0..t1 (Scene.prepare's arguments; the preview passes
   * t0 = t1 = t), plus a few ahead. Resolves when the needed ones are there; nothing to wait for → undefined.
   */
  prepare(t: number, t0 = t, t1 = t): Promise<void> | undefined {
    if (this.disposed) return;
    const a = this.o.shutter ?? 0;
    // (the sub-frame times as the plate sees them: shutterT with the frame at t)
    const i0 = plateIndex(t + (t0 - t) * a, this.o), i1 = plateIndex(t + (t1 - t) * a, this.o);
    if (i0 > this.lastI) this.dir = 1;
    else if (i0 < this.lastI) this.dir = -1;
    this.lastI = i0;
    const need = new Set<number>(), end = this.o.blend ? i1 + 1 : i1;
    for (let i = i0; i <= end; i++) { const n = plateNumber(i, this.o); if (n !== null) need.add(n); }
    // read ahead first, so the frames needed now are the most recently used
    const ahead = this.o.ahead ?? 2;
    for (let k = 1; k <= ahead; k++) {
      const n = plateNumber(this.dir > 0 ? end + k : i0 - k, this.o);
      if (n !== null && !need.has(n)) this.slot(n);
    }
    const wait = [...need].map((n) => this.slot(n)).filter((s) => !s.done).map((s) => s.promise);
    this.evict(need);
    return wait.length ? Promise.all(wait).then(() => {}) : undefined;
  }

  /** Frame n's texture; still loading (the preview does not wait): the last one drawn. Null: none, failed, nothing loaded yet. */
  private frame(n: number | null): THREE.Texture | null {
    if (n === null) return null;
    let s = this.cache.get(n);
    if (!s) { s = this.slot(n); this.evict(new Set([n])); } // (nobody called prepare: still bounded)
    if (s.done) {
      this.touch(s);
      if (s.failed) return null;
      this.shown = s;
      return s.tex;
    }
    if (!Number.isNaN(SUBFRAME.frame) && !this.warned) {
      this.warned = true;
      console.warn(`plate: frame ${n} was not loaded before the render (forward Scene.prepare to Plate.prepare)`);
    }
    return this.shown?.tex ?? null;
  }

  /** The frames that make the picture at t, with their weights: one, or with `blend` the two around t. [] = nothing to show. */
  frames(t: number): { tex: THREE.Texture; w: number }[] {
    const x = shutterT(t, this.o.shutter ?? 0);
    const { a, b, w } = this.o.blend ? platePair(x, this.o) : { a: plateFrame(x, this.o), b: null, w: 0 };
    const A = this.frame(a), B = w > 0 ? this.frame(b) : null;
    if (!A || !B || A === B) return A || B ? [{ tex: (A ?? B)!, w: 1 }] : [];
    return [{ tex: A, w: 1 - w }, { tex: B, w }];
  }

  /**
   * The texture shown at t, or null (outside with 'none', a frame that failed, nothing loaded yet): the frame itself, or
   * a picture made from it with `blend`, `mipmaps` or `tone` (drawn over by the next call: use it right away).
   */
  texture(t: number): THREE.Texture | null {
    const fs = this.frames(t);
    if (!fs.length) return null;
    if (fs.length === 1 && !this.o.mipmaps && !this.o.tone) return fs[0]!.tex;
    this.sum ??= new FrameSum(this.o);
    return this.sum.run(this.renderer, fs.map(({ tex, w }) => ({ tex, rgb: [w, w, w], a: w, straight: !this.premultiplied(tex) })), this.width, this.height);
  }

  premultiplied(tex: THREE.Texture): boolean {
    return tex === this.sum?.texture || (this.o.premultiplied ?? (tex as THREE.DataTexture).isDataTexture === true);
  }

  /** Draw the frame for t over `out` ('normal' blend: the plate's alpha shows what is under it). False: nothing drawn. */
  draw(comp: Compositor, out: THREE.WebGLRenderTarget, t: number, o: { opacity?: number; mode?: BlendMode; fit?: PlateFit } = {}) {
    const tex = this.texture(t);
    if (!tex) return false;
    drawFitted(this.renderer, comp, out, tex, this.premultiplied(tex), this.aspect, { ...o, fit: o.fit ?? this.o.fit });
    return true;
  }

  /** The camera record of the frame shown at t, between the two with `blend` (null: no camera JSON, or no record for that frame). */
  camera(t: number): PlateCam | null {
    const { a, b, w } = platePair(shutterT(t, this.o.shutter ?? 0), this.o);
    const A = a === null ? undefined : this.cams?.get(a), B = this.o.blend && w > 0 ? this.cams?.get(b!) : undefined;
    return A && B ? mixCam(A, B, w) : A ?? null;
  }

  /**
   * Put a three.js camera where the plate's camera was for the frame shown at t, with the fov and aspect that match how
   * draw() fits the plate (cropped by 'cover', letterboxed by 'contain'). False: no record for that frame.
   */
  applyCamera(cam: THREE.PerspectiveCamera, t: number, fit: PlateFit = this.o.fit): boolean {
    const c = this.camera(t);
    if (!c) return false;
    cam.position.set(...c.p);
    if (c.q) cam.quaternion.set(...c.q);
    else if (c.at) { cam.up.set(...(c.up ?? [0, 1, 0])); cam.lookAt(...c.at); }
    // (no fov in the JSON: the camera's own, as it was before the first fit)
    const fov = c.fov ?? (cam.userData.plateFov ??= cam.fov);
    const v = fitCamera(fov, this.aspect, fitScale(this.aspect, W / H, fit));
    cam.fov = v.fov;
    cam.aspect = v.aspect;
    if (c.near) cam.near = c.near;
    if (c.far) cam.far = c.far;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    return true;
  }

  /** The plate's aspect (width / height): the frames', or the frame's until one has loaded. */
  get aspect() { return this.width > 0 ? this.width / this.height : W / H; }

  dispose() {
    this.disposed = true;
    for (const s of this.cache.values()) free(s.tex);
    this.cache.clear();
    this.shown = null;
    this.sum?.dispose();
  }

  private touch(s: Slot) { this.cache.delete(s.n); this.cache.set(s.n, s); }

  /** The cache slot for frame n, starting its load if it has none. */
  private slot(n: number): Slot {
    const old = this.cache.get(n);
    if (old) { this.touch(old); return old; }
    const s: Slot = { n, tex: null, done: false, failed: false, promise: Promise.resolve() };
    const url = frameUrl(this.o.src, n);
    s.promise = this.decode(url).then(
      (tex) => {
        if (this.disposed) { free(tex); return; }
        s.tex = tex;
        if (!this.width) { this.width = (tex.image as { width: number }).width; this.height = (tex.image as { height: number }).height; }
      },
      (err) => { s.failed = true; this.failed.add(n); console.error(`plate: frame ${n} (${url}): ${err}`); },
    ).finally(() => { s.done = true; });
    this.cache.set(n, s);
    return s;
  }

  /** Drop the least recently used settled frames beyond the cache size, never one needed now or the one on screen. */
  private evict(keep: Set<number>) {
    const cap = Math.max(this.o.cache ?? 8, keep.size + 2 * (this.o.ahead ?? 2) + 2);
    for (const s of this.cache.values()) {
      if (this.cache.size <= cap) break;
      if (!s.done || keep.has(s.n) || s === this.shown) continue;
      this.cache.delete(s.n);
      free(s.tex);
    }
  }

  /** Fetch, decode and upload one frame (the upload happens here, not in the middle of a render). */
  private async decode(url: string): Promise<THREE.Texture> {
    const res = await fetch(url);
    // (a dev server may answer a missing file with its index page)
    if (!res.ok || /text\/html/.test(res.headers.get('content-type') ?? '')) throw new Error(`not found (HTTP ${res.status})`);
    let tex: THREE.Texture;
    if (/\.exr(\?|$)/i.test(url)) {
      exrLoader ??= import('three/examples/jsm/loaders/EXRLoader.js').then((m) => new m.EXRLoader().setDataType(THREE.HalfFloatType));
      const d = (await exrLoader).parse(await res.arrayBuffer());
      // (EXRLoader writes rows bottom-up: no flip needed)
      tex = new THREE.DataTexture(d.data as Uint16Array, d.width!, d.height!, d.format ?? THREE.RGBAFormat, d.type ?? THREE.HalfFloatType);
      tex.colorSpace = THREE.LinearSRGBColorSpace;
      // free the CPU copy once it is on the GPU
      tex.onUpdate = () => { (tex.image as { data: unknown }).data = null; };
    } else {
      // flipped while decoding (WebGL's flipY does not apply to ImageBitmaps); raw values, no colour management
      const bmp = await createImageBitmap(await res.blob(), { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      tex = new THREE.Texture(bmp);
      tex.colorSpace = this.o.linear ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
      tex.premultiplyAlpha = false;
      tex.userData.bitmap = bmp; // (closed when the frame leaves the cache)
    }
    tex.flipY = false;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    if (!this.disposed) this.renderer.initTexture(tex);
    return tex;
  }
}

// ------------------------------------------------------------------ a shot in light groups (tools/blender/render.py)

interface FrameRange { first: number; last: number; count: number; missing: number[] }

/** frames.json that tools/blender/render.py writes next to a shot's frames: what is on disk and how it was rendered. */
export interface ShotManifest {
  shot: string;
  fps: number;
  t0: number;
  t1: number;
  res: [number, number];
  /** Scene-linear, no tone mapping (the groups always are); `view`: the tone mapping the shot asked for. */
  linear?: boolean;
  view?: string;
  /** Whole pictures, by format. */
  formats: Record<string, FrameRange>;
  /** Light groups: one folder per name, the frames all of them have. */
  groups?: { names: string[]; formats: Record<string, FrameRange> };
}

export interface PlateSetOptions extends Partial<Omit<PlateOptions, 'src' | 'first' | 'last' | 'fps' | 'linear' | 'premultiplied' | 'tone'>> {
  /** Only these groups (default: all). */
  groups?: readonly string[];
  /** 'exr' (default when there) or 'png' (8 bits, clipped at white: faster to decode, for a look). */
  format?: 'exr' | 'png';
  /** Tone mapping after the lights are added; default: 'khronos' unless the shot was rendered `linear`. */
  tone?: PlateTone | 'none';
}

const NEUTRAL = 'Khronos PBR Neutral';

/** The plate options of a shot's groups from its frames.json: name → options (a shot without groups: its whole pictures as 'whole'). */
export function shotPlates(base: string, m: ShotManifest, o: PlateSetOptions = {}): Record<string, PlateOptions> {
  const { groups, format, tone, camera, ...rest } = o;
  const all = m.groups?.names ?? ['whole'], formats = m.groups?.formats ?? m.formats;
  const ext = format ?? (formats.exr ? 'exr' : 'png'), range = formats[ext];
  if (!range) throw new Error(`${base}/frames.json lists no ${ext} frames (render the shot first: tools/blender/render.py)`);
  const odd = groups?.filter((g) => !all.includes(g)) ?? [];
  if (odd.length) throw new Error(`${base} has no light group ${odd.join(', ')} (it has ${all.join(', ')})`);
  return Object.fromEntries((groups ?? all).map((g, i) => [g, {
    cache: 4, ahead: 1, at: range.first / m.fps, ...rest, fps: m.fps, first: range.first, last: range.last,
    src: `${base}/${m.groups ? `${g}/` : ''}####.${ext}`,
    camera: i === 0 ? camera ?? `${base}/cam.json` : undefined, // (one camera for all)
  }]));
}

/**
 * All light groups of a shot, added up with a brightness and colour per group that can change over time: draw() in a
 * scene, lit() as a Comp layer's footage. `plates` are the groups by themselves (one group blurred for its glow, …).
 */
export class PlateSet {
  readonly plates: Record<string, Plate>;
  readonly names: string[];
  private sum: FrameSum;
  private warned = new Set<string>();

  constructor(private renderer: THREE.WebGLRenderer, base: string, readonly manifest: ShotManifest, private o: PlateSetOptions = {}) {
    // (mipmaps and tone mapping belong to the sum, not to each group)
    this.plates = Object.fromEntries(Object.entries(shotPlates(base, manifest, o)).map(([g, p]) => [g, new Plate(renderer, { ...p, mipmaps: false })]));
    this.names = Object.keys(this.plates);
    const mapped = !!manifest.groups && !manifest.linear, view = manifest.view ?? NEUTRAL;
    if (mapped && !o.tone && view !== NEUTRAL && view !== 'Standard') this.warn(`${base} was rendered for '${view}', which has no version here: shown without tone mapping`);
    this.sum = new FrameSum({ mipmaps: o.mipmaps, tone: o.tone === 'khronos' || (!o.tone && mapped && view === NEUTRAL) ? 'khronos' : undefined });
  }

  private get main() { return this.plates[this.names[0]!]!; }
  get width() { return this.main.width; }
  get height() { return this.main.height; }
  get aspect() { return this.main.aspect; }
  /** Frames some group failed to load. */
  get failed() { return new Set(this.names.flatMap((g) => [...this.plates[g]!.failed])); }

  /** Loads the camera JSON. */
  async init() { await this.main.init(); }

  /** As Plate.prepare, for every group. */
  prepare(t: number, t0 = t, t1 = t): Promise<void> | undefined {
    const waits = this.names.map((g) => this.plates[g]!.prepare(t, t0, t1)).filter((p) => p !== undefined);
    return waits.length ? Promise.all(waits).then(() => {}) : undefined;
  }

  /** The groups at t added up with these gains (premultiplied; drawn over by the next call), or null when nothing is loaded. */
  texture(t: number, gains: Gains = {}): THREE.Texture | null {
    for (const g of Object.keys(gains)) if (!this.plates[g]) this.warn(`no light group '${g}' (there are ${this.names.join(', ')})`);
    const terms: Term[] = [];
    this.names.forEach((g, i) => {
      const k = gainRGB(gains[g]), p = this.plates[g]!;
      if (i > 0 && !k.some(Boolean)) return; // (off; the first one also brings the alpha, which all groups share)
      for (const { tex, w } of p.frames(t)) terms.push({ tex, rgb: [k[0] * w, k[1] * w, k[2] * w], a: i === 0 ? w : 0, straight: !p.premultiplied(tex) });
    });
    return terms.length && this.width ? this.sum.run(this.renderer, terms, this.width, this.height) : null;
  }

  /** Draw the shot at t over `out`, its lights at these gains. False: nothing drawn. */
  draw(comp: Compositor, out: THREE.WebGLRenderTarget, t: number, gains: Gains = {}, o: { opacity?: number; mode?: BlendMode; fit?: PlateFit } = {}) {
    const tex = this.texture(t, gains);
    if (!tex) return false;
    drawFitted(this.renderer, comp, out, tex, true, this.aspect, { ...o, fit: o.fit ?? this.o.fit });
    return true;
  }

  /** The shot as a Comp layer's footage; `gains` gets the layer's comp time. */
  lit(gains: (t: number) => Gains): Footage {
    const set = this;
    return {
      get width() { return set.width; },
      get height() { return set.height; },
      get shutter() { return set.main.shutter; },
      prepare: (t, t0, t1) => set.prepare(t, t0, t1),
      texture: (t, clock = t) => set.texture(t, gains(clock)),
      premultiplied: () => true,
    };
  }

  /** The frame number, camera record and three.js camera of the shot at t: as on Plate. */
  frameAt(t: number) { return this.main.frameAt(t); }
  camera(t: number) { return this.main.camera(t); }
  applyCamera(cam: THREE.PerspectiveCamera, t: number, fit?: PlateFit) { return this.main.applyCamera(cam, t, fit); }

  dispose() {
    for (const g of this.names) this.plates[g]!.dispose();
    this.sum.dispose();
  }

  private warn(msg: string) {
    if (this.warned.has(msg)) return;
    this.warned.add(msg);
    console.warn(`PlateSet: ${msg}`);
  }
}

/** A shot rendered by tools/blender/render.py: `dir` is its folder (/assets/blender/<shot>), frames.json says the rest. */
export async function loadPlateSet(renderer: THREE.WebGLRenderer, dir: string, opts: PlateSetOptions = {}): Promise<PlateSet> {
  const base = dir.replace(/\/+$/, '');
  const set = new PlateSet(renderer, base, await fetchJson<ShotManifest>(`${base}/frames.json`, 'render the shot first: tools/blender/render.py'), opts);
  await set.init();
  return set;
}

// ------------------------------------------------------------------ video footage (tools/footage.py)

/** meta.json that tools/footage.py writes next to the frames. */
export interface FootageMeta { fps: number; first: number; last: number; width: number; height: number; pattern: string; duration?: number; source?: string }

/**
 * A video as footage: the frames tools/footage.py extracted into `dir` (its meta.json gives the pattern, fps, frame
 * range and size). The clip's 0 s is time 0 of whoever asks (a Comp layer: its source time, so `start` / `time` place
 * and remap it; a scene drawing it itself: pass `at`). `opts` override the meta (speed, outside 'loop', shutter …).
 */
export async function loadFootage(renderer: THREE.WebGLRenderer, dir: string, opts: Partial<PlateOptions> = {}): Promise<Plate> {
  const base = dir.replace(/\/+$/, '');
  const m = await fetchJson<FootageMeta>(`${base}/meta.json`, 'python tools/footage.py <video> --name …');
  const p = new Plate(renderer, { src: `${base}/${m.pattern}`, fps: m.fps, first: m.first, last: m.last, at: 0, ...opts });
  p.width = m.width; p.height = m.height;
  await p.init();
  return p;
}
