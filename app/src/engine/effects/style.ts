// 图层效果 · 图层样式和抠像（按 alpha 算）：dropShadow、stroke、innerShadow、innerGlow、outerGlow、bevel、gradientOverlay、chromaKey、lumaKey、
// matteChoke。参数见 ../effects.ts 开头。
import type * as THREE from 'three';
import { srgb } from '../color';
import { RAMP, clamp01, flat, rad, rampOf, type Family, type RunCtx } from './core';
import type { Fx } from './run';

const glsl = {
  // the shadow's alpha: src alpha at p − offset
  shadowA: `uniform vec2 off; void main() { fragColor = vec4(0.0, 0.0, 0.0, samp(vUv - duv(off)).a); }`,
  // shadow (alpha in b) under src
  shadowOver: `uniform sampler2D b; uniform vec3 col; uniform float opac; uniform bool only;
    void main() { vec4 x = samp(vUv); float a = clamp(texture(b, vUv).a, 0.0, 1.0) * opac;
      vec4 sh = vec4(toLinear(col) * a, a);
      fragColor = only ? sh : x + sh * (1.0 - x.a); }`,
  // stroke along the alpha: dilate by rOut, erode by rIn (physical px), ring samples
  stroke: `uniform float rOut, rIn; uniform vec3 col; uniform float opac;
    float ringMax(float R, bool mx) {
      float a = samp(vUv).a, best = a;
      if (R <= 0.0) return a;
      int rings = int(min(ceil(R), 16.0));
      for (int k = 1; k <= 16; k++) { if (k > rings) break;
        float r = R * float(k) / float(rings);
        int m = int(min(8.0 + 4.0 * float(k), 40.0));
        for (int j = 0; j < 40; j++) { if (j >= m) break;
          float t = 6.2831853 * (float(j) + 0.5 * float(k)) / float(m);
          float s = samp(vUv + vec2(cos(t), sin(t)) * r / size).a;
          best = mx ? max(best, s) : min(best, s); } }
      return best;
    }
    void main() { vec4 x = samp(vUv);
      float dil = ringMax(rOut, true), ero = rIn > 0.0 ? ringMax(rIn, false) : x.a;
      float m = clamp(dil - ero, 0.0, 1.0) * opac;
      fragColor = vec4(toLinear(col) * m, m) + x * (1.0 - m); }`,
  // b's alpha: the source alpha moved by the offset (and softened); what it does not cover inside the layer is shadow
  innerOver: `uniform sampler2D b; uniform vec3 col; uniform float opac, gain;
    void main() { vec4 x = samp(vUv); float s = clamp(texture(b, vUv).a, 0.0, 1.0);
      float k = clamp((1.0 - s) * gain, 0.0, 1.0) * opac;
      fragColor = vec4(x.rgb * (1.0 - k) + toLinear(col) * x.a * k, x.a); }`,
  // b's alpha: the softened source alpha; the glow sits under the layer
  outerOver: `uniform sampler2D b; uniform vec3 col; uniform float opac, spread;
    void main() { vec4 x = samp(vUv);
      float g = clamp(texture(b, vUv).a * 2.0 / max(1.0 - spread, 0.02), 0.0, 1.0) * opac;
      fragColor = x + vec4(toLinear(col) * g, g) * (1.0 - x.a); }`,
  // hgt's alpha: the softened alpha as a height field; light from L2 (a unit vector, y down) at altitude lz
  bevel: `uniform sampler2D hgt; uniform vec2 L2; uniform float lz, dep, sz, hio, sho; uniform vec3 hic, shc;
    void main() { vec4 x = samp(vUv); if (x.a <= 1e-5) { fragColor = x; return; }
      vec2 e = 1.0 / size;
      float hx = texture(hgt, vUv + vec2(e.x, 0.0)).a - texture(hgt, vUv - vec2(e.x, 0.0)).a;
      float hy = texture(hgt, vUv - vec2(0.0, e.y)).a - texture(hgt, vUv + vec2(0.0, e.y)).a;
      vec2 g = vec2(hx, hy) * 0.5 * pxs * sz * dep;
      vec3 n = normalize(vec3(-g, 1.0)), L = vec3(L2 * cos(lz), sin(lz));
      float s = dot(n, L) - sin(lz);
      float hk = clamp(s * 2.0, 0.0, 1.0) * hio, sk = clamp(-s * 2.0, 0.0, 1.0) * sho;
      vec3 rgb = x.rgb * (1.0 - hk) + toLinear(hic) * x.a * hk;
      fragColor = vec4(rgb * (1.0 - sk) + toLinear(shc) * x.a * sk, x.a); }`,
  gradientOverlay: `${RAMP} uniform float opac, sc; uniform vec2 dir; uniform bool radial; uniform int md;
    void main() { vec4 x = samp(vUv); if (x.a <= 1e-5) { fragColor = x; return; }
      vec4 R = rectLP(); vec2 p = fragLP() - R.xy - R.zw * 0.5; float t;
      if (radial) t = length(p) / (0.5 * length(R.zw) * sc);
      else { float E = abs(dir.x) * R.z * 0.5 + abs(dir.y) * R.w * 0.5; t = dot(p, dir) / (E * sc) * 0.5 + 0.5; }
      vec3 g = ramp(clamp(t, 0.0, 1.0)), d = disp(x), o = g;
      if (md == 1) o = d * g; else if (md == 2) o = 1.0 - (1.0 - d) * (1.0 - g);
      else if (md == 3) o = mix(2.0 * d * g, 1.0 - 2.0 * (1.0 - d) * (1.0 - g), step(0.5, d));
      fragColor = fromDisp(mix(d, o, opac), x.a); }`,
  // distance from the key colour in the chroma plane, relative to the key's own chroma; despill pulls the key's main
  // channel down to the mean of the other two (Keylight's average)
  chromaKey: `uniform vec3 key; uniform float tol, sft, desp, cb, cw; uniform int kch;
    vec2 cbcr(vec3 c) { float y = lumD(c); return vec2(c.b - y, c.r - y); }
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      vec3 d = disp(c);
      float ks = max(length(cbcr(key)), 0.05), dist = length(cbcr(d) - cbcr(key)) / ks;
      float m = smoothstep(tol, tol + max(sft, 1e-3), dist);
      m = clamp((m - cb) / max(cw - cb, 1e-3), 0.0, 1.0);
      if (kch == 0) d.r = mix(d.r, min(d.r, (d.g + d.b) * 0.5), desp);
      else if (kch == 1) d.g = mix(d.g, min(d.g, (d.r + d.b) * 0.5), desp);
      else d.b = mix(d.b, min(d.b, (d.r + d.g) * 0.5), desp);
      fragColor = fromDisp(d, c.a * m); }`,
  lumaKey: `uniform float lv, sft; uniform bool inv;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      float a = sft > 0.0 ? smoothstep(lv - sft * 0.5, lv + sft * 0.5, lumD(disp(c))) : step(lv, lumD(disp(c)));
      fragColor = c * (inv ? 1.0 - a : a); }`,
  // b: the source softened; its alpha re-thresholded moves the edge (above 0.5 inward, below outward)
  choke: `uniform sampler2D b; uniform float lv, w;
    void main() { vec4 x = samp(vUv), bl = texture(b, vUv);
      float a = smoothstep(lv - w, lv + w, bl.a);
      vec3 col = x.a > 1e-3 ? x.rgb / x.a : bl.a > 1e-4 ? bl.rgb / bl.a : vec3(0.0);
      fragColor = vec4(col * a, a); }`,
};

/** 把一张中间图画进借来的渲染目标，交给 use 用完就还。 */
function scratch(fx: Fx, c: RunCtx, fill: (t: THREE.WebGLRenderTarget) => void, use: (tex: THREE.Texture) => void) {
  const t = fx.acquire(c.W, c.H, c.pxs);
  fill(t);
  use(t.texture);
  fx.release(t);
}
/** 影子：alpha 挪开 offset，再按 softness 糊。 */
function shadow(fx: Fx, c: RunCtx, src: THREE.Texture, offset: readonly number[], softness: number, use: (tex: THREE.Texture) => void) {
  scratch(fx, c, (t) => fx.draw('shadowA', c, src, t, { off: offset }), (sharp) => {
    if (softness > 0) scratch(fx, c, (t) => fx.gauss(flat(c), sharp, t, softness * c.pxs), use);
    else use(sharp);
  });
}
/** alpha 按发光大小糊开：内外发光、斜面的高度都从它来。 */
const halo = (fx: Fx, c: RunCtx, src: THREE.Texture, size: number, use: (tex: THREE.Texture) => void) =>
  scratch(fx, c, (t) => fx.gauss(c, src, t, Math.max(0.5, size / 2) * c.pxs), use);

export const style: Family<'dropShadow' | 'stroke' | 'innerShadow' | 'innerGlow' | 'outerGlow' | 'bevel' | 'gradientOverlay' | 'chromaKey' | 'lumaKey' | 'matteChoke'> = {
  glsl,
  run: {
    dropShadow: (fx, e, c, src, dst) => shadow(fx, c, src, e.offset ?? [6, 6], e.softness ?? 0, (b) =>
      fx.draw('shadowOver', c, src, dst, { b, col: srgb(e.color ?? '#000'), opac: e.opacity ?? 1, only: !!e.only })),
    stroke(fx, e, c, src, dst) {
      const w = Math.max(0, e.width ?? 4) * c.pxs, pos = e.position ?? 'outside';
      const rOut = pos === 'outside' ? w : pos === 'center' ? w / 2 : 0, rIn = pos === 'inside' ? w : pos === 'center' ? w / 2 : 0;
      fx.draw('stroke', c, src, dst, { rOut, rIn, col: srgb(e.color), opac: e.opacity ?? 1 });
    },
    innerShadow: (fx, e, c, src, dst) => shadow(fx, c, src, e.offset ?? [6, 6], e.softness ?? 0, (b) =>
      fx.draw('innerOver', c, src, dst, { b, col: srgb(e.color ?? '#000'), opac: e.opacity ?? 0.75, gain: 1 })),
    innerGlow: (fx, e, c, src, dst) => halo(fx, c, src, e.size ?? 10, (b) =>
      fx.draw('innerOver', c, src, dst, { b, col: srgb(e.color ?? '#fff'), opac: e.opacity ?? 0.75, gain: 2 })),
    outerGlow: (fx, e, c, src, dst) => halo(fx, c, src, e.size ?? 20, (b) =>
      fx.draw('outerOver', c, src, dst, { b, col: srgb(e.color ?? '#fff'), opac: e.opacity ?? 0.75, spread: Math.max(0, Math.min(0.98, e.spread ?? 0)) })),
    bevel: (fx, e, c, src, dst) => halo(fx, c, src, e.size ?? 10, (hgt) => {
      const L = rad(e.light ?? -135);
      fx.draw('bevel', c, src, dst, {
        hgt, L2: [Math.cos(L), Math.sin(L)], lz: rad(Math.max(0, Math.min(89, e.altitude ?? 30))), dep: e.depth ?? 1, sz: Math.max(0.5, e.size ?? 10),
        hic: srgb(e.highlight ?? '#fff'), hio: e.highlightOpacity ?? 0.75, shc: srgb(e.shadow ?? '#000'), sho: e.shadowOpacity ?? 0.75,
      });
    }),
    gradientOverlay(fx, e, c, src, dst) {
      const a = rad(e.angle ?? 90);
      fx.draw('gradientOverlay', c, src, dst, {
        ...rampOf(e.stops), opac: e.opacity ?? 1, sc: Math.max(1e-3, e.scale ?? 1), dir: [Math.cos(a), Math.sin(a)], radial: e.kind === 'radial',
        md: { normal: 0, multiply: 1, screen: 2, overlay: 3 }[e.mode ?? 'normal'],
      });
    },
    chromaKey(fx, e, c, src, dst) {
      const key = srgb(e.color ?? '#00b140'), kch = key[0] >= key[1] && key[0] >= key[2] ? 0 : key[1] >= key[2] ? 1 : 2;
      fx.draw('chromaKey', c, src, dst, { key, kch, tol: Math.max(0, e.tolerance ?? 0.3), sft: Math.max(0, e.soft ?? 0.2), desp: clamp01(e.despill ?? 1), cb: e.clipBlack ?? 0, cw: e.clipWhite ?? 1 });
    },
    lumaKey: (fx, e, c, src, dst) => fx.draw('lumaKey', c, src, dst, { lv: e.level ?? 0.1, sft: Math.max(0, e.soft ?? 0.1), inv: !!e.invert }),
    matteChoke(fx, e, c, src, dst) {
      const amt = e.amount, soft = Math.max(0, e.soft ?? 0);
      if (Math.abs(amt) < 1e-3 && soft <= 0) return fx.draw('copy', c, src, dst);
      const sigma = Math.max(Math.abs(amt), soft, 0.5);
      scratch(fx, c, (t) => fx.gauss(c, src, t, sigma * c.pxs), (b) =>
        fx.draw('choke', c, src, dst, { b, lv: amt > 1e-3 ? 0.8413 : amt < -1e-3 ? 0.1587 : 0.5, w: Math.min(0.5, Math.max(0.01, soft / (2.5 * sigma))) }));
    },
  },
};
