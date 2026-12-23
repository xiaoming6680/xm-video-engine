// 现成的动态后景：没有渲好的三维、也不想铺一张死图的时候用。每个函数返回一个图层，直接写进镜头表的 back：
//
//   back: smoke({ color: '#c81e1e' })                     // 近黑的底上一缕缕丝状的烟，四角亮、中间暗，四层星点远近错动
//   back: tunnel({ color: '#d02018', speed: 1.4 })        // 毛茸茸的隧道往里冲；rays: 1 变成一束束放射的光
//   back: [glowWall({ colors: ['#1b2a4a', '#ff7a3c'] })]  // 几团大光斑慢慢流的墙：给人物当虚掉的后景最省事
//
// 都在线性光里画，亮的地方会被成像的泛光接住；同一个时刻永远画出同一张。颜色、快慢、疏密都是参数，默认值只是起点。
// 镜头在动、后面该有东西前后错开时，还是要真的三维（tools/blender/）；这些适合特写、字卡、过场。
import * as THREE from 'three';
import { linear } from './color';
import { FSPass, H, W } from './gl';
import type { ShotLayer } from './shot';

const LIB = /* glsl */ `
  uniform float t; uniform vec3 color, base;
  float ns(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y); }
  float fb(vec2 p) { return 0.52 * ns(p) + 0.28 * ns(p * 2.1 + 3.4) + 0.14 * ns(p * 4.3 + 9.1) + 0.06 * ns(p * 8.9); }
  mat2 turn(float a) { return mat2(cos(a), sin(a), -sin(a), cos(a)); }
  const vec2 ASPECT = vec2(${(W / H).toFixed(5)}, 1.0);
`;

const SMOKE = /* glsl */ `${LIB}
  uniform vec2 shift; uniform float power, zoom, spin, stars;
  float ridge(vec2 p) { float v = 0.0, a = 0.55; mat2 m = mat2(1.62, 1.18, -1.18, 1.62); for (int i = 0; i < 6; i++) { float n = 1.0 - abs(2.0 * ns(p) - 1.0); v += a * n * n; p = m * p + vec2(3.7, 1.9); a *= 0.52; } return v; }
  vec3 star(vec2 p, float cell, float r, float keep) {                    // 星点成簇：有的地方密，有的地方一粒都没有
    vec2 q = p / cell, i = floor(q); float h = hash12(i + 17.3), crowd = smoothstep(0.4, 0.66, fb((i + 0.5) * cell * 0.0062 + cell)); if (h > keep * (0.22 + 2.6 * crowd)) return vec3(0.0);
    vec2 o = vec2(hash12(i + 2.1), hash12(i + 9.4)) * 0.8 + 0.1; float d = length(fract(q) - o) * cell, s = 0.35 + 0.65 * hash12(i + 5.5), k = hash12(i + 31.0);
    vec3 c = k < 0.7 ? mix(color * 2.0, vec3(1.0), 0.25) : k < 0.88 ? vec3(1.0, 0.9, 0.84) : vec3(0.5, 0.75, 1.0);
    return c * (smoothstep(r, r * 0.25, d) * 1.5 + smoothstep(r * 5.0, 0.0, d) * 0.1) * s * (0.7 + 0.3 * sin(t * 2.3 + h * 90.0)); }
  void main() {
    vec2 p = turn(spin) * ((vUv - 0.5) * ASPECT) / zoom, a = p - shift / 1080.0 * 0.1, w = vec2(fb(a * 1.5 + vec2(t * 0.021, 0.0)), fb(a * 1.5 + vec2(5.2, t * 0.017)));
    float r1 = ridge(a * 1.15 + w * 1.7 + vec2(t * 0.012, -t * 0.008)), r2 = ridge(a * 2.7 + w * 2.6 + 7.0), r3 = ridge(a * vec2(2.2, 3.4) * turn(0.7) + w * 3.6 + 19.0), mass = fb(a * 1.05 + w * 1.1 + 3.0);
    float edge = smoothstep(0.1, 1.02, length(p * vec2(0.72, 1.0)) - 0.42 * p.y), side = edge + 0.55 * smoothstep(-0.15, -0.85, p.x);
    float smoke = pow(sat(r1 * 0.95), 5.4) * 1.15 + pow(sat(r2 * 0.98), 6.0) * 0.55 + pow(sat(r3 * 1.02), 8.0) * 0.95 * smoothstep(0.36, 0.62, mass);
    vec3 c = base + color * smoke * (0.06 + 1.25 * side * side) * (0.25 + 1.6 * mass) * power + color * 0.7 * pow(sat(mass * 1.7 - 0.52), 2.0) * edge * 0.85 * power;
    vec2 b = p * 540.0, s = shift * 0.5;
    c += stars * (star(b - s * 0.14 + 37.0, 12.0, 0.62, 0.2) * 0.42 + star(b - s * 0.2, 27.0, 0.95, 0.19) * 0.6 + star(b - s * 0.42 + 211.0, 58.0, 1.5, 0.17) * 0.8 + star(b - s * 0.95 + 97.0, 130.0, 2.4, 0.11) * 0.9);
    fragColor = vec4(max(c, 0.0), 1.0); }`;

const TUNNEL = /* glsl */ `${LIB}
  uniform float go, twist, power, rays;
  float h1(vec2 c) { return hash12(c * 1.37 + vec2(3.1, 7.7)); }
  void main() {
    vec2 p = (vUv - vec2(0.49, 0.5)) * ASPECT; p.y *= 1.1; float r = length(p) + 1e-4, z = 0.66 / r, a = atan(p.y, p.x) + twist * z, w = z + go;
    const float N = 8.0; vec2 g = vec2(a / 6.28318 * N, w / 0.85), id = floor(g); vec3 c = base; float hot = 0.0, low = 0.0;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 q = id + vec2(i, j), k = vec2(mod(q.x + 800.0 * N, N), q.y); if (h1(k) < 0.26) continue;
      vec2 at = q + 0.5 + 0.8 * (vec2(h1(k + 3.0), h1(k + 9.0)) - 0.5), d = (g - at) * vec2(0.86, 0.8);                      // 离这撮毛的中心多远：沿圆周、沿深度
      float tilt = (0.35 + 1.1 * h1(k + 5.0)) * (1.0 - rays), s = h1(k + 11.0) * 40.0; vec2 e = vec2(cos(tilt) * d.x + sin(tilt) * d.y, -sin(tilt) * d.x + cos(tilt) * d.y);
      e.x += 0.75 * e.y * e.y * (1.0 - rays) + 0.012 * sin(e.y * 17.0 + s) + 0.05 * (fb(e * 5.0 + s) - 0.5);
      float lock = ns(vec2(e.x * 13.0 + s, 2.0)), env = exp(-pow(e.x / (0.3 + 0.14 * rays), 2.0)) * smoothstep(0.44 * lock + 0.1 + 0.5 * rays, 0.44 * lock - 0.14, abs(e.y)) * smoothstep(0.22 + 0.06 * rays, 0.62 + 0.1 * rays, fb(e * vec2(4.5, 4.0 - 2.8 * rays) + s * 2.0));
      float hair = pow(ns(vec2(e.x * 105.0 + s, e.y * 6.0)), 2.6) * 1.5 + 1.1 * pow(ns(vec2(e.x * 210.0 + s, e.y * 11.0 + s)), 2.2), comb = 1.0 - (1.0 - rays) * (0.26 - 0.26 * sin(e.y * 105.0 + e.x * 46.0 + s + fb(e * 7.0) * 6.0));
      hot += env * hair * comb * (0.45 + 0.75 * h1(k + 17.0)); low += env * (0.4 + 0.6 * h1(k + 17.0)); }
    float far = smoothstep(0.13 - 0.05 * rays, 0.34 + 0.1 * rays, r) * mix(1.0, 0.25 + 1.5 * smoothstep(0.35, 0.75, fb(vec2(cos(a), sin(a)) * 1.1 + vec2(go * 0.25, 3.0))), rays);
    c += color * hot * far * power + color * 0.14 * low * far * power * (1.0 + 3.0 * rays);
    if (rays > 0.0) { float b = atan(p.y, p.x); vec2 u = vec2(cos(b), sin(b)); c += color * 1.7 * rays * power * far * (pow(ns(u * 34.0 + 3.0), 9.0) * 3.0 + pow(ns(u * 78.0 + 9.0), 11.0) * 4.0) * smoothstep(0.2, 0.8, ns(vec2(z * 1.6 + go, 3.0 * cos(b * 2.0)))); }
    fragColor = vec4(max(c, 0.0), 1.0); }`;

const WALL = /* glsl */ `${LIB}
  uniform vec3 cols[4]; uniform int n; uniform float size, amt;
  void main() {
    vec2 p = (vUv - 0.5) * ASPECT; vec3 c = base;
    for (int i = 0; i < 4; i++) { if (i >= n) break; float k = float(i), s = t * (0.05 + 0.02 * k);
      vec2 o = vec2(sin(s * 1.3 + k * 2.4) * 0.75, cos(s + k * 1.7) * 0.42), d = (p - o) * vec2(1.0, 1.25); float r = size * (0.7 + 0.25 * sin(s * 1.7 + k * 3.1));
      c += cols[i] * exp(-dot(d, d) / (r * r)) * amt * (0.75 + 0.5 * fb(p * 2.0 + k * 9.0 + s)); }
    fragColor = vec4(max(c, 0.0), 1.0); }`;

type Num = number | ((t: number) => number);
const at = (v: Num | undefined, t: number, d: number) => (v === undefined ? d : typeof v === 'function' ? v(t) : v);

/** 一个全屏着色器当后景图层。pass 用到才建，跟着图层走。 */
function layer(name: string, frag: string, uniforms: () => Record<string, THREE.IUniform>, set: (u: Record<string, THREE.IUniform>, t: number) => void): ShotLayer {
  let pass: FSPass | null = null;
  return { name, size: [W, H], render: (r, out, t) => { pass ??= new FSPass(frag, { t: { value: 0 }, color: { value: new THREE.Vector3() }, base: { value: new THREE.Vector3() }, ...uniforms() }); pass.u.t!.value = t; set(pass.u, t); pass.render(r, out); } };
}
const rgb = (u: THREE.IUniform, c: string, k = 1) => { const v = linear(c); (u.value as THREE.Vector3).set(v[0] * k, v[1] * k, v[2] * k); };

export interface SmokeOptions { color?: string; base?: string; heat?: Num; zoom?: Num; spin?: Num; stars?: number; /** 相机横移的速度（px/秒），四层星点按远近错开。 */ drift?: readonly [number, number] }
/** 近黑的底，丝状的烟像颜料在水里散开。 */
export const smoke = (o: SmokeOptions = {}): ShotLayer => layer('smoke', SMOKE, () => ({ shift: { value: new THREE.Vector2() }, power: { value: 1 }, zoom: { value: 1 }, spin: { value: 0 }, stars: { value: 1 } }), (u, t) => {
  rgb(u.color!, o.color ?? '#a01616', 0.8); rgb(u.base!, o.base ?? '#1a0c0c', 0.8);
  u.power!.value = at(o.heat, t, 1); u.zoom!.value = at(o.zoom, t, 1 + t * 0.012); u.spin!.value = (at(o.spin, t, 0) * Math.PI) / 180; u.stars!.value = o.stars ?? 1;
  const d = o.drift ?? [60, 20]; (u.shift!.value as THREE.Vector2).set(d[0] * t, d[1] * t);
});

export interface TunnelOptions { color?: string; base?: string; speed?: number; twist?: Num; heat?: Num; rays?: Num }
/** 毛丝隧道：壁上一撮撮的毛顺着旋的方向长，越靠边被透视拉得越长。speed 负数往后退。 */
export const tunnel = (o: TunnelOptions = {}): ShotLayer => layer('tunnel', TUNNEL, () => ({ go: { value: 0 }, twist: { value: 0 }, power: { value: 1 }, rays: { value: 0 } }), (u, t) => {
  rgb(u.color!, o.color ?? '#a01616', 1); rgb(u.base!, o.base ?? '#150f0f', 0.8);
  u.go!.value = (o.speed ?? 1) * t; u.twist!.value = at(o.twist, t, 0.12); u.power!.value = at(o.heat, t, 1); u.rays!.value = at(o.rays, t, 0);
});

export interface WallOptions { colors?: readonly string[]; base?: string; size?: number; amount?: Num }
/** 几团大光斑慢慢流：虚掉的灯、窗、霓虹，人物特写的后景。 */
export const glowWall = (o: WallOptions = {}): ShotLayer => layer('glowWall', WALL, () => ({ cols: { value: [0, 1, 2, 3].map(() => new THREE.Vector3()) }, n: { value: 0 }, size: { value: 0.5 }, amt: { value: 1 } }), (u, t) => {
  const c = (o.colors ?? ['#22406e', '#8a3b1e', '#1d2a44']).slice(0, 4);
  c.forEach((x, i) => (u.cols!.value as THREE.Vector3[])[i]!.set(...linear(x)));
  rgb(u.base!, o.base ?? '#07090f'); u.n!.value = c.length; u.size!.value = o.size ?? 0.5; u.amt!.value = at(o.amount, t, 1);
});
