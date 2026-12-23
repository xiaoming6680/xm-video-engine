// 主体融进场景的光：一张抠好的立绘（或任何透明底的图）放进画面，不再像贴上去的剪纸。
//
// 立绘的光是画死的，场景的光在别处，所以看着假。这里按场景的灯重新打一遍：
//   轮廓光    按灯的方向和形体的厚薄算：朝着灯的那一侧才亮，头发一缕缕地亮，胳膊细的地方亮边窄（不是一圈均匀的描边）
//   环境光    整体压到场景的亮度和颜色；back 是从后景自动取色，后面是红房间人就偏红
//   漫光包边  后景的亮光漫过人物边缘，站在窗前、灯前的感觉主要靠它
//   脚下      接触阴影（鞋底贴地那一圈暗）和倒影（湿地面），脚的位置自动从图里找
//   会动      呼吸；头发梢、衣摆这类细的地方随风摆，身体和脸不动。不用标骨线；要控制某一缕怎么摆时再给 strands
//   眼睛      给了瞳孔位置就能自己发亮、眨眼（眨眼要一张闭眼的图）
//
// 用在镜头表里写 subject: { art: '/assets/cut/hero.png', height: 900, at: [960, 1040] } 就行（shot.ts）。自己搭图层时：
//   hero = await Actor.load(this.ctx.renderer, { art: '/assets/cut/hero.png' });                      // init 里
//   comp.layers = [ …后景, ...hero.layers({ height: 900, at: [960, 1040], light: MOODS.night.light }), …前景 ];
//   hero.env = { near: pyr.levels[3].texture, wide: pyr.levels[6].texture };                            // 每帧渲之前，pyr 是后景的 Pyramid(7)；没有就不取环境色
//
// 立绘怎么画才好打光：平光、中性、没有轮廓光和投影，明暗跨度要够（深的地方真的深），画在一块纯绿底上，用 tools/assets/key.py 抠。
// 坐标：at 是锚点在画面上的位置（合成像素），锚点默认在脚底中间（图的下边贴着人时是图的下边中点）；灯的方向是「从哪来」，y 向下。
import * as THREE from 'three';
import { linear } from './color';
import { FSPass, H as CH, W as CW, makeRT } from './gl';
import type { Layer, Prop } from './layers';
import { defaultZoom, projectComp, type Camera } from './space';
import { fbm1 } from './util';

type V2 = readonly [number, number];

/** 一盏灯：from 从哪来（[-1, -1] 左上，[0, -1] 正上，[1, 0.3] 右边略低）、颜色、强度。width 只对轮廓光：亮边多宽（1 = 标准）。 */
export interface ActorLamp { from: V2; color?: string; power?: number; width?: number }
export interface ActorLight {
  /** 环境光：整体乘多亮、什么颜色。 */
  ambient?: { color?: string; power?: number };
  /** 环境光里有几成颜色取自后景（0–1，默认 0.5）。 */
  back?: number;
  /** 主光：从一侧照过来的大面积的光，按形体的起伏分明暗。 */
  key?: ActorLamp | null;
  /** 轮廓光，最多 3 盏。 */
  rims?: readonly ActorLamp[];
  /** 后景的光漫过边缘多少（默认 1）。 */
  wrap?: number;
  /** 往下暗下去：到脚底还剩几成（1 = 不暗）。 */
  floor?: number;
  /** 眼睛自己发多亮（要给 eyes）、什么颜色。 */
  eyes?: { color?: string; power?: number };
  /** 图的饱和度、反差（1 = 原样）。 */
  saturation?: number;
  contrast?: number;
}

/** 一缕怎么摆：从根到梢的几个点（图的像素）、影响多宽、梢部摆多少（px）、相位。 */
export interface Strand { points: readonly V2[]; radius: number; amp: number; phase?: number }

export interface ActorOptions {
  /** 透明底的图。 */
  art: string;
  /** 闭眼的同一张图（给了才会眨眼）。 */
  shut?: string;
  /** 两只瞳孔的位置（图的像素，左眼在前）。 */
  eyes?: readonly [V2, V2];
  /** 某几缕的摆法；不写就自动（细的地方随风摆）。 */
  strands?: readonly Strand[];
}

export interface ActorPlace {
  name?: string;
  /** 整张图在画面上多高（px）。 */
  height: Prop<number>;
  at: Prop<readonly number[]>;
  /** 图上的哪一点落在 at：图宽、图高的比例；'eyes' = 两眼中间。默认脚底中间。 */
  anchor?: V2 | 'eyes';
  rotation?: Prop<number>;
  opacity?: Prop<number>;
  /** 左右翻。 */
  flip?: boolean;
  light?: Prop<ActorLight>;
  /** 风多大（0 = 不动，1 = 微风，3 = 大风）；breath 呼吸多深。 */
  wind?: Prop<number>;
  breath?: number;
  /** 眼睛闭上多少 0–1；不写就隔几秒自己眨一下，false = 不眨。 */
  blink?: Prop<number> | false;
  /** 脚下：shadow 接触阴影 0–1（默认 0.8，半身图没有）；reflect 倒影 0–1（默认 0）。 */
  ground?: { shadow?: number; reflect?: number } | false;
  /** 虚焦（px）。 */
  blur?: Prop<number>;
  /** 其余图层属性（effects、smear、threeD、motionBlur……）原样交给身体那一层。 */
  layer?: Partial<Layer>;
}

const BLUR = /* glsl */ `uniform sampler2D src; uniform vec2 step_; uniform bool first; uniform vec3 sig;
  // 三种宽度一次糊完：R 窄 G 中 B 宽，存的是「糊开的透明度」；A 是糊过的亮度（找头发丝、衣褶用）
  void main() { vec3 a = vec3(0.0), w = vec3(0.0); float l = 0.0, lw = 0.0;
    for (int i = -20; i <= 20; i++) { float x = float(i) / 20.0 * 2.6;
      for (int k = 0; k < 3; k++) { vec4 c = texture(src, vUv + step_ * x * sig[k]); float g = exp(-0.5 * x * x); a[k] += g * (first ? c.a : c[k]); w[k] += g;
        if (k == 0) { float v = first ? luma(c.rgb) : c.a; l += g * v; lw += g; } } }
    fragColor = vec4(a / w, l / lw); }`;

const BODY = /* glsl */ `
  uniform sampler2D art, shut, form, sway, near_, wide; uniform bool hasShut, hasSway, hasBack, hasEyes, flip; uniform vec2 size; uniform mat3 toScreen; uniform vec2 frame;
  uniform float t, wind, breath, blink, wrap, floorTo, floorAt, sat_, con, eyeGain, backMix, artLod;
  uniform vec3 ambient, keyCol, eyeCol; uniform vec2 keyFrom; uniform vec4 eyes; uniform vec2 rimFrom[3]; uniform vec3 rimCol[3]; uniform float rimWide[3]; uniform int rims;
  float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y); }
  vec4 F(vec2 q) { return texture(form, vec2(q.x, 1.0 - q.y)); }
  vec4 A(sampler2D s, vec2 q) { vec2 e = min(q, 1.0 - q); return textureLod(s, vec2(q.x, 1.0 - q.y), artLod) * step(0.0, min(e.x, e.y)); }
  vec2 moved(vec2 q) {                                                     // 这一点此刻取图上的哪里（图的比例坐标）
    vec2 asp = vec2(size.x / size.y, 1.0), d = vec2(0.0);
    if (hasSway) { vec4 m = texture(sway, vec2(q.x, 1.0 - q.y)); float w = t * 1.75, v = t * 3.1 + 1.3; d = (m.xy * cos(w) + m.zw * sin(w) + 0.38 * (m.xy * sin(v) - m.zw * cos(v))) / size.y; }
    else { float thin = 1.0 - smoothstep(0.35, 0.97, F(q).b); vec2 p = q * asp; float ph = n2(p * 5.0) * 5.0 + p.x * 7.0 + p.y * 2.0;
      d = vec2(sin(t * 1.9 - ph) + 0.4 * sin(t * 3.3 - ph * 1.7), 0.45 * cos(t * 1.6 - ph * 1.2)) * thin * thin * 0.0105; }
    d *= wind; d.y -= 0.0016 * breath * sin(t * 1.9) * smoothstep(1.0, 0.15, q.y);
    return q - d / asp;
  }
  void main() {
    vec2 q = vec2(vUv.x, 1.0 - vUv.y); if (flip) q.x = 1.0 - q.x; vec2 u = moved(q); vec4 s = A(art, u);
    vec2 px = u * size, ea = eyes.xy, eb = eyes.zw, e = vec2(9.0); float unit = max(length(eb - ea), 1.0);
    if (hasEyes) { vec2 ax = (eb - ea) / unit, ay = vec2(-ax.y, ax.x), a = px - ea, b = px - eb; a = vec2(dot(a, ax), dot(a, ay)) / unit; b = vec2(dot(b, ax), dot(b, ay)) / unit; e = length(a) < length(b) ? a : b; }
    if (hasShut && hasEyes && blink > 0.01) { float socket = 1.0 - smoothstep(0.8, 1.12, length(e / vec2(0.46, 0.36))), lid = 1.0 - smoothstep(-0.03, 0.03, e.y - (-0.24 + 0.5 * blink - 0.35 * e.x * e.x)); s = mix(s, A(shut, u), socket * sat(lid + smoothstep(0.72, 0.95, blink))); }
    if (s.a < 0.003) { fragColor = vec4(0.0); return; }
    vec3 d = s.rgb / s.a; float y0 = luma(d); vec3 k = toLinear(clamp(mix(vec3(y0), d, sat_), 0.0, 1.0)); k = pow(k, vec3(con));
    // 形体：糊开的透明度当高度，边上往下坡，坡朝哪边那边就是朝外；中间是平的，面向镜头
    vec4 f = F(u); vec2 h = 1.0 / vec2(textureSize(form, 0)); vec4 gx = F(u + vec2(h.x * 1.5, 0.0)) - F(u - vec2(h.x * 1.5, 0.0)), gy = F(u + vec2(0.0, h.y * 1.5)) - F(u - vec2(0.0, h.y * 1.5));
    vec2 flipX = vec2(flip ? -1.0 : 1.0, 1.0), n0 = -vec2(gx.r, gy.r) * flipX, n1 = -vec2(gx.g, gy.g) * flipX, n2_ = -vec2(gx.b, gy.b) * flipX, fold = -vec2(gx.a, gy.a) * flipX;
    float fine = clamp(1.0 + (y0 - f.a) * 5.0, 0.35, 2.4);                  // 比周围亮的一缕：轮廓光在它上面更亮
    vec3 sc = toScreen * vec3((flip ? vec2(size.x - px.x, px.y) : px), 1.0); vec2 suv = sc.xy / sc.z / frame; suv.y = 1.0 - suv.y;
    vec3 env = hasBack ? texture(wide, clamp(suv, 0.0, 1.0)).rgb : vec3(0.0), amb = ambient;   // 环境色取很宽的平均：正后方的一盏灯不会在脸上印出一块颜色
    if (hasBack) amb *= mix(vec3(1.0), (env + 0.02) / (max(luma(env), 0.0) + 0.02), backMix);
    vec3 o = k * amb;
    if (keyCol.r + keyCol.g + keyCol.b > 0.0) { vec3 n = normalize(vec3(n2_ * 9.0 + n1 * 3.0 + fold * 7.0, 0.55)), l = normalize(vec3(keyFrom, 0.55)); o += k * keyCol * sat(dot(n, l) * 0.8 + 0.2); }
    o *= mix(1.0, floorTo, smoothstep(0.35, 1.0, u.y / floorAt));
    vec3 skinny = mix(k, vec3(luma(k)), 0.35) * 0.75 + 0.10;                 // 掠射的反光偏灯的颜色，黑衣服上也看得见
    for (int i = 0; i < 3; i++) { if (i >= rims) break; float w = rimWide[i];
      float tight = pow(sat(dot(normalize(n0 + 1e-5), rimFrom[i])), 1.4) * smoothstep(0.98, 0.62, f.r) * smoothstep(0.0, 0.02, length(n0));
      float broad = pow(sat(dot(normalize(n1 + 1e-5), rimFrom[i])), 1.8) * smoothstep(1.0, 0.55, f.g) * smoothstep(0.0, 0.012, length(n1));
      o += rimCol[i] * skinny * fine * (tight * 1.35 + broad * 0.85 * w); }
    if (hasBack) o += texture(near_, clamp(suv, 0.0, 1.0)).rgb * wrap * 0.5 * pow(1.0 - f.g, 1.5) * (0.4 + k);
    if (hasEyes && eyeGain > 0.0) { float r = length(e * vec2(1.0, 1.15)), hi = max(d.r, max(d.g, d.b)), c = (hi - min(d.r, min(d.g, d.b))) / max(hi, 0.05); o += (k + 0.02) * eyeCol * eyeGain * smoothstep(0.22, 0.12, r) * smoothstep(0.12, 0.4, c) * (1.0 - smoothstep(0.35, 0.9, blink)); }
    fragColor = vec4(max(o, 0.0) * s.a, s.a);
  }`;

const FLOOR = /* glsl */ `
  uniform vec4 feet[4]; uniform int count; uniform float amt; uniform vec2 size;
  void main() { vec2 p = vec2(vUv.x, 1.0 - vUv.y) * size; float keepLight = 1.0;
    for (int i = 0; i < 4; i++) { if (i >= count) break; vec4 f = feet[i]; vec2 d = (p - f.xy) / vec2(f.z, f.z * 0.2), e = (p - f.xy) / vec2(f.z * 2.6, f.z * 0.62);
      keepLight *= (1.0 - 0.85 * exp(-dot(d, d))) * (1.0 - 0.42 * exp(-dot(e, e))); }
    fragColor = vec4(0.0, 0.0, 0.0, (1.0 - keepLight) * amt); }`;

const load = async (url: string, linearData = false) => {
  const res = await fetch(url);
  if (!res.ok || /text\/html/.test(res.headers.get('content-type') ?? '')) throw new Error(`立绘读不到：${url}（路径从项目根目录算，放在 assets/ 下，写 /assets/…）`);
  const bmp = await createImageBitmap(await res.blob(), { imageOrientation: 'flipY', premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' });
  const tex = new THREE.Texture(bmp);
  tex.colorSpace = linearData ? THREE.LinearSRGBColorSpace : THREE.NoColorSpace;
  tex.flipY = false; tex.premultiplyAlpha = false; tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.anisotropy = 4;
  tex.needsUpdate = true;
  return { tex, w: bmp.width, h: bmp.height, bmp };
};

/** 图的左、右、上边有没有把人切断：切断的那条边露在画面里就是一道直边。 */
export function findCuts(alpha: Uint8ClampedArray | Uint8Array, w: number, h: number): { left: boolean; right: boolean; top: boolean } {
  const n = (f: (i: number) => number, len: number) => { let c = 0; for (let i = 0; i < len; i++) if (alpha[f(i) * 4 + 3]! > 128) c++; return c > len * 0.02; };
  return { left: n((y) => y * w, h), right: n((y) => y * w + w - 1, h), top: n((x) => x, w) };
}

/** 图的最下面几行里不透明的几段：脚在哪、多宽（图的像素）。图的下边贴着人（半身像）时没有脚。 */
export function findFeet(alpha: Uint8ClampedArray | Uint8Array, w: number, h: number): { y: number; feet: { x: number; y: number; r: number }[]; cut: boolean } {
  const on = (x: number, y: number) => alpha[(y * w + x) * 4 + 3]! > 128;
  let bottom = h - 1;
  while (bottom > 0) { let n = 0; for (let x = 0; x < w; x++) if (on(x, bottom)) n++; if (n > 2) break; bottom--; }
  let wide = 0;
  for (let x = 0; x < w; x++) if (on(x, h - 1)) wide++;
  if (wide > w * 0.12) return { y: h, feet: [], cut: true };
  const rows = Math.max(2, Math.round(h * 0.03)), hit = new Uint8Array(w), low = new Float32Array(w);
  for (let y = Math.max(0, bottom - rows); y <= bottom; y++) for (let x = 0; x < w; x++) if (on(x, y)) { hit[x] = 1; low[x] = y; }
  const feet: { x: number; y: number; r: number }[] = [], gap = Math.round(w * 0.015);
  for (let x = 0; x < w; x++) {
    if (!hit[x]) continue;
    let e = x, y = low[x]!, miss = 0, end = x;
    while (e < w && miss <= gap) { if (hit[e]) { end = e; miss = 0; y = Math.max(y, low[e]!); } else miss++; e++; }
    if (end - x > w * 0.01) feet.push({ x: (x + end) / 2, y, r: Math.max(4, (end - x) / 2) });
    x = e;
  }
  return { y: bottom + 1, feet: feet.sort((a, b) => b.r - a.r).slice(0, 4), cut: false };
}

/** 几缕骨线 → 位移场（每 4 px 一格，四个数：两个相位上的 x、y）。越靠梢摆得越大、相位越晚，波从根部传到梢部。 */
export function strandField(w: number, h: number, strands: readonly Strand[], cell = 4): { data: Float32Array; w: number; h: number } {
  const W = Math.ceil(w / cell), H = Math.ceil(h / cell), out = new Float32Array(W * H * 4), N = 40;
  const wsum = new Float32Array(W * H), su = new Float32Array(W * H), nx = new Float32Array(W * H), ny = new Float32Array(W * H), best = new Float32Array(W * H);
  for (const st of strands) {
    wsum.fill(1e-9); su.fill(0); nx.fill(0); ny.fill(0); best.fill(1e9);
    const P = st.points, seg = [0];
    for (let i = 1; i < P.length; i++) seg.push(seg[i - 1]! + Math.hypot(P[i]![0] - P[i - 1]![0], P[i]![1] - P[i - 1]![1]));
    const at = (u: number): [number, number] => { const s = u * seg[seg.length - 1]!; let i = 1; while (i < P.length - 1 && seg[i]! < s) i++; const k = (s - seg[i - 1]!) / Math.max(1e-6, seg[i]! - seg[i - 1]!); return [P[i - 1]![0] + (P[i]![0] - P[i - 1]![0]) * k, P[i - 1]![1] + (P[i]![1] - P[i - 1]![1]) * k]; };
    const smooth = (u: number): [number, number] => { let x = 0, y = 0; for (let k = -3; k <= 3; k++) { const p = at(Math.min(1, Math.max(0, u + k / 39))); x += p[0]; y += p[1]; } return [x / 7, y / 7]; };
    const sig2 = 2 * (st.radius * 0.42) ** 2, reach = Math.max(st.radius * 1.35, Math.sqrt(sig2 * 9));
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1), [x, y] = smooth(u), a = smooth(Math.max(0, u - 0.02)), b = smooth(Math.min(1, u + 0.02)), l = Math.hypot(b[0] - a[0], b[1] - a[1]) + 1e-6, tx = (b[0] - a[0]) / l, ty = (b[1] - a[1]) / l;
      for (let gy = Math.max(0, Math.floor((y - reach) / cell)); gy <= Math.min(H - 1, Math.ceil((y + reach) / cell)); gy++)
        for (let gx = Math.max(0, Math.floor((x - reach) / cell)); gx <= Math.min(W - 1, Math.ceil((x + reach) / cell)); gx++) {
          const d2 = (gx * cell + cell / 2 - x) ** 2 + (gy * cell + cell / 2 - y) ** 2, k = gy * W + gx, g = Math.exp(-d2 / sig2);
          best[k] = Math.min(best[k]!, d2); wsum[k]! += g; su[k]! += g * u; nx[k]! += g * -ty; ny[k]! += g * tx;
        }
    }
    for (let k = 0; k < W * H; k++) {
      let f = Math.min(1, Math.max(0, 1 - Math.sqrt(best[k]!) / (st.radius * 1.35)));
      if (f <= 0) continue;
      f = f * f * (3 - 2 * f);
      const u = su[k]! / wsum[k]!, g = f * Math.max(0, u) ** 1.35 * st.amp, a = 2.3 * u + (st.phase ?? 0), x = nx[k]! / wsum[k]!, y = ny[k]! / wsum[k]!;
      out[k * 4]! += g * x * Math.cos(a); out[k * 4 + 1]! += g * y * Math.cos(a); out[k * 4 + 2]! += g * x * Math.sin(a); out[k * 4 + 3]! += g * y * Math.sin(a);
    }
  }
  return { data: out, w: W, h: H };
}

const ev = <T>(p: Prop<T> | undefined, t: number, d: T): T => (p === undefined ? d : typeof p === 'function' ? (p as (t: number) => T)(t) : p);
/** 隔几秒眨一下：0.12 秒闭上再睁开。 */
const autoBlink = (t: number) => { const n = Math.floor(t / 3.7), at = n * 3.7 + 1.2 + 1.8 * fbm1(n * 7.3, 5), u = (t - at) / 0.16; return u > 0 && u < 1 ? Math.sin(Math.PI * u) ** 0.6 : 0; };

export class Actor {
  /** 每帧渲之前给后景缩小的两级（线性，Pyramid 的 levels）：near 约 1/16，光从边缘漫过来用；wide 约 1/128，环境色用。没有就不取。 */
  env: { near: THREE.Texture; wide: THREE.Texture } | null = null;
  /** 合成的摄像机（3D 摆放时算人在画面上的位置用）。 */
  camera: Camera | null = null;
  readonly foot: ReturnType<typeof findFeet>;
  readonly cuts: ReturnType<typeof findCuts>;
  private warned = false;
  private form: THREE.WebGLRenderTarget;
  private sway: THREE.DataTexture | null = null;
  private body: FSPass;
  private floor = new FSPass(FLOOR, { feet: { value: [0, 1, 2, 3].map(() => new THREE.Vector4()) }, count: { value: 0 }, amt: { value: 0 }, size: { value: new THREE.Vector2() } });

  private constructor(private r: THREE.WebGLRenderer, readonly o: ActorOptions, private tex: THREE.Texture, private shut: THREE.Texture | null, readonly w: number, readonly h: number, alpha: Uint8ClampedArray, aw: number, ah: number) {
    const f = findFeet(alpha, aw, ah), k = w / aw;
    this.cuts = findCuts(alpha, aw, ah);
    this.foot = { y: f.y * k, cut: f.cut, feet: f.feet.map((q) => ({ x: q.x * k, y: q.y * k, r: q.r * k })) };
    // 形体图：糊三种宽度的透明度，一次算好
    const fw = Math.max(8, Math.round((768 * w) / Math.max(w, h))), fh = Math.max(8, Math.round((768 * h) / Math.max(w, h)));
    const tmp = makeRT(fw, fh, { depthBuffer: false, pxScale: 1 });
    this.form = makeRT(fw, fh, { depthBuffer: false, pxScale: 1 });
    const blur = new FSPass(BLUR, { src: { value: tex }, step_: { value: new THREE.Vector2() }, first: { value: true }, sig: { value: new THREE.Vector3(0.0042, 0.018, 0.05) } });
    (blur.u.step_!.value as THREE.Vector2).set(h / w, 0); blur.render(r, tmp);
    blur.u.src!.value = tmp.texture; blur.u.first!.value = false; (blur.u.step_!.value as THREE.Vector2).set(0, 1); blur.render(r, this.form);
    tmp.dispose(); blur.mat.dispose();
    if (o.strands?.length) {
      const m = strandField(w, h, o.strands), flip = new Float32Array(m.data.length);
      for (let y = 0; y < m.h; y++) flip.set(m.data.subarray(y * m.w * 4, (y + 1) * m.w * 4), (m.h - 1 - y) * m.w * 4);
      this.sway = new THREE.DataTexture(flip, m.w, m.h, THREE.RGBAFormat, THREE.FloatType);
      this.sway.minFilter = this.sway.magFilter = THREE.LinearFilter; this.sway.needsUpdate = true;
    }
    const e = o.eyes, v3 = () => new THREE.Vector3();
    this.body = new FSPass(BODY, {
      art: { value: tex }, shut: { value: shut ?? tex }, form: { value: this.form.texture }, sway: { value: this.sway ?? this.form.texture }, near_: { value: tex }, wide: { value: tex },
      hasShut: { value: !!shut }, hasSway: { value: !!this.sway }, hasBack: { value: false }, hasEyes: { value: !!e }, flip: { value: false }, size: { value: new THREE.Vector2(w, h) }, frame: { value: new THREE.Vector2(CW, CH) },
      toScreen: { value: new THREE.Matrix3() }, eyes: { value: e ? new THREE.Vector4(e[0][0], e[0][1], e[1][0], e[1][1]) : new THREE.Vector4() },
      ambient: { value: v3() }, keyCol: { value: v3() }, eyeCol: { value: v3() }, keyFrom: { value: new THREE.Vector2() },
      rimFrom: { value: [0, 1, 2].map(() => new THREE.Vector2()) }, rimCol: { value: [0, 1, 2].map(v3) }, rimWide: { value: [1, 1, 1] }, rims: { value: 0 },
      ...Object.fromEntries(['t', 'wind', 'breath', 'blink', 'wrap', 'floorTo', 'floorAt', 'sat_', 'con', 'eyeGain', 'backMix', 'artLod'].map((n) => [n, { value: 0 }])),
    });
  }

  static async load(r: THREE.WebGLRenderer, o: ActorOptions): Promise<Actor> {
    const [a, b] = await Promise.all([load(o.art), o.shut ? load(o.shut) : null]);
    if (b && (b.w !== a.w || b.h !== a.h)) throw new Error(`闭眼的图 ${o.shut} 和 ${o.art} 要一样大（${b.w}×${b.h}，应为 ${a.w}×${a.h}）`);
    // 找脚用一份小图就够
    const k = Math.min(1, 512 / Math.max(a.w, a.h)), w = Math.max(1, Math.round(a.w * k)), h = Math.max(1, Math.round(a.h * k)), c = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
    c.translate(0, h); c.scale(1, -1); c.drawImage(a.bmp, 0, 0, w, h);
    return new Actor(r, o, a.tex, b?.tex ?? null, a.w, a.h, c.getImageData(0, 0, w, h).data, w, h);
  }

  /** 锚点在图上的位置（图的像素）。 */
  private anchorPx(a: ActorPlace['anchor']): [number, number] {
    if (a === 'eyes') { const e = this.o.eyes; if (!e) throw new Error(`${this.o.art}：anchor 写了 'eyes'，要先给 eyes（两只瞳孔的位置）`); return [(e[0][0] + e[1][0]) / 2, (e[0][1] + e[1][1]) / 2]; }
    if (a) return [a[0] * this.w, a[1] * this.h];
    const f = this.foot.feet;
    return [f.length ? f.reduce((s, q) => s + q.x * q.r, 0) / f.reduce((s, q) => s + q.r, 0) : this.w / 2, this.foot.y];
  }

  /** 这个人的几层：接触阴影、倒影、身体。放在后景和前景之间。 */
  layers(p: ActorPlace): Layer[] {
    const name = p.name ?? 'actor', [ax, ay] = this.anchorPx(p.anchor), full = !this.foot.cut, g: { shadow?: number; reflect?: number } = p.ground === false ? {} : { shadow: full ? 0.8 : 0, reflect: 0, ...p.ground };
    // 图层按「画面上多高」建，缩放只管变化的部分：立绘再大，图层也只有画面上那么多像素
    const base = Math.max(8, typeof p.height === 'number' ? p.height : Math.max(...[0, 0.5, 1, 2, 4, 8].map((t) => ev(p.height, t, 100)))), k = base / this.h, size: [number, number] = [Math.round(this.w * k), Math.round(base)];
    const ax_ = p.flip ? this.w - ax : ax, scale = (t: number) => ev(p.height, t, base) / base;
    // 内容一帧画一次，运动模糊的各个瞬间只重新摆位置：头发在一帧里动不了多少，省下的是八分之七
    const at = { cache: 'frame', position: p.at, anchor: [ax_ * k, ay * k], scale, rotation: p.rotation, ...(p.layer?.threeD ? { threeD: true } : {}) } satisfies Partial<Layer>;
    const out: Layer[] = [];
    if (g.shadow && full) {
      const pad = size[1] * 0.12, s: [number, number] = [size[0] + 2 * pad, pad * 2], y0 = this.foot.y * k - pad;
      out.push({
        name: `${name}-shadow`, ...at, size: s, anchor: [ax_ * k + pad, ay * k - y0], opacity: p.opacity, motionBlur: p.layer?.motionBlur,
        render: (r, rt) => {
          const u = this.floor.u, f = this.foot.feet;
          f.forEach((q, i) => (u.feet!.value as THREE.Vector4[])[i]!.set((p.flip ? this.w - q.x : q.x) * k + pad, q.y * k - y0, q.r * k * 1.15, 0));
          u.count!.value = f.length; u.amt!.value = g.shadow; (u.size!.value as THREE.Vector2).set(s[0], s[1]);
          this.floor.render(r, rt);
        },
      });
    }
    if (g.reflect && full) out.push({
      name: `${name}-reflect`, ...at, size, scale: (t) => [scale(t), -scale(t)], opacity: (t) => ev(p.opacity, t, 1) * g.reflect!,
      render: (r, rt, t) => this.draw(r, rt, t, p, size, k),
      effects: [{ type: 'blur', radius: size[1] * 0.006, axis: 'x' }, { type: 'blur', radius: size[1] * 0.012, axis: 'y' }, { type: 'linearWipe', completion: 0.45, angle: 90, feather: size[1] * 0.5 }],
    });
    out.push({
      name, ...at, size, opacity: p.opacity, ...p.layer,
      render: (r, rt, t) => this.draw(r, rt, t, p, size, k),
      effects: (t) => { const b = ev(p.blur, t, 0); return [...ev(p.layer?.effects, t, []), b > 0.05 && { type: 'blur', radius: b }]; },
    });
    return out;
  }

  /** 图的像素 → 画面像素（近似成一个平面上的旋转缩放，环境取色够用）。 */
  private toScreen(p: ActorPlace, t: number, m: THREE.Matrix3) {
    const [ax, ay] = this.anchorPx(p.anchor), s = ev(p.height, t, 100) / this.h, a = (ev(p.rotation, t, 0) * Math.PI) / 180, at = ev(p.at, t, [0, 0] as readonly number[]), z = at[2] ?? 0;
    const cam = this.camera ?? {}, put = (x: number, y: number) => { const X = at[0]! + (x * Math.cos(a) - y * Math.sin(a)) * s, Y = at[1]! + (x * Math.sin(a) + y * Math.cos(a)) * s; const q = p.layer?.threeD ? projectComp({ zoom: defaultZoom(CW), ...cam }, CW, CH, [X, Y, z]) : null; return q ? [q.x, q.y] : [X, Y]; };
    const o = put(-(p.flip ? this.w - ax : ax), -ay), x = put(this.w - (p.flip ? this.w - ax : ax), -ay), y = put(-(p.flip ? this.w - ax : ax), this.h - ay);
    if (!this.warned) {
      const [l, r] = p.flip ? [this.cuts.right, this.cuts.left] : [this.cuts.left, this.cuts.right], hit = [l && o[0]! > 2 && '左边', r && x[0]! < CW - 2 && '右边', this.cuts.top && o[1]! > 2 && '上边', this.foot.cut && y[1]! < CH - 2 && '下边'].filter(Boolean);
      if (hit.length) { this.warned = true; console.warn(`立绘 ${this.o.art}：人在图的${hit.join('、')}被切断了，这条直边露在画面里。放大（height）或挪一挪（at），让它出画，或者换一张没切断的图`); }
    }
    m.set((x[0]! - o[0]!) / this.w, (y[0]! - o[0]!) / this.h, o[0]!, (x[1]! - o[1]!) / this.w, (y[1]! - o[1]!) / this.h, o[1]!, 0, 0, 1);
  }

  private draw(r: THREE.WebGLRenderer, rt: THREE.WebGLRenderTarget, t: number, p: ActorPlace, size: [number, number], k: number) {
    const u = this.body.u, L = ev(p.light, t, {} as ActorLight), set = (n: string, v: unknown) => { u[n]!.value = v; };
    const rgb = (into: THREE.Vector3, c: string | undefined, g: number) => { const q = linear(c ?? '#ffffff'); into.set(q[0] * g, q[1] * g, q[2] * g); };
    const dir = (into: THREE.Vector2, d: V2) => into.set(d[0], d[1]).normalize();
    rgb(u.ambient!.value as THREE.Vector3, L.ambient?.color, L.ambient?.power ?? 1);
    rgb(u.keyCol!.value as THREE.Vector3, L.key?.color, L.key ? L.key.power ?? 1 : 0); dir(u.keyFrom!.value as THREE.Vector2, L.key?.from ?? [0, -1]);
    rgb(u.eyeCol!.value as THREE.Vector3, L.eyes?.color, 1);
    const rims = (L.rims ?? []).slice(0, 3);
    rims.forEach((q, i) => { dir((u.rimFrom!.value as THREE.Vector2[])[i]!, q.from); rgb((u.rimCol!.value as THREE.Vector3[])[i]!, q.color, q.power ?? 1); (u.rimWide!.value as number[])[i] = q.width ?? 1; });
    set('rims', rims.length); set('t', t); set('wind', ev(p.wind, t, 1)); set('breath', p.breath ?? 1); set('blink', p.blink === false || !this.shut ? 0 : p.blink === undefined ? autoBlink(t) : ev(p.blink, t, 0));
    set('wrap', L.wrap ?? 1); set('floorTo', this.foot.cut ? Math.sqrt(L.floor ?? 1) : L.floor ?? 1); set('floorAt', Math.max(0.05, this.foot.y / this.h)); set('sat_', L.saturation ?? 1); set('con', L.contrast ?? 1); set('eyeGain', L.eyes?.power ?? 0);
    set('backMix', L.back ?? 0.5); set('flip', !!p.flip); set('hasBack', !!this.env); set('near_', this.env?.near ?? this.tex); set('wide', this.env?.wide ?? this.tex);
    set('artLod', Math.max(0, Math.log2(Math.max(1, (size[0] / k) / rt.width)) - 0.4));
    this.toScreen(p, t, u.toScreen!.value as THREE.Matrix3);
    this.body.render(r, rt);
  }

  dispose() { this.tex.dispose(); this.shut?.dispose(); this.form.dispose(); this.sway?.dispose(); this.body.mat.dispose(); this.floor.mat.dispose(); }
}
