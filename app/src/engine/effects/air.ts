// 图层效果 · 空气：镜头和画面之间那层东西——浮尘、雾、光影、棱镜光斑、往前冲的拖影、溅上来的点子、裂纹。参数见 ../effects.ts 开头。
// 都在线性光里加，暗处、亮处的反应和真的光一样；亮的加完会被成像里的泛光接住。t 是秒，同一个 t 永远画出同一张。
import * as THREE from 'three';
import { linear } from '../color';
import { rad, type Family } from './core';

// 坐标统一按 960×540 的点算（画面多大，尘就多大），p 是内容里的位置
const AIR = /* glsl */ `
  vec2 at960() { vec4 R = rectLP(); return (fragLP() - R.xy) * 960.0 / R.z; }
  float ns(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y); }
  float fb(vec2 p) { return 0.52 * ns(p) + 0.28 * ns(p * 2.1 + 3.4) + 0.14 * ns(p * 4.3 + 9.1) + 0.06 * ns(p * 8.9); }
  mat2 turn(float a) { return mat2(cos(a), sin(a), -sin(a), cos(a)); }
  float bell(float x) { return exp(-x * x); }
`;

const glsl = {
  // 三层远近不同的浮尘，各自忽明忽暗；另有几颗离镜头近的，虚成大圆点
  dust: `${AIR} uniform float t, amt, sz, lit; uniform vec2 drift; uniform vec3 col;
    float motes(vec2 p, float cell, float r, float some, float speed) {
      vec2 q = (p - drift * t * speed) / cell, i = floor(q); float k = hash12(i + 51.7); if (k > some) return 0.0;
      vec2 o = vec2(hash12(i + 3.1), hash12(i + 8.7)) * 0.7 + 0.15; o += 0.1 * vec2(sin(t * 0.9 + k * 40.0), cos(t * 0.7 + k * 61.0));
      float d = length(fract(q) - o) * cell; return smoothstep(r, r * 0.3, d) * (0.3 + 0.7 * hash12(i + 1.9)) * (0.65 + 0.35 * sin(t * 2.0 + k * 90.0)); }
    void main() { vec4 x = samp(vUv); vec2 p = at960() / sz;
      float far = motes(p, 17.0, 0.75, 0.34, 0.6) + motes(p + 210.0, 29.0, 1.25, 0.32, 0.8) + motes(p + 400.0, 61.0, 2.6, 0.2, 1.0) * 0.5;
      float near = motes(p + 900.0, 115.0, 4.6, 0.18, 2.2) * 0.16 + motes(p + 170.0, 40.0, 1.0, 0.3, 1.5) * 0.8 + motes(p + 530.0, 23.0, 0.7, 0.22, 1.1) * 0.7;
      float g = mix(1.0, smoothstep(0.0, 0.35, luma(textureLod(src, vUv, 0.0).rgb) + 0.04), lit);   // lit：只有被照到的地方看得见
      fragColor = vec4(x.rgb + col * (far * 0.3 + near * 0.34) * amt * g, max(x.a, 0.0)); }`,
  // 镜头往前冲时迎面飞来的尘：从消失点散开，越近越大越快，拖成一小截
  flyDust: `${AIR} uniform float amt, go, step_, focal; uniform vec2 c, room; uniform vec3 col;
    void main() { vec4 x = samp(vUv); vec4 R = rectLP(); vec2 p = at960(), o = (c - R.xy) * 960.0 / R.z; vec3 sum = vec3(0.0);
      for (int i = 0; i < 72; i++) { float n = float(i); vec3 h = vec3(hash12(vec2(n, 3.7)), hash12(vec2(n, 9.1)), hash12(vec2(n, 17.3)));
        float z = mod(h.z * 14.0 - go, 14.0) + 0.22; vec2 q = (h.xy - 0.5) * room * focal, a = o + q / z, b = o + q / (z + step_), d = b - a;
        float r = clamp((0.0034 + 0.005 * hash12(vec2(n, 31.0))) * focal / z, 0.55, 9.0), k = clamp(dot(p - a, d) / max(dot(d, d), 1e-4), 0.0, 1.0), e = length(p - a - d * k);
        if (e > r * 1.6) continue; float len = 1.0 + length(d) / (2.0 * r);
        sum += col * smoothstep(r * 1.25, r * 0.25, e) * smoothstep(14.0, 8.5, z) * smoothstep(0.22, 0.55, z) * (0.35 + 0.65 * h.y) / (pow(len, 0.75) * (1.0 + r * 0.35)); }
      fragColor = vec4(x.rgb + sum * amt, x.a); }`,
  // 从一侧漫过来的雾：有疏有密，慢慢流；cover 是挡住后面多少
  mist: `${AIR} uniform float t, amt, reach, cover, sz; uniform vec2 dir, drift; uniform vec3 col;
    void main() { vec4 x = samp(vUv); vec4 R = rectLP(); vec2 q = (inRect(fragLP()) - 0.5) * vec2(R.z / R.w, 1.0);
      float f = fb(q * 3.2 / sz + drift * t + 7.0), side = smoothstep(-0.5 + reach, 0.62, dot(q, dir) + 0.45 * (f - 0.5));
      float k = side * (0.35 + 1.1 * f) * amt; fragColor = vec4(x.rgb * (1.0 - clamp(k * cover, 0.0, 1.0)) + col * k * max(x.a, 0.0), x.a); }`,
  // 光从枝叶、百叶窗间漏下来的影子，慢慢扫过
  gobo: `${AIR} uniform float t, amt, a, sz; uniform vec3 dark, bright;
    void main() { vec4 x = samp(vUv); vec2 q = turn(a) * at960() / sz;
      float n = ns(vec2(q.x * 0.019 + t * 7.4, q.y * 0.0052 + t * 2.2)) * 0.66 + ns(vec2(q.x * 0.043 - t * 11.3, q.y * 0.012 + 7.0)) * 0.34;
      fragColor = vec4(x.rgb * mix(vec3(1.0), mix(dark, bright, smoothstep(0.37, 0.6, n)), amt), x.a); }`,
  // 半边压暗；暗角（center 是最亮的地方，bottom 让底边两角多沉一点）
  shade: `${AIR} uniform float at, soft, amt; uniform vec2 dir; uniform vec3 col;
    void main() { vec4 x = samp(vUv); vec4 R = rectLP(); vec2 q = (inRect(fragLP()) - 0.5) * vec2(R.z / R.w, 1.0);
      fragColor = vec4(x.rgb * mix(vec3(1.0), col, amt * smoothstep(-soft, soft, dot(q, dir) - at)), x.a); }`,
  vignette: `${AIR} uniform float amt, bottom; uniform vec2 c;
    void main() { vec4 x = samp(vUv); vec4 R = rectLP(); vec2 u = inRect(fragLP()), o = (c - R.xy) / R.zw;
      float k = (1.0 - amt * smoothstep(0.3, 0.95, length((u - o) * vec2(1.0, 1.08)))) * (1.0 - bottom * smoothstep(0.7, 1.12, u.y * 0.86 + abs(u.x - o.x) * 0.62));
      fragColor = vec4(x.rgb * k, x.a); }`,
  // 棱镜、碎玻璃甩出来的七彩光斑：中间一条白热，两头红、蓝
  spectrum: `${AIR} uniform vec4 spots[8]; uniform vec4 shape[8]; uniform int n; uniform float amt;
    void main() { vec4 x = samp(vUv); vec2 p = fragLP(); vec3 s = vec3(0.0);
      for (int i = 0; i < 8; i++) { if (i >= n) break; vec4 g = spots[i]; float len = shape[i].x, wid = shape[i].y;
        vec2 q = turn(-g.z) * (p - g.xy); q.y -= 0.05 * q.x * q.x / len; float u = q.x / len, core = bell(q.y / wid), soft = bell(q.y / (wid * 2.6));
        vec3 k = vec3(bell((u + 0.42) / 0.44), bell((u + 0.06) / 0.4) * 0.95, bell((u - 0.4) / 0.46) * 1.1);
        s += (k * core * 1.2 + k * soft * 0.22 + vec3(1.0, 0.97, 0.92) * bell(u / 0.3) * bell(q.y / (wid * 0.55)) * 0.7) * g.w; }
      fragColor = vec4(x.rgb + s * amt, x.a); }`,
  // 甩镜时跟着走的一道白热光条：上尖下宽，两三缕，一边发红、一边偏黄
  lightBar: `${AIR} uniform vec2 c; uniform float len, wid, a, amt; uniform vec3 col;
    void main() { vec4 x = samp(vUv); vec2 q = turn(-a) * (fragLP() - c); float y = q.y / len; vec3 s = vec3(0.0);
      if (abs(y) < 1.0) { float k = smoothstep(-1.0, 0.35, y) * smoothstep(1.0, 0.3, y), u = q.x + wid * 0.3 * sin(y * 3.0 + 1.0), w = wid * (0.45 + smoothstep(-1.0, 0.5, y));
        float n = ns(vec2(u / wid * 2.6 + 3.0, y * 1.1)), m = bell(u / w) * (0.1 + 1.5 * n * n), b = bell((u - w * 1.5) / (w * 0.3)) * 0.42, d = bell((u + w * 1.25) / (w * 0.22)) * 0.3;
        s = (col * (m + b + d) * 1.35 + vec3(0.8, 0.09, 0.1) * bell((u + w * 1.9) / (w * 0.9)) * 0.34 + vec3(0.55, 0.38, 0.18) * bell((u - w * 2.1) / (w * 0.6)) * 0.22 + col * 0.24 * bell(u / (w * 4.5)) * 0.26) * k; }
      fragColor = vec4(x.rgb + s * amt, x.a); }`,
  // 往前冲：亮处拖得长，红、蓝拖得不一样远，边上出彩；spin 边冲边转
  rush: `${AIR} uniform vec2 c; uniform float amt, spin, split;
    void main() { vec4 x = samp(vUv); vec2 p = fragLP(), d0 = p - c; vec3 sum = vec3(0.0), top = vec3(0.0); float al = 0.0, j = hash12(gl_FragCoord.xy) - 0.5;
      for (int i = 0; i < 24; i++) { float u = (float(i) + 0.5 + j) / 24.0; vec3 k = vec3(1.0 - split, 1.0, 1.0 + split) * amt * u; vec2 d = turn(spin * (u - 0.5)) * d0;
        vec4 g = sampLP(c + d * (1.0 - k.g)); vec3 v = split > 0.0 ? vec3(sampLP(c + d * (1.0 - k.r)).r, g.g, sampLP(c + d * (1.0 - k.b)).b) : g.rgb;
        sum += v; al += g.a; top = max(top, v * (1.0 - 0.75 * u)); }
      fragColor = vec4(mix(sum / 24.0, top, 0.45 * step(1e-3, amt)), al / 24.0); }`,
  // 溅上去的点子：dots 是一两团密的加零星几点；dry 是干笔触，靠两边，团里是细颗粒
  splatter: `${AIR} uniform float seed, dens, amt; uniform vec3 col; uniform bool dry;
    float drops(vec2 p, float cell, float s, float k) { vec2 id = floor(p / cell), f = fract(p / cell); float m = 0.0;
      for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { vec2 g = vec2(i, j), q = id + g + s * 7.3; if (hash12(q) > k) continue;
        float a = hash12(q + 5.9) * 6.28, r = 0.1 + 0.62 * pow(hash12(q + 4.1), 3.5); vec2 d = turn(a) * (f - g - vec2(hash12(q + 1.3), hash12(q + 2.7))); d.y *= 1.9;
        m = max(m, smoothstep(r, r * 0.72, length(d) + 0.22 * r * (ns(p * 0.8 + s) - 0.5) * 4.0)); }
      return m; }
    void main() { vec4 x = samp(vUv); vec2 p = at960(); float s = seed + 40.0, a;
      if (dry) { a = drops(p + s * 31.0, 2.6, s, dens * 0.006);
        for (int i = 0; i < 6; i++) { float n = float(i), u = hash12(vec2(s, n * 3.1)), y = hash12(vec2(n * 5.7, s + 2.0)), on = step(hash12(vec2(s + 9.0, n)), 0.2 + 0.7 * dens); u = u < 0.5 ? 2.0 * u * u : 1.0 - 2.0 * (1.0 - u) * (1.0 - u);
          vec2 q = turn((hash12(vec2(n, s)) - 0.5) * 1.5) * (p - vec2(mix(-10.0, 970.0, u), mix(46.0, 490.0, y))), r = vec2(mix(34.0, 120.0, hash12(vec2(s, n + 0.5))), mix(14.0, 40.0, hash12(vec2(s + 4.0, n))));
          float body = smoothstep(1.5, 0.0, length(q / r) + 1.5 * (fb(p * 0.032 + s + n * 7.0) - 0.5)), g = 0.55 * ns(p * 1.9 + s * 3.0) + 0.45 * ns(p * 0.62 + s) + 0.3 * (ns(q * vec2(0.07, 0.42) + s) - 0.5);
          a = max(a, on * smoothstep(0.02, 0.16, body * 0.86 - g)); }
      } else { vec2 o = p + vec2(fract(s * 0.377) * 2310.0, fract(s * 0.713) * 1870.0); float z = fb(o * 0.0085 + 3.0) - 0.075, lump = smoothstep(0.56, 0.68, z + 0.16 * (ns(o * 0.05) - 0.5)), near = smoothstep(0.44, 0.62, z) * 0.2;
        a = max(drops(o, 5.4, s, dens * (0.003 + 0.1 * near + 0.85 * lump)), drops(o, 19.0, s + 3.0, dens * (0.0015 + 0.05 * near + 0.42 * lump))); }
      fragColor = vec4(mix(x.rgb, col * max(x.a, 0.0), a * amt), x.a); }`,
  // 玻璃裂纹：从撞击点放射，再被几道折线切断；每块碎片错开一点、明暗不同
  crack: `${AIR} uniform vec2 c; uniform float amt, seed;
    void main() { vec4 R = rectLP(); float k0 = R.z / 960.0; vec2 d = (fragLP() - c) / k0; float r = length(d), a = fract(atan(d.y, d.x) / 6.2831853 + 0.5 + 0.007 * (ns(d * 0.024 + seed * 3.0) - 0.5) + 0.0011 * (ns(d * 0.13 + seed) - 0.5)), best = 99.0, id = 0.0; const float n = 8.0;
      for (float i = 0.0; i < n; i++) { float e = (i + 0.8 * hash12(vec2(i, 4.0 + seed))) / n, g = abs(a - e); g = min(g, 1.0 - g); if (g < 0.24) best = min(best, mix(99.0, sin(g * 6.2831853) * r, step(0.12, hash12(vec2(i, 9.0 + seed))))); if (a >= e) id = i + 1.0; }
      float mid = (id + 0.3) / n * 6.2831853, ring = 0.0;
      for (float j = 0.0; j < 3.0; j++) { float q = r * cos(a * 6.2831853 - mid) - (150.0 + 170.0 * j) * (0.62 + 0.76 * hash12(vec2(id, j + 7.0 + seed))); if (q > 0.0) ring = j + 1.0; best = min(best, mix(99.0, abs(q), step(0.5, hash12(vec2(id + j * 3.0, 11.0 + seed))))); }
      vec2 h = vec2(id, ring + 21.0 + seed); float line = (smoothstep(0.35 + 0.75 * ns(d * 0.05 + 9.0), 0.1, best) * 0.9 + 0.1 * smoothstep(6.0, 0.0, best)) * (0.35 + 0.65 * hash12(h + 5.0));
      vec2 move = (vec2(hash12(h), hash12(h + 3.0)) - 0.5) * 15.0 * smoothstep(40.0, 300.0, r) * k0; vec4 x = sampLP(fragLP() + move * amt);
      fragColor = vec4(x.rgb * (1.0 + (hash12(h + 8.0) - 0.5) * 0.26 * amt) + vec3(1.0, 0.9, 0.88) * line * amt * 1.1 * max(x.a, 0.0), x.a); }`,
};

const unit = (deg: number): [number, number] => [Math.cos(rad(deg)), Math.sin(rad(deg))];

export const air: Family<'dust' | 'flyDust' | 'mist' | 'gobo' | 'shade' | 'vignette' | 'spectrum' | 'lightBar' | 'rush' | 'splatter' | 'crack'> = {
  glsl,
  run: {
    dust: (fx, e, c, src, dst) => fx.draw('dust', c, src, dst, { t: e.t, amt: e.amount ?? 1, sz: Math.max(0.1, e.size ?? 1), lit: e.lit ?? 0, drift: e.drift ?? [6, -12], col: linear(e.color ?? '#fff0e6') }),
    flyDust: (fx, e, c, src, dst) => fx.draw('flyDust', c, src, dst, { amt: e.amount ?? 1, go: ((e.travel % 14) + 14) % 14, step_: Math.max(0.005, Math.abs(e.speed ?? 6) / 24 * 0.4), focal: (e.focal ?? 1200) / 2, c: fx.mid(c, e.center), room: e.room ?? [4.2, 2.7], col: linear(e.color ?? '#fff4ea') }),
    mist: (fx, e, c, src, dst) => fx.draw('mist', c, src, dst, { t: e.t, amt: e.amount ?? 0.1, reach: 1 - (e.reach ?? 0.6), cover: e.cover ?? 0, sz: Math.max(0.05, e.size ?? 1), dir: unit(e.from ?? 90), drift: e.drift ?? [0.05, -0.03], col: linear(e.color ?? '#ffffff') }),
    gobo: (fx, e, c, src, dst) => fx.draw('gobo', c, src, dst, { t: e.t, amt: e.amount ?? 0.6, a: rad(e.angle ?? 35), sz: Math.max(0.1, e.size ?? 1), dark: linear(e.dark ?? '#80799a'), bright: (linear(e.bright ?? '#ffffff') as number[]).map((v) => v * 1.2) }),
    shade: (fx, e, c, src, dst) => fx.draw('shade', c, src, dst, { at: e.at ?? 0, soft: Math.max(1e-3, e.soft ?? 0.25), amt: e.amount ?? 0.7, dir: unit(e.angle ?? 90), col: linear(e.color ?? '#000000') }),
    vignette: (fx, e, c, src, dst) => fx.draw('vignette', c, src, dst, { amt: e.amount ?? 0.4, bottom: e.bottom ?? 0, c: fx.mid(c, e.center) }),
    spectrum(fx, e, c, src, dst) {
      const s = e.spots.slice(0, 8), pad = (f: (q: (typeof s)[number]) => number[]) => Array.from({ length: 8 }, (_, i) => (s[i] ? f(s[i]!) : [0, 0, 0, 0]));
      fx.draw('spectrum', c, src, dst, {
        spots: vec4s(pad((q) => [q.at[0], q.at[1], rad(q.angle ?? 0), q.amount ?? 1])), shape: vec4s(pad((q) => [q.length ?? 90, q.width ?? (q.length ?? 90) * 0.2, 0, 0])), n: s.length, amt: e.amount ?? 1,
      });
    },
    lightBar: (fx, e, c, src, dst) => fx.draw('lightBar', c, src, dst, { c: e.at, len: Math.max(1, (e.length ?? 700) / 2), wid: Math.max(0.5, e.width ?? 28), a: rad(e.angle ?? 5), amt: e.amount ?? 1, col: linear(e.color ?? '#fff5e8') }),
    rush: (fx, e, c, src, dst) => fx.draw('rush', c, src, dst, { c: fx.mid(c, e.center), amt: Math.min(0.95, e.amount), spin: rad(e.spin ?? 0), split: e.split ?? 0.14 }),
    splatter: (fx, e, c, src, dst) => fx.draw('splatter', c, src, dst, { seed: e.seed ?? 0, dens: e.density ?? 0.5, amt: e.amount ?? 1, dry: e.kind === 'dry', col: linear(e.color ?? '#ffffff') }),
    crack: (fx, e, c, src, dst) => fx.draw('crack', c, src, dst, { c: fx.mid(c, e.center), amt: e.amount ?? 1, seed: e.seed ?? 0 }),
  },
};

function vec4s(a: number[][]) { return a.map((v) => new THREE.Vector4(v[0], v[1], v[2], v[3])); }
