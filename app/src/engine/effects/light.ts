// 图层效果 · 光（叠加的光，透明处也会亮）：lightRays、lensFlare、lightLeak。参数见 ../effects.ts 开头。
import type * as THREE from 'three';
import { linear, srgb } from '../color';
import { RAMP, flat, rad, rampOf, type Family } from './core';

const glsl = {
  // rays: each pixel averages the way back toward c (uv), nearer samples weigh more
  rays: `uniform vec2 c; uniform float len; uniform int n;
    void main() { vec2 d = vUv - c; vec4 s = vec4(0.0); float ws = 0.0;
      for (int i = 0; i < 64; i++) { if (i >= n) break; float u = (float(i) + 0.5) / float(n), w = 1.0 - u;
        s += w * samp(c + d * (1.0 - len * u)); ws += w; }
      fragColor = s / ws; }`,
  // a flare: core and halo at the source, star rays, an anamorphic streak, a chromatic ring, ghosts along the line
  // from the source through the centre. Sizes are fractions of D (the content diagonal × size). Added as light.
  lensFlare: `uniform vec2 sp, cc; uniform float br, sz, stk, ghs; uniform int nr; uniform vec3 col;
    const float GF[6] = float[6](0.45, 0.72, 1.18, 1.42, 1.7, 2.15);
    const float GR[6] = float[6](0.020, 0.045, 0.012, 0.075, 0.03, 0.11);
    const vec3 GC[6] = vec3[6](vec3(1.0, 0.55, 0.25), vec3(0.35, 1.0, 0.55), vec3(0.6, 0.45, 1.0), vec3(1.0, 0.8, 0.4), vec3(0.4, 0.75, 1.0), vec3(1.0, 0.45, 0.6));
    void main() { vec4 x = samp(vUv), R = rectLP(); float D = length(R.zw) * sz;
      vec2 p = fragLP(), d = p - sp; float r = length(d) / D;
      vec3 f = col * (exp(-r * 60.0) * 1.6 + exp(-r * 10.0) * 0.28);
      if (nr > 0) { float a = atan(d.y, d.x); f += col * pow(abs(cos(a * float(nr) * 0.5)), 90.0) * exp(-r * 5.0) * 0.55; }
      f += vec3(0.55, 0.75, 1.0) * stk * exp(-abs(d.y) / (D * 0.0025)) * exp(-abs(d.x) / (D * 0.35)) * 0.7;
      float rr = r - 0.28;
      f += vec3(exp(-pow((rr + 0.01) / 0.014, 2.0)), exp(-pow(rr / 0.014, 2.0)), exp(-pow((rr - 0.01) / 0.014, 2.0))) * 0.07 * ghs;
      vec2 ax = cc - sp;
      for (int k = 0; k < 6; k++) { float gr = length(p - sp - ax * GF[k]) / D, rad = GR[k];
        f += GC[k] * smoothstep(rad, rad * 0.8, gr) * (0.35 + 0.65 * smoothstep(0.0, rad, gr)) * 0.07 * ghs; }
      f *= br;
      fragColor = vec4(x.rgb + f, max(x.a, clamp(max(max(f.r, f.g), f.b), 0.0, 1.0))); }`,
  // big soft colour blobs from one side, screened over the layer (and laid over its transparent parts as light)
  lightLeak: `${RAMP} uniform float amt, evo, seed, scl; uniform vec2 dir;
    void main() { vec4 x = samp(vUv), R = rectLP(); vec2 q = (fragLP() - R.xy - R.zw * 0.5) / (length(R.zw) * scl);
      vec2 w = vec2(fbm(vec3(q * 0.9 + seed * 7.1, evo * 0.3), 2), fbm(vec3(q * 0.9 + 19.3 + seed * 3.7, evo * 0.3), 2));
      float n = clamp(fbm(vec3(q * 0.8 + w * 0.5, evo * 0.2 + seed), 2) * 1.1 + 0.5, 0.0, 1.0);
      float side = smoothstep(-0.7, 0.5, dot(q, dir) * 2.0 + (n - 0.5) * 0.8);
      float k = smoothstep(0.12, 0.62, n) * side * amt;
      vec3 g = ramp(clamp(n * 1.3 - 0.15, 0.0, 1.0)), d = disp(x);
      vec4 o = fromDisp(1.0 - (1.0 - d) * (1.0 - g * k), x.a);
      float la = clamp(k * max(max(g.r, g.g), g.b), 0.0, 1.0) * (1.0 - x.a);
      fragColor = vec4(o.rgb + toLinear(g) * k * (1.0 - x.a), x.a + la); }`,
};

export const light: Family<'lightRays' | 'lensFlare' | 'lightLeak'> = {
  glsl,
  run: {
    lightRays(fx, e, c, src, dst) {
      const L = Math.min(0.9, Math.max(0, e.length ?? 0.3));
      if (L <= 0 || (e.intensity ?? 1) <= 0) return fx.draw('copy', c, src, dst);
      const f = flat(c), [cx, cy] = fx.mid(c, e.center), cu = (cx * c.pxs) / c.W, cv = 1 - (cy * c.pxs) / c.H;
      const far = Math.hypot(Math.max(cu, 1 - cu) * c.W, Math.max(cv, 1 - cv) * c.H);
      const t1 = fx.acquire(c.W, c.H, c.pxs), t2 = fx.acquire(c.W, c.H, c.pxs), t3 = fx.acquire(c.W, c.H, c.pxs);
      let srcR: THREE.Texture = src;
      if ((e.threshold ?? 0) > 0 || e.color) {
        fx.draw('bright', c, src, t1, { th: e.threshold ?? 0, useTint: !!e.color, tintc: e.color ? srgb(e.color) : [1, 1, 1] });
        srcR = t1.texture;
      }
      const n = Math.max(2, Math.min(64, Math.ceil(L * far)));
      fx.draw('rays', srcR === src ? c : f, srcR, t2, { c: [cu, cv], len: L, n });
      // smooth the gaps between the taps (a small zoom blur, one tap step wide)
      const stepK = L / n;
      if (stepK * far > 1) fx.apply({ type: 'radialBlur', kind: 'zoom', amount: 1 - Math.exp(-stepK), center: [cx, cy] }, f, t2.texture, t3);
      else fx.draw('copy', f, t2.texture, t3);
      fx.draw('addTex', c, src, dst, { b: t3.texture, k: e.intensity ?? 1, alphaFromRgb: true });
      fx.release(t1); fx.release(t2); fx.release(t3);
    },
    lensFlare: (fx, e, c, src, dst) => fx.draw('lensFlare', c, src, dst, {
      sp: e.position, cc: fx.mid(c, e.center), br: e.brightness ?? 1, sz: Math.max(0.05, e.size ?? 1), stk: e.streak ?? 0.5, ghs: e.ghosts ?? 1,
      nr: Math.max(0, Math.round(e.rays ?? 6)), col: linear(e.color ?? '#ffd8a8'),
    }),
    lightLeak(fx, e, c, src, dst) {
      const a = rad(e.angle ?? -30);
      fx.draw('lightLeak', c, src, dst, { ...rampOf(e.colors ?? ['#ff5a1f', '#ff2d6f', '#ffd27a']), amt: e.amount ?? 1, evo: e.evolution ?? 0, seed: e.seed ?? 0, scl: Math.max(0.05, e.size ?? 1), dir: [Math.cos(a), Math.sin(a)] });
    },
  },
};
