// 图层效果共用的部分：每个着色器前面都带的 GLSL（取样、显示空间换算、内容范围）、uniform 的建立和赋值、处理函数的类型。
//
// 效果一类一个文件（blur、color、stylize、distort、wipe、style、light），每个文件两张表：glsl 是着色器，run 是「参数 → 画哪几遍」。
// 执行器是 run.ts 的 Fx。加一个效果：../effects.ts 的 Effect 里写类型和说明，对应的文件里加这两项（漏了 run，类型检查会报错）；
// 会把内容挪到图层外的在 effectPad 里报留边，参数里有点的在 POINTS 里登记。
import * as THREE from 'three';
import { srgb } from '../color';
import type { Edge, Effect, Stops } from '../effects';
import type { Fx } from './run';

/** 一次运行里每一遍都用得到的：渲染器、目标的物理尺寸、每逻辑像素多少物理像素、取到外面怎么办、内容范围（uv）。 */
export interface RunCtx { r: THREE.WebGLRenderer; W: number; H: number; pxs: number; edge: number; inner: THREE.Vector4 }
export type EffectOf<K extends Effect['type']> = Extract<Effect, { type: K }>;
/** 效果类型 → 怎么画：src（预乘、线性）画进 dst（尺寸一样）。 */
export type Handlers = { [K in Effect['type']]: (fx: Fx, e: EffectOf<K>, c: RunCtx, src: THREE.Texture, dst: THREE.WebGLRenderTarget) => void };
export interface Family<K extends Effect['type']> { glsl: Record<string, string>; run: Pick<Handlers, K> }

export const rad = (deg: number) => (deg * Math.PI) / 180;
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** 整张读、外面算透明：读自己画出来的中间图（留边已经在里面了）时用。 */
export const flat = (c: RunCtx): RunCtx => ({ ...c, edge: 0, inner: new THREE.Vector4(0, 0, 1, 1) });
/** 这张贴图存的是线性值（渲染目标）还是显示值（图片、画布）。 */
export const isLinear = (t: THREE.Texture | null | undefined) => !!(t as (THREE.Texture & { isRenderTargetTexture?: boolean }) | null | undefined)?.isRenderTargetTexture;

export const EDGES: readonly Edge[] = ['none', 'clamp', 'wrap', 'mirror'];

// ---- uniform ---------------------------------------------------------------------------------------------------------
export type Uniforms = Record<string, THREE.IUniform>;
/** 处理函数传给 uniform 的值：数、开关、纹理、写成数组的向量、一组向量。 */
export type Value = number | boolean | readonly number[] | THREE.Texture | readonly THREE.Vector3[] | readonly THREE.Vector4[] | null;
const MAKE: Record<string, () => unknown> = {
  float: () => 0, int: () => 0, bool: () => false, sampler2D: () => null,
  vec2: () => new THREE.Vector2(), vec3: () => new THREE.Vector3(), vec4: () => new THREE.Vector4(),
};
/** 着色器里声明的 uniform，初值都是 0：名字和类型只在 GLSL 里写一遍。 */
export function uniformsOf(glsl: string): Uniforms {
  const out: Uniforms = {};
  for (const [, type, names] of glsl.matchAll(/\buniform\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+([^;]+);/g)) {
    const make = MAKE[type!];
    if (!make) throw new Error(`效果着色器用了没登记的 uniform 类型：${type} ${names}`);
    for (const n of names!.split(',')) {
      const [, name, len] = /^\s*(\w+)\s*(?:\[(\d+)\])?\s*$/.exec(n)!;
      out[name!] = { value: len ? Array.from({ length: +len }, make) : make() };
    }
  }
  return out;
}
/** 按名字给 uniform 赋值，向量写成数组。着色器里没有的名字是写错了，直接报错。 */
export function setUniforms(u: Uniforms, values: Record<string, Value>) {
  for (const [k, v] of Object.entries(values)) {
    const slot = u[k];
    if (!slot) throw new Error(`效果着色器里没有 uniform「${k}」`);
    const into = slot.value as { fromArray?: (a: readonly number[]) => unknown } | null;
    if (Array.isArray(v) && typeof v[0] === 'number' && typeof into?.fromArray === 'function') into.fromArray(v as readonly number[]);
    else slot.value = v;
  }
}

// ---- 共用的 GLSL -----------------------------------------------------------------------------------------------------
// Every pass: src (premultiplied linear), size (physical px), pxs (physical px per logical px), edge, inner (the content
// rect in uv, for tile / clamp / wrap / mirror). fragLP() = this fragment in logical px (y down); duv(d) = the uv offset
// of a logical-px vector (y down).
export const HEAD = /* glsl */ `
  uniform sampler2D src; uniform vec2 size; uniform float pxs; uniform int edge; uniform vec4 inner;
  vec2 fragLP() { return vec2(vUv.x, 1.0 - vUv.y) * size / pxs; }
  vec2 duv(vec2 d) { return vec2(d.x, -d.y) * pxs / size; }
  vec4 samp(vec2 uv) {
    if (edge == 2) uv = inner.xy + mod(uv - inner.xy, inner.zw);
    else if (edge == 3) { vec2 q = (uv - inner.xy) / inner.zw; q = 1.0 - abs(1.0 - mod(q, 2.0)); uv = inner.xy + q * inner.zw; }
    else if (edge == 1) uv = clamp(uv, inner.xy, inner.xy + inner.zw);
    else if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec4(0.0);
    return texture(src, uv);
  }
  vec3 unpm(vec4 c) { return c.a > 1e-5 ? c.rgb / c.a : vec3(0.0); }
  // straight display-space colour of a premultiplied linear sample, and back
  vec3 disp(vec4 c) { return toSRGB(clamp(unpm(c), 0.0, 1.0)); }
  vec4 fromDisp(vec3 d, float a) { return vec4(toLinear(clamp(d, 0.0, 1.0)) * a, a); }
  float lumD(vec3 d) { return dot(d, vec3(0.2126, 0.7152, 0.0722)); }
  // logical px (y down) → uv, and a sample there
  vec2 lp2uv(vec2 p) { return vec2(p.x, size.y / pxs - p.y) * pxs / size; }
  vec4 sampLP(vec2 p) { return samp(lp2uv(p)); }
  // the content rect (inside the padding) in logical px: x, y (top), w, h; and a point's place in it, 0–1 (y down)
  vec4 rectLP() { vec2 L = size / pxs; return vec4(inner.x * L.x, (1.0 - inner.y - inner.w) * L.y, inner.z * L.x, inner.w * L.y); }
  vec2 inRect(vec2 p) { vec4 R = rectLP(); return clamp((p - R.xy) / R.zw, 0.0, 1.0); }
  vec3 rgb2hsl(vec3 c) { float mx = max(max(c.r, c.g), c.b), mn = min(min(c.r, c.g), c.b), l = (mx + mn) * 0.5, d = mx - mn;
    if (d < 1e-5) return vec3(0.0, 0.0, l);
    float s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn), h;
    if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0); else if (mx == c.g) h = (c.b - c.r) / d + 2.0; else h = (c.r - c.g) / d + 4.0;
    return vec3(h / 6.0, s, l); }
  vec3 hsl2rgb(vec3 h) { vec3 k = clamp(abs(mod(h.x * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return h.z + h.y * (k - 0.5) * (1.0 - abs(2.0 * h.z - 1.0)); }
  // a map texture's display value at uv (render targets hold premultiplied linear; images and canvases hold display values)
  vec3 mapDisp(sampler2D m, vec2 uv, bool lin) { vec4 c = texture(m, uv); return lin ? toSRGB(clamp(unpm(c), 0.0, 1.0)) : c.rgb; }
`;

// a gradient lookup over uniforms cols / pos / ns (display colours), for the passes that declare them
export const RAMP = /* glsl */ `
  uniform vec3 cols[8]; uniform float pos[8]; uniform int ns;
  vec3 ramp(float l) {
    if (l <= pos[0]) return cols[0];
    vec3 m = cols[0];
    for (int i = 1; i < 8; i++) { if (i >= ns) break;
      if (l >= pos[i]) { m = cols[i]; continue; }
      return mix(cols[i - 1], cols[i], clamp((l - pos[i - 1]) / max(pos[i] - pos[i - 1], 1e-5), 0.0, 1.0)); }
    return m;
  }
`;
/** 色标 → RAMP 的 uniform（显示空间的颜色、位置、个数）。 */
export function rampOf(stops: Stops) {
  const st = stops.slice(0, 8).map((s, i, all) => (typeof s === 'string' ? [all.length > 1 ? i / (all.length - 1) : 0, s] : s) as readonly [number, string]);
  if (!st.length) st.push([0, '#ffffff']);
  const at = (i: number) => st[Math.min(i, st.length - 1)]!;
  return {
    cols: Array.from({ length: 8 }, (_, i) => new THREE.Vector3(...srgb(at(i)[1]))),
    pos: Array.from({ length: 8 }, (_, i) => at(i)[0]),
    ns: st.length,
  };
}
