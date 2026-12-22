// 图层效果 · 揭示和转场（completion 0 = 完整、1 = 全没了）：reveal、linearWipe、radialWipe、irisWipe、venetianBlinds、blockDissolve、
// dotDissolve、gradientWipe、pageTurn、cardWipe。参数见 ../effects.ts 开头。
import * as THREE from 'three';
import { linear, srgb } from '../color';
import type { V2 } from '../effects';
import { clamp01, isLinear, rad, type EffectOf, type Family, type RunCtx } from './core';
import type { Fx } from './run';

const glsl = {
  // arrival-time reveal: amap holds seconds per pixel of the content rect (rows top-down); dt = now − arrival
  reveal: `uniform sampler2D amap; uniform float now, soft, fw, inv, fon; uniform vec3 fcol;
    void main() { vec4 c = samp(vUv);
      vec2 q = clamp((vUv - inner.xy) / inner.zw, 0.0, 1.0);
      float dt = now - texture(amap, vec2(q.x, 1.0 - q.y)).r;
      float v = soft > 0.0 ? clamp(dt / soft, 0.0, 1.0) : (dt >= 0.0 ? 1.0 : 0.0);
      float band = 0.0;
      if (fon > 0.5 && fw > 0.0) band = inv > 0.5 ? (dt < 0.0 ? 1.0 - clamp(-dt / fw, 0.0, 1.0) : 0.0) : (dt >= 0.0 ? 1.0 - clamp(dt / fw, 0.0, 1.0) : 0.0);
      if (inv > 0.5) v = 1.0 - v;
      vec4 o = c * v;
      o.rgb = mix(o.rgb, fcol * o.a, band);
      fragColor = o; }`,
  linearWipe: `uniform float cmp, fth; uniform vec2 dir;
    void main() { vec4 x = samp(vUv), R = rectLP(); vec2 c = R.xy + R.zw * 0.5;
      float E = abs(dir.x) * R.z * 0.5 + abs(dir.y) * R.w * 0.5, s = dot(fragLP() - c, dir) + E;
      float e = mix(-fth * 0.5, 2.0 * E + fth * 0.5, cmp);
      float v = fth > 0.0 ? smoothstep(e - fth * 0.5, e + fth * 0.5, s) : step(e, s);
      fragColor = x * (cmp <= 0.0 ? 1.0 : cmp >= 1.0 ? 0.0 : v); }`,
  radialWipe: `uniform float cmp, st, fth; uniform vec2 c; uniform int dirm;
    void main() { vec4 x = samp(vUv); vec2 d = fragLP() - c; float r = length(d), a = atan(d.y, d.x);
      float rel = mod(dirm == 1 ? st - a : a - st, 6.2831853), sweep = cmp * 6.2831853;
      if (dirm == 2) { rel = min(rel, 6.2831853 - rel); sweep = cmp * 3.1415927; }
      float fa = fth / max(r, 1.0), v = fa > 0.0 ? smoothstep(sweep - fa, sweep, rel) : step(sweep, rel);
      fragColor = x * (cmp <= 0.0 ? 1.0 : cmp >= 1.0 ? 0.0 : v); }`,
  // m: the distance in the iris's own metric (circle, or a regular polygon measured to its corners)
  irisWipe: `uniform float cmp, fth, rmax, rot; uniform vec2 c; uniform int sides; uniform bool inv;
    void main() { vec4 x = samp(vUv); vec2 d = fragLP() - c; float m = length(d);
      if (sides >= 3) { float seg = 6.2831853 / float(sides), t = mod(atan(d.y, d.x) - rot, seg) - seg * 0.5; m *= cos(t) / cos(seg * 0.5); }
      float v;
      if (inv) { float R = cmp * (rmax + fth); v = fth > 0.0 ? smoothstep(R - fth, R, m) : step(R, m); }
      else { float R = (1.0 - cmp) * (rmax + fth); v = fth > 0.0 ? 1.0 - smoothstep(R - fth, R, m) : step(m, R); }
      fragColor = x * (cmp <= 0.0 ? 1.0 : cmp >= 1.0 ? 0.0 : v); }`,
  venetianBlinds: `uniform float cmp, wid, fth; uniform vec2 dir;
    void main() { vec4 x = samp(vUv), R = rectLP();
      float s = mod(dot(fragLP() - R.xy - R.zw * 0.5, dir), wid), e = mix(-fth * 0.5, wid + fth * 0.5, cmp);
      float v = fth > 0.0 ? smoothstep(e - fth * 0.5, e + fth * 0.5, s) : step(e, s);
      fragColor = x * (cmp <= 0.0 ? 1.0 : cmp >= 1.0 ? 0.0 : v); }`,
  // h：这一块什么时候散（0 最早、1 最晚）；coarse 掺进大块，aimed 时离出发那条边越远越晚
  blockDissolve: `uniform float cmp, sft, seed, coarse, spread, keep; uniform vec2 blk, dir; uniform bool aimed;
    void main() { vec4 x = samp(vUv), R = rectLP(); vec2 p = fragLP() - R.xy;
      float h = hash13(vec3(floor(p / blk), seed));
      if (coarse > 0.0) h = mix(h, hash13(vec3(floor(p / (blk * 3.0)), seed + 31.0)), coarse);
      if (aimed) { float E = abs(dir.x) * R.z * 0.5 + abs(dir.y) * R.w * 0.5; h = mix(h, clamp(dot(p - R.zw * 0.5, dir) / (2.0 * max(E, 1e-3)) + 0.5, 0.0, 1.0), spread); }
      float v = sft > 0.0 ? smoothstep(cmp * (1.0 + sft) - sft, cmp * (1.0 + sft), h) : step(cmp, h);
      fragColor = x * mix(keep, 1.0, cmp <= 0.0 ? 1.0 : cmp >= 1.0 ? 0.0 : v); }`,
  // avg：糊过的画面，在格子中心取到的就是这一格的平均色。点的大小看亮度（按显示值），越亮越大；patchPx 是一片一片变的噪声
  dotDissolve: `uniform sampler2D avg; uniform float cmp, cell, sft, gain, keep, patchPx, shrink, seed, ang; uniform vec2 rr;
    void main() { vec4 x = samp(vUv), R = rectLP(); vec2 p = fragLP() - R.xy;
      float cs = cos(ang), sn = sin(ang); mat2 M = mat2(cs, sn, -sn, cs);
      vec2 q = (p * M) / cell, id = floor(q);
      vec4 s = texture(avg, lp2uv(R.xy + M * ((id + 0.5) * cell)));
      vec3 d = disp(s); float a = clamp(s.a, 0.0, 1.0);
      float r = mix(mix(rr.x, rr.y, sqrt(lumD(d) * a)), -sft, shrink);
      float dotv = 1.0 - smoothstep(r - sft, r + sft, length(q - id - 0.5));
      vec4 dots = fromDisp(d * gain, dotv * smoothstep(0.0, 0.25, a));
      float w = patchPx > 0.0 ? clamp(0.5 + 0.8 * fbm(p / patchPx + seed * 17.3, 3), 0.0, 1.0) : 0.5;
      float g = patchPx > 0.0 ? 1.0 - smoothstep(cmp * 1.35 - 0.35, cmp * 1.35, w) : cmp;
      fragColor = mix(x, dots + x * keep * (1.0 - dots.a), cmp <= 0.0 ? 0.0 : cmp >= 1.0 ? 1.0 : g); }`,
  // the dark parts of the map (or of the layer itself) go first
  gradientWipe: `uniform sampler2D gmap; uniform bool useMap, lin, inv; uniform float cmp, sft;
    void main() { vec4 x = samp(vUv); float l;
      if (useMap) { vec2 u = inRect(fragLP()); l = lumD(mapDisp(gmap, vec2(u.x, 1.0 - u.y), lin)); }
      else l = lumD(disp(x));
      if (inv) l = 1.0 - l;
      float v = sft > 0.0 ? smoothstep(cmp * (1.0 + sft) - sft, cmp * (1.0 + sft), l) : step(cmp, l);
      fragColor = x * (cmp <= 0.0 ? 1.0 : cmp >= 1.0 ? 0.0 : v); }`,
  // page turn: the page rolls round a cylinder of radius R lying on the fold line (fp, normal dir, the turning side at
  // s > 0). A screen point at s: under the flat front (s < 0) or under the curl (0..R: the lower arc shows the front at
  // unrolled distance R·asin(s/R), the upper arc the back at R·(π − asin(s/R))); the part past the curl lies flipped
  // over the front at s < 0 (unrolled πR − s). The turned area gets a soft shadow
  pageTurn: `uniform vec2 fp, dir; uniform float R, sh, lit, bop; uniform vec3 bcol; uniform bool useBack, backLin; uniform sampler2D back;
    bool inPage(vec2 q) { vec4 B = rectLP(); return q.x >= B.x && q.y >= B.y && q.x <= B.x + B.z && q.y <= B.y + B.w; }
    // the back of the page at page point q, seen at screen point p (a back image reads upright where it lands)
    vec4 backAt(vec2 q, vec2 p, float shade) {
      vec4 f = sampLP(q);
      vec3 b = useBack ? mapDisp(back, vec2(inRect(p).x, 1.0 - inRect(p).y), backLin) : bcol;
      // (the paper is where the page is: its alpha; backOpacity < 1 lets the front show through, like thin paper)
      return f.a > 0.0 ? fromDisp(mix(disp(f), b, bop) * shade, f.a) : vec4(0.0);
    }
    vec4 over(vec4 top, vec4 under) { return top + under * (1.0 - top.a); }
    void main() {
      vec2 p = fragLP(); float s = dot(p - fp, dir);
      vec4 col = vec4(0.0);
      if (s < 0.0) {
        col = inPage(p) ? samp(vUv) : vec4(0.0);
        vec2 q = p + dir * (3.1415927 * R - 2.0 * s);
        if (inPage(q)) col = over(backAt(q, p, 1.0), col);
      } else if (s <= R) {
        float a1 = asin(clamp(s / R, 0.0, 1.0));
        vec2 q2 = p + dir * (R * (3.1415927 - a1) - s), q1 = p + dir * (R * a1 - s);
        // shading: the curl turns away from the light toward its top
        if (inPage(q2)) col = backAt(q2, p, mix(1.0, 0.55 + 0.45 * cos(a1), lit));
        else if (inPage(q1)) { vec4 f = sampLP(q1); col = vec4(f.rgb * mix(1.0, 0.35 + 0.65 * cos(a1), lit), f.a); }
      }
      // the shadow the curl casts onto what the turned part uncovered
      if (s > 0.0 && col.a < 1.0 && inPage(p)) {
        float k = sh * exp(-max(s - R * 0.6, 0.0) / max(R * 1.2, 1.0)) * smoothstep(0.0, R * 0.4, s);
        col = over(col, vec4(0.0, 0.0, 0.0, k));
      }
      fragColor = col;
    }`,
  // card wipe: the layer cut into rows x columns of cards that flip one after another (each card's own time from
  // where it sits along the wipe), seen through a pinhole at distance D in front of the content's centre. Every
  // fragment casts its ray at its own card and the two next to it across the flip axis (a tilted card overhangs)
  cardWipe: `uniform float cmp, wid, rnd, seed, D, jit, lit; uniform vec2 grid, wdir; uniform bool axisY, useBack, backLin; uniform sampler2D back; uniform float flipS;
    float cardAngle(vec2 cell) {
      vec4 B = rectLP();
      vec2 cs = B.zw / grid, c = B.xy + (cell + 0.5) * cs, h = B.zw * 0.5;
      float E = abs(wdir.x) * h.x + abs(wdir.y) * h.y;
      float o = (dot(c - B.xy - h, wdir) / max(E, 1e-3)) * 0.5 + 0.5;
      o = mix(o, hash13(vec3(cell, seed)), rnd);
      float u = clamp((cmp * (1.0 + wid) - o * 1.0) / max(wid, 1e-3), 0.0, 1.0);
      return u * u * (3.0 - 2.0 * u) * 3.1415927 * flipS;
    }
    void main() {
      vec4 B = rectLP();
      vec2 p = fragLP(), cs = B.zw / grid, E2 = B.xy + B.zw * 0.5;
      vec3 eye = vec3(E2, -D), rd = normalize(vec3(p, 0.0) - eye);
      vec2 cell0 = floor((p - B.xy) / cs);
      float best = 1e20; vec4 col = vec4(0.0);
      for (int k = -1; k <= 1; k++) {
        vec2 cell = cell0 + (axisY ? vec2(float(k), 0.0) : vec2(0.0, float(k)));
        if (cell.x < 0.0 || cell.y < 0.0 || cell.x >= grid.x || cell.y >= grid.y) continue;
        float th = cardAngle(cell), c = cos(th), sn = sin(th);
        vec3 C = vec3(B.xy + (cell + 0.5) * cs, -jit * abs(sn) * (0.5 + hash13(vec3(cell, seed + 3.0))));
        // into the card's frame: undo its rotation about its own centre (about x: y-z turns; about y: x-z turns)
        vec3 o = eye - C, r = rd;
        if (axisY) { o = vec3(c * o.x + sn * o.z, o.y, -sn * o.x + c * o.z); r = vec3(c * r.x + sn * r.z, r.y, -sn * r.x + c * r.z); }
        else { o = vec3(o.x, c * o.y - sn * o.z, sn * o.y + c * o.z); r = vec3(r.x, c * r.y - sn * r.z, sn * r.y + c * r.z); }
        if (abs(r.z) < 1e-6) continue;
        float t = -o.z / r.z;
        vec2 l = o.xy + r.xy * t;
        if (t <= 0.0 || t >= best || abs(l.x) > cs.x * 0.5 || abs(l.y) > cs.y * 0.5) continue;
        best = t;
        float shade = mix(1.0, 0.45 + 0.55 * abs(c), lit);
        if (c >= 0.0) { vec4 f = sampLP(C.xy + l); col = vec4(f.rgb * shade, f.a); }
        else {
          // the back lands upright once the card has turned over
          vec2 q = C.xy + (axisY ? vec2(-l.x, l.y) : vec2(l.x, -l.y));
          if (useBack) { vec2 u = inRect(q); vec3 d = mapDisp(back, vec2(u.x, 1.0 - u.y), backLin); col = fromDisp(d * shade, 1.0); }
          else col = vec4(0.0);
        }
      }
      fragColor = col;
    }`,
};

/** pageTurn 的折线过哪一点：给了 fold 就用它，否则按 completion 从最远的角走到整页翻过去。 */
function foldPoint(fx: Fx, e: EffectOf<'pageTurn'>, c: RunCtx, dx: number, dy: number, R: number): V2 {
  if (e.fold) return e.fold;
  // completion 0: the fold just past the page's far corner (nothing turned); 1: so far back that the page has
  // turned over completely and lies flipped outside the content
  const [x, y, w, h] = fx.rect(c), cx = x + w / 2, cy = y + h / 2;
  const pr = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([px, py]) => (px! - cx) * dx + (py! - cy) * dy);
  const f0 = Math.max(...pr) + 1, f1 = Math.min(...pr) - (Math.PI * R) / 2 - 1, f = f0 + (f1 - f0) * clamp01(e.completion ?? 0);
  return [cx + dx * f, cy + dy * f];
}

export const wipe: Family<'reveal' | 'linearWipe' | 'radialWipe' | 'irisWipe' | 'venetianBlinds' | 'blockDissolve' | 'dotDissolve' | 'gradientWipe' | 'pageTurn' | 'cardWipe'> = {
  glsl,
  run: {
    reveal: (fx, e, c, src, dst) => fx.draw('reveal', c, src, dst, {
      amap: e.map instanceof THREE.Texture ? e.map : e.map.texture(), now: e.t, soft: Math.max(0, e.soft ?? 0), inv: e.invert ? 1 : 0,
      fon: e.front ? 1 : 0, fw: Math.max(0, e.frontTime ?? 0.1), fcol: linear(e.front ?? '#000'),
    }),
    linearWipe(fx, e, c, src, dst) {
      const a = rad(e.angle ?? 0);
      fx.draw('linearWipe', c, src, dst, { cmp: e.completion, fth: Math.max(0, e.feather ?? 0), dir: [Math.cos(a), Math.sin(a)] });
    },
    radialWipe: (fx, e, c, src, dst) => fx.draw('radialWipe', c, src, dst, {
      cmp: e.completion, st: rad(e.start ?? -90), fth: Math.max(0, e.feather ?? 0), c: fx.mid(c, e.center), dirm: e.direction === 'ccw' ? 1 : e.direction === 'both' ? 2 : 0,
    }),
    irisWipe(fx, e, c, src, dst) {
      const [x, y, w, h] = fx.rect(c), [cx, cy] = fx.mid(c, e.center), n = Math.round(e.sides ?? 0);
      const far = Math.max(...[[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([px, py]) => Math.hypot(px! - cx, py! - cy)));
      fx.draw('irisWipe', c, src, dst, {
        cmp: e.completion, fth: Math.max(0, e.feather ?? 0), rmax: n >= 3 ? far / Math.cos(Math.PI / n) : far, rot: rad(e.rotation ?? -90), c: [cx, cy], sides: n, inv: !!e.invert,
      });
    },
    venetianBlinds(fx, e, c, src, dst) {
      const a = rad(e.angle ?? 0), wid = Math.max(1, e.width ?? 40);
      fx.draw('venetianBlinds', c, src, dst, { cmp: e.completion, wid, fth: Math.min(wid, Math.max(0, e.feather ?? 0)), dir: [Math.cos(a), Math.sin(a)] });
    },
    blockDissolve(fx, e, c, src, dst) {
      const b = e.block ?? 16, [bw, bh] = typeof b === 'number' ? [b, b] : b, a = rad(e.angle ?? 0);
      fx.draw('blockDissolve', c, src, dst, {
        cmp: e.completion, sft: Math.max(0, e.soft ?? 0), seed: e.seed ?? 0, blk: [Math.max(0.5, bw), Math.max(0.5, bh)], coarse: clamp01(e.coarse ?? 0),
        aimed: e.angle !== undefined, dir: [Math.cos(a), Math.sin(a)], spread: clamp01(e.spread ?? 0.6), keep: clamp01(e.keep ?? 0),
      });
    },
    dotDissolve(fx, e, c, src, dst) {
      const cell = Math.max(2, e.size ?? 10), avg = fx.acquire(c.W, c.H, c.pxs);
      fx.gauss(c, src, avg, cell * 0.35 * c.pxs);
      fx.draw('dotDissolve', c, src, dst, {
        avg: avg.texture, cmp: e.completion, cell, sft: Math.max(0.01, e.soft ?? 0.1), gain: e.gain ?? 1.45, keep: clamp01(e.keep ?? 0.08), patchPx: Math.max(0, e.patch ?? 270),
        shrink: clamp01(e.shrink ?? 0), seed: e.seed ?? 0, ang: rad(e.angle ?? 0), rr: e.radius ?? [0.1, 0.48],
      });
      fx.release(avg);
    },
    gradientWipe: (fx, e, c, src, dst) => fx.draw('gradientWipe', c, src, dst, {
      cmp: e.completion, sft: Math.max(0, e.soft ?? 0), inv: !!e.invert, useMap: !!e.map, gmap: e.map ?? null, lin: isLinear(e.map),
    }),
    pageTurn(fx, e, c, src, dst) {
      const R = Math.max(1, e.radius ?? 60), a = rad(e.angle ?? 45), dx = Math.cos(a), dy = Math.sin(a);
      fx.draw('pageTurn', c, src, dst, {
        fp: foldPoint(fx, e, c, dx, dy, R), dir: [dx, dy], R, sh: e.shadow ?? 0.5, lit: e.light ?? 0.6, bop: clamp01(e.backOpacity ?? 1),
        bcol: srgb(e.backColor ?? '#f4f1ea'), useBack: !!e.back, back: e.back ?? null, backLin: isLinear(e.back),
      });
    },
    cardWipe(fx, e, c, src, dst) {
      const a = rad(e.angle ?? 0);
      fx.draw('cardWipe', c, src, dst, {
        cmp: e.completion, wid: Math.max(0.01, e.width ?? 0.5), rnd: clamp01(e.random ?? 0), seed: e.seed ?? 0, D: Math.max(100, e.perspective ?? 1600), jit: e.jitter ?? 0, lit: e.light ?? 0.5,
        grid: [Math.max(1, Math.round(e.columns ?? 10)), Math.max(1, Math.round(e.rows ?? 6))], wdir: [Math.cos(a), Math.sin(a)], axisY: (e.axis ?? 'y') === 'y', flipS: e.flip ?? 1,
        useBack: !!e.back, back: e.back ?? null, backLin: isLinear(e.back),
      });
    },
  },
};
