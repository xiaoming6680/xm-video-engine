// 图层效果 · 模糊：blur、directionalBlur、radialBlur。参数见 ../effects.ts 开头。gauss 和 line 两个着色器由 run.ts 的
// gauss() / streak() 使用，别的效果（发光、投影、羽化）也靠它们。
import { rad, type Family } from './core';

const glsl = {
  // gaussian along `dir` (uv per tap), n taps each side, sigma in taps
  gauss: `uniform vec2 dir; uniform int n; uniform float sig;
    void main() {
      vec4 s = samp(vUv); float ws = 1.0;
      for (int i = 1; i <= 64; i++) { if (i > n) break; float w = exp(-0.5 * float(i * i) / (sig * sig));
        s += w * (samp(vUv + dir * float(i)) + samp(vUv - dir * float(i))); ws += 2.0 * w; }
      fragColor = s / ws;
    }`,
  // box along the segment a..b (uv offsets)
  line: `uniform vec2 a; uniform vec2 b; uniform int n;
    void main() {
      vec4 s = vec4(0.0);
      for (int i = 0; i < 64; i++) { if (i >= n) break; s += samp(vUv + mix(a, b, (float(i) + 0.5) / float(n))); }
      fragColor = s / float(n);
    }`,
  // zoom: scale about c by exp(k·u), u across [-0.5, 0.5]; spin: rotate about c by ang·u (in px, aspect-correct)
  radial: `uniform vec2 c; uniform float k; uniform int n; uniform int spin;
    void main() {
      vec4 s = vec4(0.0);
      vec2 d = (vUv - c) * size;
      for (int i = 0; i < 64; i++) { if (i >= n) break; float u = (float(i) + 0.5) / float(n) - 0.5;
        vec2 q;
        if (spin == 1) { float a = k * u, cs = cos(a), sn = sin(a); q = vec2(cs * d.x - sn * d.y, sn * d.x + cs * d.y); }
        else q = d * exp(k * u);
        s += samp(c + q / size); }
      fragColor = s / float(n);
    }`,
};

export const blur: Family<'blur' | 'directionalBlur' | 'radialBlur'> = {
  glsl,
  run: {
    blur: (fx, e, c, src, dst) => fx.gauss(c, src, dst, Math.max(0, e.radius) * c.pxs, e.axis),
    directionalBlur(fx, e, c, src, dst) {
      const a = rad(e.angle ?? 0), L = Math.abs(e.length) * c.pxs, ux = Math.cos(a), uy = Math.sin(a);
      // a sample at +d shows the content that sits d away: 'back' trails behind the motion (content smeared opposite angle)
      const lo = e.side === 'back' ? 0 : -L / 2, hi = e.side === 'back' ? L : L / 2;
      fx.streak(c, src, dst, [ux * lo, uy * lo], [ux * hi, uy * hi]);
    },
    radialBlur(fx, e, c, src, dst) {
      const spin = e.kind === 'spin';
      const lw = c.W / c.pxs, lh = c.H / c.pxs, cx = (e.center?.[0] ?? lw / 2) / lw, cy = 1 - (e.center?.[1] ?? lh / 2) / lh;
      let k = spin ? rad(e.amount) : -Math.log(Math.max(1e-3, 1 - Math.min(0.999, Math.abs(e.amount))));
      // the farthest pixel's arc, to pick the tap count
      const far = Math.hypot(Math.max(cx, 1 - cx) * c.W, Math.max(cy, 1 - cy) * c.H);
      const passes: [number, number][] = [];
      for (let i = 0; i < 3; i++) {
        const arc = spin ? Math.abs(k) * far : Math.abs(Math.expm1(Math.abs(k))) * far;
        if (arc < 0.5) break;
        const n = Math.max(2, Math.min(48, Math.ceil(arc)));
        passes.push([k, n]);
        k /= n;
        if (arc / n <= 1) break;
      }
      if (!passes.length) return fx.draw('copy', c, src, dst);
      fx.chain(c, src, dst, passes.length, (i, s, d) => fx.draw('radial', c, s, d, { c: [cx, cy], k: passes[i]![0], n: passes[i]![1], spin: spin ? 1 : 0 }));
    },
  },
};
