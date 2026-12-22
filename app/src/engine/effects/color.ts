// 图层效果 · 颜色和调色（都在显示空间算，只有 exposure、desaturate 在线性空间）：gradientMap、fill、levels、hueSat、invert、threshold、posterize、
// exposure、overexpose、desaturate、curves、colorBalance、brightnessContrast、leaveColor。参数见 ../effects.ts 开头。
import * as THREE from 'three';
import { linear, srgb } from '../color';
import type { Curve } from '../effects';
import { RAMP, clamp01, rampOf, type Family } from './core';

const glsl = {
  gradientMap: `${RAMP} uniform float amount;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      vec3 d = disp(c); fragColor = fromDisp(mix(d, ramp(lumD(d)), amount), c.a); }`,
  fill: `uniform vec3 col; uniform float amount;
    void main() { vec4 c = samp(vUv); fragColor = vec4(mix(c.rgb, toLinear(col) * c.a, amount), c.a); }`,
  levels: `uniform float ib, iw, gm, ob, ow;
    void main() {
      vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      vec3 v = clamp((disp(c) - ib) / max(iw - ib, 1e-5), 0.0, 1.0);
      fragColor = fromDisp(mix(vec3(ob), vec3(ow), pow(v, vec3(1.0 / max(gm, 1e-3)))), c.a);
    }`,
  hueSat: `uniform float hue, hsSat, lig;   // (not 'sat': GLSL_COMMON has a sat() function)
    void main() {
      vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      vec3 h = rgb2hsl(disp(c));
      h.x = fract(h.x + hue / 360.0); h.y = clamp(h.y * (1.0 + hsSat), 0.0, 1.0);
      vec3 r = hsl2rgb(h);
      r = lig >= 0.0 ? mix(r, vec3(1.0), lig) : r * (1.0 + lig);
      fragColor = fromDisp(r, c.a);
    }`,
  invert: `uniform float amount;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; } vec3 d = disp(c); fragColor = fromDisp(mix(d, 1.0 - d, amount), c.a); }`,
  threshold: `uniform float level, soft;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      float l = lumD(disp(c)), v = soft > 0.0 ? smoothstep(level - soft * 0.5, level + soft * 0.5, l) : step(level, l);
      fragColor = fromDisp(vec3(v), c.a); }`,
  posterize: `uniform float levels;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      float n = max(levels, 2.0) - 1.0; fragColor = fromDisp(floor(disp(c) * n + 0.5) / n, c.a); }`,
  exposure: `uniform float k; void main() { vec4 c = samp(vUv); fragColor = vec4(c.rgb * k, c.a); }`,
  overexpose: `uniform float amount;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      vec3 d = disp(c); fragColor = fromDisp(mix(d, 1.0 - (1.0 - d) * (1.0 - min(d * 1.12, 1.0)), amount), c.a);
      fragColor.rgb *= max(unpm(c), 1.0); }`,
  desaturate: `uniform float amount; uniform vec3 tint; void main() { vec4 c = samp(vUv); fragColor = vec4(mix(c.rgb, luma(c.rgb) * tint, amount), c.a); }`,
  // lut: 256 x 1, r g b curves (the master rgb curve already folded in) and alpha, read with a manual lerp
  curves: `uniform sampler2D lut; uniform bool hdr;
    vec4 lk(float x) { float f = clamp(x, 0.0, 1.0) * 255.0; int i = int(floor(f));
      return mix(texelFetch(lut, ivec2(i, 0), 0), texelFetch(lut, ivec2(min(i + 1, 255), 0), 0), f - float(i)); }
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      vec3 d = disp(c); fragColor = fromDisp(vec3(lk(d.r).r, lk(d.g).g, lk(d.b).b), clamp(lk(c.a).a, 0.0, 1.0));
      if (hdr) fragColor.rgb *= max(unpm(c), 1.0); }`,
  colorBalance: `uniform vec3 sh, md, hl; uniform bool pl;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      vec3 d = disp(c); float l = lumD(d);
      float ws = 1.0 - smoothstep(0.0, 0.6, l), wh = smoothstep(0.4, 1.0, l), wm = max(0.0, 1.0 - ws - wh);
      vec3 o = d + (sh * ws + md * wm + hl * wh) * 0.5;
      if (pl) o += l - lumD(clamp(o, 0.0, 1.0));
      fragColor = fromDisp(o, c.a); }`,
  brightnessContrast: `uniform float br, ct;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      float k = ct >= 0.0 ? 1.0 / max(1.0 - ct, 0.01) : 1.0 + ct;
      fragColor = fromDisp((disp(c) + br - 0.5) * k + 0.5, c.a); }`,
  leaveColor: `uniform vec3 tgt; uniform float tol, sft, amt;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      vec3 d = disp(c), h = rgb2hsl(d), th = rgb2hsl(tgt);
      float dh = abs(h.x - th.x); dh = min(dh, 1.0 - dh);
      float keep = (1.0 - smoothstep(tol, tol + max(sft, 1e-3), dh)) * smoothstep(0.04, 0.15, h.y);
      fragColor = fromDisp(mix(d, vec3(lumD(d)), amt * (1.0 - keep)), c.a); }`,
};

/** A curve sampled at n points over 0–1: monotone cubic through the points (no overshoot), the ends [0, 0] / [1, 1] unless given. */
export function curveTable(pts: Curve | undefined, n = 256): Float32Array {
  const p: [number, number][] = [];
  for (const [x, y] of [...(pts ?? [])].sort((a, b) => a[0] - b[0])) {
    const cx = Math.min(1, Math.max(0, x));
    if (p.length && Math.abs(p[p.length - 1]![0] - cx) < 1e-6) p[p.length - 1] = [cx, y]; else p.push([cx, y]);
  }
  if (!p.length || p[0]![0] > 1e-6) p.unshift([0, 0]);
  if (p[p.length - 1]![0] < 1 - 1e-6) p.push([1, 1]);
  const k = p.length, dx: number[] = [], sl: number[] = [];
  for (let i = 0; i < k - 1; i++) { dx.push(p[i + 1]![0] - p[i]![0]); sl.push((p[i + 1]![1] - p[i]![1]) / dx[i]!); }
  // Fritsch–Carlson tangents
  const m = new Array<number>(k);
  m[0] = sl[0]!; m[k - 1] = sl[k - 2]!;
  for (let i = 1; i < k - 1; i++) m[i] = sl[i - 1]! * sl[i]! <= 0 ? 0 : (sl[i - 1]! + sl[i]!) / 2;
  for (let i = 0; i < k - 1; i++) {
    if (sl[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i]! / sl[i]!, b = m[i + 1]! / sl[i]!, h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * sl[i]!; m[i + 1] = t * b * sl[i]!; }
  }
  const out = new Float32Array(n);
  let j = 0;
  for (let s = 0; s < n; s++) {
    const x = s / (n - 1);
    while (j < k - 2 && x > p[j + 1]![0]) j++;
    const h = dx[j]!, t = (x - p[j]![0]) / h, t2 = t * t, t3 = t2 * t;
    const y = (2 * t3 - 3 * t2 + 1) * p[j]![1] + (t3 - 2 * t2 + t) * h * m[j]! + (-2 * t3 + 3 * t2) * p[j + 1]![1] + (t3 - t2) * h * m[j + 1]!;
    out[s] = Math.min(1, Math.max(0, y));
  }
  return out;
}
const lookup = (tab: Float32Array, v: number) => { const f = Math.min(1, Math.max(0, v)) * (tab.length - 1), i = Math.floor(f), j = Math.min(i + 1, tab.length - 1); return tab[i]! + (tab[j]! - tab[i]!) * (f - i); };

export const color: Family<'gradientMap' | 'fill' | 'levels' | 'hueSat' | 'invert' | 'threshold' | 'posterize' | 'exposure' | 'overexpose' | 'desaturate' | 'curves' | 'colorBalance' | 'brightnessContrast' | 'leaveColor'> = {
  glsl,
  run: {
    gradientMap: (fx, e, c, src, dst) => fx.draw('gradientMap', c, src, dst, { ...rampOf(e.stops), amount: e.amount ?? 1 }),
    fill: (fx, e, c, src, dst) => fx.draw('fill', c, src, dst, { col: srgb(e.color), amount: e.opacity ?? 1 }),
    levels: (fx, e, c, src, dst) => fx.draw('levels', c, src, dst, { ib: e.inBlack ?? 0, iw: e.inWhite ?? 1, gm: e.gamma ?? 1, ob: e.outBlack ?? 0, ow: e.outWhite ?? 1 }),
    hueSat: (fx, e, c, src, dst) => fx.draw('hueSat', c, src, dst, { hue: e.hue ?? 0, hsSat: e.saturation ?? 0, lig: e.lightness ?? 0 }),
    invert: (fx, e, c, src, dst) => fx.draw('invert', c, src, dst, { amount: e.amount ?? 1 }),
    threshold: (fx, e, c, src, dst) => fx.draw('threshold', c, src, dst, { level: e.level ?? 0.5, soft: e.soft ?? 0 }),
    posterize: (fx, e, c, src, dst) => fx.draw('posterize', c, src, dst, { levels: e.levels }),
    exposure: (fx, e, c, src, dst) => fx.draw('exposure', c, src, dst, { k: 2 ** e.stops }),
    overexpose: (fx, e, c, src, dst) => fx.draw('overexpose', c, src, dst, { amount: clamp01(e.amount ?? 1) }),
    desaturate: (fx, e, c, src, dst) => fx.draw('desaturate', c, src, dst, { amount: clamp01(e.amount ?? 1), tint: linear(e.tint ?? '#fff') }),
    curves(fx, e, c, src, dst) {
      const lut = fx.dataTex(`curves:${JSON.stringify([e.rgb, e.r, e.g, e.b, e.a])}`, () => {
        const M = curveTable(e.rgb), ch = [e.r, e.g, e.b].map((k) => curveTable(k)), A = curveTable(e.a), d = new Float32Array(256 * 4);
        for (let i = 0; i < 256; i++) { for (let k = 0; k < 3; k++) d[i * 4 + k] = lookup(M, ch[k]![i]!); d[i * 4 + 3] = A[i]!; }
        const t = new THREE.DataTexture(d, 256, 1, THREE.RGBAFormat, THREE.FloatType);
        t.minFilter = t.magFilter = THREE.NearestFilter;
        return t;
      });
      fx.draw('curves', c, src, dst, { lut, hdr: !!e.hdr });
    },
    colorBalance: (fx, e, c, src, dst) => fx.draw('colorBalance', c, src, dst, { sh: e.shadows ?? [0, 0, 0], md: e.midtones ?? [0, 0, 0], hl: e.highlights ?? [0, 0, 0], pl: !!e.preserveLuminosity }),
    brightnessContrast: (fx, e, c, src, dst) => fx.draw('brightnessContrast', c, src, dst, { br: e.brightness ?? 0, ct: Math.max(-1, Math.min(0.99, e.contrast ?? 0)) }),
    leaveColor: (fx, e, c, src, dst) => fx.draw('leaveColor', c, src, dst, { tgt: srgb(e.color), tol: Math.max(0, e.tolerance ?? 0.06), sft: Math.max(0, e.soft ?? 0.04), amt: clamp01(e.amount ?? 1) }),
  },
};
