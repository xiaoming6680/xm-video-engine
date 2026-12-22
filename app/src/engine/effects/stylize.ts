// 图层效果 · 风格化：mosaic、wash、glow、halftone、noise，和自己写着色器的 custom。参数见 ../effects.ts 开头。
// bright（取出亮的部分）、addTex（加回去）light.ts 的 lightRays 也用。
import * as THREE from 'three';
import { srgb } from '../color';
import { clamp01, flat, rad, type Family, type Value } from './core';

const glsl = {
  mosaic: `uniform vec2 cell;
    void main() { vec2 p = fragLP(), q = (floor(p / cell) + 0.5) * cell;
      fragColor = samp(vec2(q.x, size.y / pxs - q.y) * pxs / size); }`,
  // 一块软边的单色从 dir 的起点那边推过来（at = 盖住多少），边是一条缓缓的弯；没盖到的地方原样留着
  wash: `uniform vec3 col; uniform vec2 dir; uniform float at, fth, wave, wid, amt; uniform int md;
    void main() { vec4 x = samp(vUv), R = rectLP(); vec2 p = fragLP() - R.xy - R.zw * 0.5;
      float E = abs(dir.x) * R.z * 0.5 + abs(dir.y) * R.w * 0.5, s = dot(p, dir) + E + wave * sin(dot(p, vec2(-dir.y, dir.x)) / max(R.w, 1.0) * 5.0);
      float e = mix(-fth - wave, 2.0 * E + fth + wave, at), m = (1.0 - smoothstep(e - fth, e + fth, s)) * amt;
      if (wid > 0.0) m *= smoothstep(e - wid - fth, e - wid + fth, s);
      if (m <= 0.0) { fragColor = x; return; }
      vec3 d = disp(x);
      fragColor = fromDisp(mix(d, md == 0 ? abs(d - col) : 1.0 - (1.0 - d) * (1.0 - col), m), x.a); }`,
  // glow: the bright part, premultiplied (blurred and added back by the caller's passes)
  bright: `uniform float th; uniform vec3 tintc; uniform bool useTint;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = vec4(0.0); return; }
      float l = lumD(disp(c)), m = smoothstep(th - 0.1, th + 0.1, l);
      vec3 rgb = useTint ? toLinear(tintc) * max(max(c.r, c.g), c.b) : c.rgb;
      fragColor = vec4(rgb * m, 0.0); }`,
  // a + b·k (b's alpha too, so the glow shows over transparent parts)
  addTex: `uniform sampler2D b; uniform float k; uniform bool alphaFromRgb;
    void main() { vec4 x = samp(vUv), y = texture(b, vUv) * k;
      float ya = alphaFromRgb ? clamp(max(max(y.r, y.g), y.b), 0.0, 1.0) : y.a;
      fragColor = vec4(x.rgb + y.rgb, max(x.a, min(1.0, x.a + ya))); }`,
  // weighted sum of up to four textures (deep glow's levels)
  sum4: `uniform sampler2D t2, t3, t4; uniform vec4 w;
    void main() { fragColor = samp(vUv) * w.x + texture(t2, vUv) * w.y + texture(t3, vUv) * w.z + texture(t4, vUv) * w.w; }`,
  halftone: `uniform float cellS, ang; uniform vec3 ink; uniform bool useInk; uniform vec3 paper; uniform bool usePaper; uniform int line;
    void main() {
      vec2 p = fragLP(); float cs = cos(ang), sn = sin(ang);
      mat2 R = mat2(cs, sn, -sn, cs), Ri = mat2(cs, -sn, sn, cs);
      vec2 q = Ri * p, cc = (floor(q / cellS) + 0.5) * cellS, cp = R * cc;
      vec4 c = samp(vec2(cp.x, size.y / pxs - cp.y) * pxs / size), here = samp(vUv);
      float dark = 1.0 - lumD(disp(c));
      float cov;
      if (line == 1) { float w = dark * cellS * 0.5, d = abs(q.y - cc.y); cov = clamp((w - d) * pxs + 0.5, 0.0, 1.0); }
      else { float r = sqrt(dark) * cellS * 0.7071, d = length(q - cc); cov = clamp((r - d) * pxs + 0.5, 0.0, 1.0); }
      cov *= c.a > 1e-5 ? 1.0 : 0.0;
      vec3 inkD = useInk ? ink : disp(c);
      if (usePaper) fragColor = fromDisp(mix(paper, inkD, cov), here.a);
      else { float a = cov * here.a; fragColor = vec4(toLinear(inkD) * a, a); }
    }`,
  noise: `uniform float amount, seed, grain; uniform bool mono;
    void main() { vec4 c = samp(vUv); if (c.a <= 1e-5) { fragColor = c; return; }
      vec2 g = floor(fragLP() / grain);
      vec3 n = mono ? vec3(hash13(vec3(g, seed))) : hash33(vec3(g, seed));
      fragColor = fromDisp(disp(c) + (n - 0.5) * amount, c.a); }`,
};

export const stylize: Family<'mosaic' | 'wash' | 'glow' | 'halftone' | 'noise' | 'custom'> = {
  glsl,
  run: {
    mosaic(fx, e, c, src, dst) {
      const [w, h] = typeof e.size === 'number' ? [e.size, e.size] : e.size;
      fx.draw('mosaic', c, src, dst, { cell: [Math.max(0.5, w), Math.max(0.5, h)] });
    },
    wash(fx, e, c, src, dst) {
      const a = rad(e.angle ?? 0);
      fx.draw('wash', c, src, dst, {
        col: srgb(e.color), dir: [Math.cos(a), Math.sin(a)], at: clamp01(e.at ?? 0.5), fth: Math.max(1, e.feather ?? 75), wave: Math.max(0, e.wave ?? 50), wid: Math.max(0, e.width ?? 0),
        amt: clamp01(e.amount ?? 1), md: e.mode === 'screen' ? 1 : 0,
      });
    },
    glow(fx, e, c, src, dst) {
      const t1 = fx.acquire(c.W, c.H, c.pxs), t2 = fx.acquire(c.W, c.H, c.pxs), f = flat(c), R = (e.radius ?? 20) * c.pxs;
      fx.draw('bright', c, src, t1, { th: e.threshold ?? 0.6, useTint: !!e.color, tintc: e.color ? srgb(e.color) : [1, 1, 1] });
      if (e.deep) {
        // a tight core plus ever wider, dimmer levels: the long falloff of a real bloom (Deep Glow)
        const lv = [0.125, 0.25, 0.5, 1].map((k) => { const t = fx.acquire(c.W, c.H, c.pxs); fx.gauss(f, t1.texture, t, R * k); return t; });
        fx.draw('sum4', f, lv[0]!.texture, t2, { t2: lv[1]!.texture, t3: lv[2]!.texture, t4: lv[3]!.texture, w: [0.5, 0.35, 0.25, 0.18] });
        lv.forEach((t) => fx.release(t));
      } else fx.gauss(f, t1.texture, t2, R);
      fx.draw('addTex', c, src, dst, { b: t2.texture, k: e.intensity ?? 1, alphaFromRgb: true });
      fx.release(t1); fx.release(t2);
    },
    halftone: (fx, e, c, src, dst) => fx.draw('halftone', c, src, dst, {
      cellS: Math.max(1, e.size ?? 8), ang: rad(e.angle ?? 45), line: e.shape === 'line' ? 1 : 0,
      useInk: !!e.ink, ink: srgb(e.ink ?? '#000'), usePaper: !!e.paper, paper: srgb(e.paper ?? '#fff'),
    }),
    noise: (fx, e, c, src, dst) => fx.draw('noise', c, src, dst, { amount: e.amount ?? 0.1, seed: e.seed ?? 0, mono: e.mono ?? true, grain: Math.max(0.25, e.size ?? 1) }),
    custom(fx, e, c, src, dst) {
      const us = (e.uniforms ?? {}) as Record<string, Value>;
      const type = (v: Value) => (v instanceof THREE.Texture ? 'sampler2D' : typeof v === 'number' ? 'float' : `vec${(v as readonly number[]).length}`);
      const decl = Object.entries(us).map(([k, v]) => `uniform ${type(v)} ${k};`).join('\n');
      fx.draw(`custom:${decl}\n${e.frag}`, c, src, dst, us, `${decl}\n${e.frag}\nvoid main() { fragColor = effect(vUv, fragLP()); }`);
    },
  },
};
