// 图层效果 · 扭曲和错位：offset、transform、tile、displace、wave、blockGlitch、rgbSplit、radialSplit、tear、bulge、spherize、twirl、ripple、polar、bend、
// lensDistort、meshWarp、displacementMap、puppet、shatter。参数见 ../effects.ts 开头。
import * as THREE from 'three';
import { linear } from '../color';
import type { Chan, V2 } from '../effects';
import { EDGES, clamp01, isLinear, rad, type Family } from './core';

const glsl = {
  offset: `uniform vec2 sh; void main() { fragColor = samp(vUv - vec2(sh.x, -sh.y)); }`,
  clear: `void main() { fragColor = vec4(0.0); }`,
  displace: `uniform float amount, scl, evo, seed; uniform int oct;
    void main() { vec2 p = fragLP() / scl + seed * 13.1;
      vec2 n = vec2(fbm(vec3(p, evo), oct), fbm(vec3(p + 41.7, evo + 7.3), oct));
      fragColor = samp(vUv + duv(n * amount)); }`,
  wave: `uniform float amp, wl, ang, ph;
    void main() { vec2 dir = vec2(cos(ang), sin(ang)), perp = vec2(-dir.y, dir.x);
      float s = sin(6.2831853 * (dot(fragLP(), dir) / wl - ph));
      fragColor = samp(vUv + duv(perp * amp * s)); }`,
  blockGlitch: `uniform float amount, density, seed, rgb; uniform vec2 blk;
    void main() { vec2 p = fragLP();
      vec2 cell = vec2(blk.x > 0.0 ? floor(p.x / blk.x) : 0.0, floor(p.y / max(blk.y, 1.0)));
      float on = step(hash13(vec3(cell, seed)), density);
      float dx = (hash13(vec3(cell, seed + 17.0)) * 2.0 - 1.0) * amount * on;
      vec2 uv = vUv + duv(vec2(dx, 0.0)), o = duv(vec2(rgb * on, 0.0));
      vec4 r = samp(uv + o), g = samp(uv), b = samp(uv - o);
      fragColor = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a)); }`,
  // sample at the inverse of: p' = A + R·S·(p − A) + offset
  xform: `uniform vec2 anc, off, scl; uniform float ang, opac;
    void main() {
      vec2 p = fragLP() - anc - off;
      float c = cos(-ang), s = sin(-ang);
      vec2 q = vec2(c * p.x - s * p.y, s * p.x + c * p.y) / scl + anc;
      fragColor = samp(vec2(q.x, size.y / pxs - q.y) * pxs / size) * opac;
    }`,
  rgbSplit: `uniform vec2 off;
    void main() { vec2 o = duv(off); vec4 r = samp(vUv + o), g = samp(vUv), b = samp(vUv - o);
      fragColor = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a)); }`,
  // 越靠边错得越多：红从靠里取（往外推）、蓝从靠外取；rd 是内容的半对角线
  radialSplit: `uniform vec2 c; uniform float amt, pw, rd;
    void main() { vec2 p = fragLP(), d = p - c; float r = length(d);
      vec2 o = r > 1e-3 ? d / r * amt * pow(r / rd, pw) : vec2(0.0);
      vec4 a = sampLP(p - o), g = samp(vUv), b = sampLP(p + o);
      fragColor = vec4(a.r, g.g, b.b, max(max(a.a, g.a), b.a)); }`,
  // 细条、大条两档横移，细条里只取中间那一行；band 是一条竖着走的平滑噪声，只有它高的那几段在撕
  tear: `uniform float amount, density, band, seed, rgb; uniform vec2 fine, coarse; uniform bool squash;
    float pick(float y, float h, float k) { return hash13(vec3(floor(y / h), seed, k)) - 0.5; }
    float along(float y) { float i = floor(y), f = fract(y); return mix(hash13(vec3(i, seed, 7.0)), hash13(vec3(i + 1.0, seed, 7.0)), f * f * (3.0 - 2.0 * f)); }
    void main() { vec2 p = fragLP(); float f = pick(p.y, fine.x, 1.0) * 2.0, w = pick(p.y, coarse.x, 2.0);
      float k = amount * (band > 0.0 ? smoothstep(0.3, 0.65, along(p.y / band)) : 1.0);
      if (squash && k > 0.1) p.y = (floor(p.y / fine.x) + 0.5) * fine.x;
      p.x += k * (f * fine.y + sign(w) * step(0.5 - density * 0.5, abs(w)) * coarse.y);
      vec2 o = vec2(rgb * k, 0.0);
      vec4 r = sampLP(p + o), g = sampLP(p), b = sampLP(p - o);
      fragColor = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a)); }`,
  bulge: `uniform vec2 c, rad; uniform float amt;
    void main() { vec2 p = fragLP(); float r = length((p - c) / rad);
      if (r >= 1.0) { fragColor = samp(vUv); return; }
      float w = 1.0 - r; w = w * w * (3.0 - 2.0 * w);
      fragColor = sampLP(c + (p - c) * (1.0 - amt * w)); }`,
  spherize: `uniform vec2 c; uniform float rad, amt;
    void main() { vec2 p = fragLP(); float r = length(p - c) / rad;
      if (r >= 1.0) { fragColor = samp(vUv); return; }
      float k = r < 1e-5 ? (amt >= 0.0 ? mix(1.0, 0.6366198, amt) : mix(1.0, 1.5707963, -amt))
        : (amt >= 0.0 ? mix(r, asin(r) / 1.5707963, amt) : mix(r, sin(r * 1.5707963), -amt)) / r;
      fragColor = sampLP(c + (p - c) * k); }`,
  twirl: `uniform vec2 c; uniform float rad, ang;
    void main() { vec2 p = fragLP(), d = p - c; float r = length(d) / rad;
      if (r >= 1.0) { fragColor = samp(vUv); return; }
      float f = 1.0 - r, a = -ang * f * f, cs = cos(a), sn = sin(a);
      fragColor = sampLP(c + vec2(cs * d.x - sn * d.y, sn * d.x + cs * d.y)); }`,
  ripple: `uniform vec2 c; uniform float rad, wl, amp, ph;
    void main() { vec2 p = fragLP(), d = p - c; float r = length(d);
      float fall = rad > 0.0 ? 1.0 - smoothstep(0.0, 1.0, r / rad) : 1.0;
      vec2 dir = r > 1e-4 ? d / r : vec2(0.0);
      fragColor = sampLP(p + dir * amp * fall * sin(6.2831853 * (r / wl - ph))); }`,
  // rect → polar: x becomes the angle (clockwise from 12 o'clock), y the radius (the top row at the centre); polar → rect undoes it
  polar: `uniform float amt; uniform int toRect;
    void main() { vec2 p = fragLP(); vec4 R = rectLP(); vec2 hs = R.zw * 0.5, c = R.xy + hs, q;
      if (toRect == 0) { vec2 n = (p - c) / hs; float a = atan(n.x, -n.y);
        q = R.xy + vec2(fract(a / 6.2831853 + 1.0) * R.z, length(n) * R.w); }
      else { vec2 u = (p - R.xy) / R.zw; float a = u.x * 6.2831853; q = c + vec2(sin(a), -cos(a)) * u.y * hs; }
      fragColor = sampLP(mix(p, q, amt)); }`,
  // the middle of the layer (across dir) pushed along dir by amt, the two ends stay
  bend: `uniform float amt; uniform vec2 dir;
    void main() { vec2 p = fragLP(); vec4 R = rectLP(); vec2 c = R.xy + R.zw * 0.5, ax = vec2(-dir.y, dir.x);
      float E = abs(ax.x) * R.z * 0.5 + abs(ax.y) * R.w * 0.5, s = clamp(dot(p - c, ax) / max(E, 1e-3), -1.0, 1.0);
      fragColor = sampLP(p - dir * amt * (1.0 - s * s)); }`,
  // r → r (1 + k r²), r over the content's half diagonal: k > 0 barrel (fisheye), k < 0 pincushion
  lensDistort: `uniform vec2 c; uniform float k, rd;
    void main() { vec2 n = (fragLP() - c) / rd; fragColor = sampLP(c + n * (1.0 + k * dot(n, n)) * rd); }`,
  // mw: per-pixel offsets over the content rect (rows top-down), upsampled from the grid
  meshWarp: `uniform sampler2D mw; uniform vec2 mwn;
    void main() { vec2 p = fragLP(), u = inRect(p);
      vec2 t = (u * (mwn - 1.0) + 0.5) / mwn;
      fragColor = sampLP(p - texture(mw, t).rg); }`,
  displacementMap: `uniform sampler2D dmap; uniform bool lin; uniform int cx, cy; uniform vec2 amt;
    float chan(vec3 d, float a, int k) { return k == 0 ? d.r : k == 1 ? d.g : k == 2 ? d.b : k == 3 ? a : lumD(d); }
    void main() { vec2 p = fragLP(), u = inRect(p), uv = vec2(u.x, 1.0 - u.y);
      vec3 d = mapDisp(dmap, uv, lin); float a = texture(dmap, uv).a;
      fragColor = sampLP(p + (vec2(chan(d, a, cx), chan(d, a, cy)) - 0.5) * 2.0 * amt); }`,
};

const CHAN: Record<Chan, number> = { r: 0, g: 1, b: 2, a: 3, luma: 4 };
/** 撕裂的一档 [条高, 横移]：条高至少 1 px。 */
const atLeast1 = (v: V2): V2 => [Math.max(1, v[0]), v[1]];

/** Mesh-warp grid (rows top-down of [dx, dy] per vertex) → a smooth offset field (Catmull-Rom), half float RG, rows top-down. */
function meshField(grid: readonly (readonly V2[])[]): { data: Uint16Array; nx: number; ny: number } {
  const R = grid.length, C = grid[0]!.length;
  const nx = Math.min(129, (C - 1) * 8 + 1), ny = Math.min(129, (R - 1) * 8 + 1);
  const at = (j: number, i: number) => grid[Math.min(R - 1, Math.max(0, j))]![Math.min(C - 1, Math.max(0, i))] ?? [0, 0];
  const cr = (a: number, b: number, c: number, d: number, t: number) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
  const data = new Uint16Array(nx * ny * 4);
  for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
    const gx = (ix / (nx - 1)) * (C - 1), gy = (iy / (ny - 1)) * (R - 1);
    const i = Math.min(C - 2, Math.floor(gx)), j = Math.min(R - 2, Math.floor(gy)), tx = gx - i, ty = gy - j;
    for (let ch = 0; ch < 2; ch++) {
      const row = (jj: number) => cr(at(jj, i - 1)[ch]!, at(jj, i)[ch]!, at(jj, i + 1)[ch]!, at(jj, i + 2)[ch]!, tx);
      data[(iy * nx + ix) * 4 + ch] = THREE.DataUtils.toHalfFloat(cr(row(j - 1), row(j), row(j + 1), row(j + 2), ty));
    }
  }
  return { data, nx, ny };
}

export const distort: Family<'offset' | 'transform' | 'tile' | 'displace' | 'wave' | 'blockGlitch' | 'rgbSplit' | 'radialSplit' | 'tear' | 'bulge' | 'spherize' | 'twirl' | 'ripple' | 'polar' | 'bend' | 'lensDistort' | 'meshWarp' | 'displacementMap' | 'puppet' | 'shatter'> = {
  glsl,
  run: {
    // sample at uv − shift, wrapping inside the content rect
    offset: (fx, e, c, src, dst) => fx.draw('offset', { ...c, edge: 2 }, src, dst, { sh: [(e.shift[0] * c.pxs) / c.W, (e.shift[1] * c.pxs) / c.H] }),
    transform(fx, e, c, src, dst) {
      const lw = c.W / c.pxs, lh = c.H / c.pxs;
      const [sx, sy] = typeof e.scale === 'number' ? [e.scale, e.scale] : e.scale ?? [1, 1];
      if (Math.abs(sx) < 1e-6 || Math.abs(sy) < 1e-6) return fx.draw('clear', c, src, dst);
      fx.draw('xform', { ...c, edge: e.edge ? EDGES.indexOf(e.edge) : c.edge }, src, dst, {
        anc: [e.anchor?.[0] ?? lw / 2, e.anchor?.[1] ?? lh / 2], off: e.position ?? [0, 0], scl: [sx, sy], ang: rad(e.rotation ?? 0), opac: e.opacity ?? 1,
      });
    },
    tile: (fx, e, c, src, dst) => fx.draw('copy', { ...c, edge: e.mode === 'wrap' ? 2 : e.mode === 'clamp' ? 1 : 3 }, src, dst),
    displace: (fx, e, c, src, dst) => fx.draw('displace', c, src, dst, { amount: e.amount ?? 20, scl: Math.max(1, e.size ?? 200), evo: e.evolution ?? 0, seed: e.seed ?? 0, oct: Math.max(1, Math.min(6, e.octaves ?? 2)) }),
    wave: (fx, e, c, src, dst) => fx.draw('wave', c, src, dst, { amp: e.amplitude ?? 10, wl: Math.max(1, e.wavelength ?? 120), ang: rad(e.angle ?? 0), ph: e.phase ?? 0 }),
    blockGlitch: (fx, e, c, src, dst) => fx.draw('blockGlitch', c, src, dst, { amount: e.amount ?? 40, blk: e.block ?? [0, 24], density: e.density ?? 0.3, seed: e.seed ?? 0, rgb: e.rgb ?? 0 }),
    rgbSplit: (fx, e, c, src, dst) => fx.draw('rgbSplit', c, src, dst, { off: e.offset ?? [6, 0] }),
    radialSplit(fx, e, c, src, dst) {
      const R = fx.rect(c);
      fx.draw('radialSplit', c, src, dst, { c: fx.mid(c, e.center), amt: e.amount, pw: Math.max(0, e.power ?? 1), rd: Math.max(1, Math.hypot(R[2], R[3]) / 2) });
    },
    tear: (fx, e, c, src, dst) => fx.draw('tear', c, src, dst, {
      amount: e.amount ?? 1, fine: atLeast1(e.fine ?? [16, 12]), squash: e.squash ?? true, coarse: atLeast1(e.coarse ?? [92, 24]), density: clamp01(e.density ?? 0.4),
      band: Math.max(0, e.band ?? 105), seed: e.seed ?? 0, rgb: e.rgb ?? 0,
    }),
    bulge(fx, e, c, src, dst) {
      const R = fx.rect(c), r = e.radius ?? Math.min(R[2], R[3]) / 2, [rx, ry] = typeof r === 'number' ? [r, r] : r;
      fx.draw('bulge', c, src, dst, { c: fx.mid(c, e.center), rad: [Math.max(1e-3, rx), Math.max(1e-3, ry)], amt: Math.max(-4, Math.min(0.95, e.amount)) });
    },
    spherize(fx, e, c, src, dst) {
      const R = fx.rect(c);
      fx.draw('spherize', c, src, dst, { c: fx.mid(c, e.center), rad: Math.max(1e-3, e.radius ?? Math.min(R[2], R[3]) / 2), amt: Math.max(-1, Math.min(1, e.amount ?? 1)) });
    },
    twirl(fx, e, c, src, dst) {
      const R = fx.rect(c);
      fx.draw('twirl', c, src, dst, { c: fx.mid(c, e.center), rad: Math.max(1e-3, e.radius ?? Math.min(R[2], R[3]) / 2), ang: rad(e.angle) });
    },
    ripple: (fx, e, c, src, dst) => fx.draw('ripple', c, src, dst, { c: fx.mid(c, e.center), rad: Math.max(0, e.radius ?? 0), wl: Math.max(1, e.wavelength ?? 60), amp: e.amplitude ?? 10, ph: e.phase ?? 0 }),
    polar: (fx, e, c, src, dst) => fx.draw('polar', c, src, dst, { amt: clamp01(e.amount ?? 1), toRect: e.kind === 'toRect' ? 1 : 0 }),
    bend(fx, e, c, src, dst) {
      const a = rad(e.angle ?? 90);
      fx.draw('bend', c, src, dst, { amt: e.amount, dir: [Math.cos(a), Math.sin(a)] });
    },
    lensDistort(fx, e, c, src, dst) {
      const R = fx.rect(c);
      fx.draw('lensDistort', c, src, dst, { c: fx.mid(c, e.center), k: Math.max(-0.33, Math.min(4, e.amount)), rd: Math.max(1, Math.hypot(R[2], R[3]) / 2) });
    },
    meshWarp(fx, e, c, src, dst) {
      if (e.grid.length < 2 || (e.grid[0]?.length ?? 0) < 2) return fx.draw('copy', c, src, dst);
      const mw = fx.dataTex(`mesh:${JSON.stringify(e.grid)}`, () => {
        const f = meshField(e.grid), t = new THREE.DataTexture(f.data, f.nx, f.ny, THREE.RGBAFormat, THREE.HalfFloatType);
        t.minFilter = t.magFilter = THREE.LinearFilter;
        return t;
      });
      fx.draw('meshWarp', c, src, dst, { mw, mwn: [mw.image.width, mw.image.height] });
    },
    displacementMap(fx, e, c, src, dst) {
      const a = e.amount ?? 20;
      fx.draw('displacementMap', c, src, dst, { dmap: e.map, lin: isLinear(e.map), cx: CHAN[e.x ?? 'r'], cy: CHAN[e.y ?? 'g'], amt: typeof a === 'number' ? [a, a] : a });
    },
    puppet(fx, e, c, src, dst) {
      if (!e.pins.length) return fx.draw('copy', c, src, dst);
      const R = fx.rect(c), pins = e.pins.map((p) => ({ at: [p.at[0] - R[0], p.at[1] - R[1]] as V2, to: [p.to[0] - R[0], p.to[1] - R[1]] as V2 }));
      fx.blit(c, fx.puppet.render(c.r, src, c.W, c.H, c.pxs, R, c.inner, { pins, mesh: e.mesh, id: e.id, iterations: e.iterations }).texture, dst);
    },
    shatter(fx, e, c, src, dst) {
      if (e.time <= 0) return fx.draw('copy', c, src, dst);
      const R = fx.rect(c), [cx, cy] = fx.mid(c, e.center);
      fx.blit(c, fx.shatter.render(c.r, src, dst, c.W, c.H, c.pxs, R, { ...e, center: [cx - R[0], cy - R[1]], sideColor: e.sideColor ? linear(e.sideColor) : null }).texture, dst);
    },
  },
};
