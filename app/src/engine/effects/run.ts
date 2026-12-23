// 图层效果的执行器 Fx：把效果栈一个接一个画完，管临时渲染目标、着色器和小查找表。用法和效果一览见 ../effects.ts 开头。
import * as THREE from 'three';
import { FSPass, SCALE, rtScale, setRtScale } from '../gl';
import { Puppet } from '../puppet';
import { Shatter } from '../shatter';
import type { Edge, Effect, EffectList, V2 } from '../effects';
import { EDGES, HEAD, flat, setUniforms, uniformsOf, type Handlers, type RunCtx, type Value } from './core';
import { air } from './air';
import { blur } from './blur';
import { color } from './color';
import { distort } from './distort';
import { light } from './light';
import { style } from './style';
import { stylize } from './stylize';
import { wipe } from './wipe';

const FRAGS: Record<string, string> = {
  copy: `void main() { fragColor = samp(vUv); }`,
  ...blur.glsl, ...color.glsl, ...stylize.glsl, ...distort.glsl, ...wipe.glsl, ...style.glsl, ...light.glsl, ...air.glsl,
};
const RUN: Handlers = { ...blur.run, ...color.run, ...stylize.run, ...distort.run, ...wipe.run, ...style.run, ...light.run, ...air.run };

/** Runs effect stacks; owns a pool of scratch render targets by size. One per scene (or share the layers' one). */
export class Fx {
  /** 所有着色器：名字 → 片元着色器（不含共用的 HEAD）。 */
  static readonly glsl = FRAGS;
  private passes = new Map<string, FSPass>();
  // `used`: the frame (see frame()) that last took the target
  private pool: { rt: THREE.WebGLRenderTarget; busy: boolean; used: number }[] = [];
  private tick = 0;
  private frameT = NaN;
  /**
   * Frames an idle scratch target is kept after its last use (see frame()). Short on purpose: when sizes change every
   * frame (an animated blur radius, the camera's depth of field: the padding follows the blur) each frame makes new
   * targets, and only a short window keeps that bounded; a size used every frame is never freed.
   */
  keep = 2;
  // small lookup textures (curves, mesh warp) by their params, most recently used last
  private dtex = new Map<string, THREE.DataTexture>();
  private _shatter: Shatter | null = null;
  private _puppet: Puppet | null = null;

  /**
   * Run `effects` over `src` into `out` (same physical size as src's target). Both premultiplied linear HDR.
   * `o.pxs`: physical px per logical px (default: out's makeRT scale, else SCALE). `o.edge`: what a sample outside the
   * image is (default 'none' = transparent). `o.inner`: the content rect inside a padded target, logical px [x, y, w, h]
   * (tile and the clamp / wrap / mirror edges work from it; default the whole target).
   */
  run(renderer: THREE.WebGLRenderer, src: THREE.Texture, out: THREE.WebGLRenderTarget, effects: EffectList, o: { pxs?: number; edge?: Edge; inner?: readonly [number, number, number, number] } = {}) {
    const list = effects.filter(Boolean) as Effect[];
    const W = out.width, H = out.height, pxs = o.pxs ?? (rtScale(out) || SCALE);
    const lw = W / pxs, lh = H / pxs;
    const inner = o.inner ? new THREE.Vector4(o.inner[0] / lw, 1 - (o.inner[1] + o.inner[3]) / lh, o.inner[2] / lw, o.inner[3] / lh) : new THREE.Vector4(0, 0, 1, 1);
    const ctx: RunCtx = { r: renderer, W, H, pxs, edge: EDGES.indexOf(o.edge ?? 'none'), inner };
    if (!list.length) { this.draw('copy', ctx, src, out); return; }
    let cur = src, held: THREE.WebGLRenderTarget | null = null;
    list.forEach((e, i) => {
      const last = i === list.length - 1;
      const dst = last && out.texture !== cur ? out : this.acquire(W, H, pxs);
      this.apply(e, ctx, cur, dst);
      this.release(held);
      held = dst === out ? null : dst;
      cur = dst.texture;
    });
    if (held) { this.draw('copy', { ...ctx, edge: 0 }, (held as THREE.WebGLRenderTarget).texture, out); this.release(held); }
  }

  /** 一个效果，src → dst（拿别的效果当零件的处理函数也调它）。 */
  apply(e: Effect, c: RunCtx, src: THREE.Texture, dst: THREE.WebGLRenderTarget) {
    (RUN[e.type] as (fx: Fx, e: Effect, c: RunCtx, src: THREE.Texture, dst: THREE.WebGLRenderTarget) => void)(this, e, c, src, dst);
  }

  // ---- scratch targets
  /**
   * A free scratch target of `w` x `h` physical px (HalfFloat, no depth), until release(). `pxs`: its physical px per
   * logical px (what rtScale() reports, so the Compositor's transforms work in logical px on it).
   */
  acquire(w: number, h: number, pxs = 1): THREE.WebGLRenderTarget {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    let rt: THREE.WebGLRenderTarget | null = null;
    for (const e of this.pool) if (!e.busy && e.rt.width === w && e.rt.height === h) { e.busy = true; e.used = this.tick; rt = e.rt; break; }
    if (!rt) {
      rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
      this.pool.push({ rt, busy: true, used: this.tick });
    }
    setRtScale(rt, pxs);
    return rt;
  }
  release(rt: THREE.WebGLRenderTarget | null | undefined) {
    const e = rt && this.pool.find((x) => x.rt === rt);
    if (e) e.busy = false;
  }
  /**
   * A frame at song time `t` starts: frees the idle scratch targets no frame took for `keep` frames (busy ones stay).
   * Comp.render calls it; the sub-frames of one frame and its nested comps pass the same time and count once. An Fx
   * used without a Comp can call it once a frame; without it the pool only grows, which is fine while sizes repeat.
   */
  frame(t: number) {
    if (t === this.frameT) return;
    this.frameT = t;
    this.tick++;
    this.pool = this.pool.filter((e) => {
      const stale = !e.busy && this.tick - e.used > this.keep;
      if (stale) e.rt.dispose();
      return !stale;
    });
  }
  /** Frees pooled targets that are not in use (call after a size change you will not come back to). */
  trim() {
    this.pool = this.pool.filter((e) => { if (!e.busy) e.rt.dispose(); return e.busy; });
  }

  // ---- what the families draw with
  /** 画一遍：着色器 `name`（各类的 glsl 表里的，或者给 `frag`），src → dst。`values` 是它自己的 uniform，向量写成数组；共用的几个（core.ts 的 HEAD）从 c 来。 */
  draw(name: string, c: RunCtx, src: THREE.Texture, dst: THREE.WebGLRenderTarget, values: Record<string, Value> = {}, frag = FRAGS[name]!) {
    let p = this.passes.get(name);
    if (!p) { p = new FSPass(HEAD + frag, uniformsOf(HEAD + frag)); this.passes.set(name, p); }
    const u = p.u;
    u.src!.value = src;
    (u.size!.value as THREE.Vector2).set(c.W, c.H);
    u.pxs!.value = c.pxs;
    u.edge!.value = c.edge;
    (u.inner!.value as THREE.Vector4).copy(c.inner);
    setUniforms(u, values);
    p.render(c.r, dst);
  }

  /** Separable gaussian, sigma in physical px. */
  gauss(c: RunCtx, src: THREE.Texture, dst: THREE.WebGLRenderTarget, sigma: number, axis: 'both' | 'x' | 'y' = 'both') {
    const half = 3 * sigma, n = Math.max(1, Math.min(48, Math.ceil(half))), step = half / n;
    const one = (s: THREE.Texture, d: THREE.WebGLRenderTarget, dx: number, dy: number) =>
      this.draw('gauss', c, s, d, { dir: [(dx * step) / c.W, (dy * step) / c.H], n, sig: sigma / step });
    if (sigma < 0.05) { this.draw('copy', c, src, dst); return; }
    if (axis === 'x') return one(src, dst, 1, 0);
    if (axis === 'y') return one(src, dst, 0, 1);
    const t = this.acquire(c.W, c.H, c.pxs);
    one(src, t, 1, 0);
    one(t.texture, dst, 0, 1);
    this.release(t);
  }

  /** Repeated box passes along a segment (each next pass spans the previous pass's step): a continuous streak. */
  streak(c: RunCtx, src: THREE.Texture, dst: THREE.WebGLRenderTarget, a: V2, b: V2) {
    // a, b: physical px offsets of the segment's ends
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.5) { this.draw('copy', c, src, dst); return; }
    const segs: [V2, V2, number][] = [];
    let ea = a, eb = b, L = len;
    for (let k = 0; k < 3; k++) {
      const n = Math.max(2, Math.min(48, Math.ceil(L)));
      segs.push([ea, eb, n]);
      const s = L / n;
      if (s <= 1) break;
      const ux = (eb[0] - ea[0]) / L, uy = (eb[1] - ea[1]) / L;
      ea = [-ux * s / 2, -uy * s / 2]; eb = [ux * s / 2, uy * s / 2]; L = s;
    }
    this.chain(c, src, dst, segs.length, (i, s, d) => {
      const [p, q, n] = segs[i]!;
      this.draw('line', c, s, d, { a: [p[0] / c.W, -p[1] / c.H], b: [q[0] / c.W, -q[1] / c.H], n });
    });
  }

  /** Run `n` passes src → … → dst through scratch targets. */
  chain(c: RunCtx, src: THREE.Texture, dst: THREE.WebGLRenderTarget, n: number, f: (i: number, s: THREE.Texture, d: THREE.WebGLRenderTarget) => void) {
    let cur = src, held: THREE.WebGLRenderTarget | null = null;
    for (let i = 0; i < n; i++) {
      const d = i === n - 1 ? dst : this.acquire(c.W, c.H, c.pxs);
      // later passes read a full-size intermediate: no edge remapping needed beyond the first
      f(i, cur, d);
      this.release(held);
      held = d === dst ? null : d;
      cur = d.texture;
    }
  }

  /** The content rect in logical px [x, y, w, h] (inside the padding). */
  rect(c: RunCtx): [number, number, number, number] {
    const lw = c.W / c.pxs, lh = c.H / c.pxs, q = c.inner;
    return [q.x * lw, (1 - q.y - q.w) * lh, q.z * lw, q.w * lh];
  }
  /** 给了点就用它，没给就是内容的中心。 */
  mid(c: RunCtx, p?: V2): V2 {
    if (p) return p;
    const [x, y, w, h] = this.rect(c);
    return [x + w / 2, y + h / 2];
  }

  /** 按 key 只做一次的小查找表（曲线、网格变形），留最近用过的 48 张。 */
  dataTex(key: string, make: () => THREE.DataTexture): THREE.DataTexture {
    let t = this.dtex.get(key);
    if (t) { this.dtex.delete(key); this.dtex.set(key, t); return t; }
    t = make();
    t.needsUpdate = true;
    this.dtex.set(key, t);
    if (this.dtex.size > 48) { const [k0, t0] = this.dtex.entries().next().value as [string, THREE.DataTexture]; t0.dispose(); this.dtex.delete(k0); }
    return t;
  }
  get shatter(): Shatter { return (this._shatter ??= new Shatter()); }
  get puppet(): Puppet { return (this._puppet ??= new Puppet()); }
  /** 原样拷过来：图已经是目标的尺寸和布局（碎裂、操控点自己画好的结果）。 */
  blit(c: RunCtx, src: THREE.Texture, dst: THREE.WebGLRenderTarget) { this.draw('copy', flat(c), src, dst); }

  dispose() {
    for (const p of this.passes.values()) p.mat.dispose();
    for (const e of this.pool) e.rt.dispose();
    for (const t of this.dtex.values()) t.dispose();
    this._shatter?.dispose(); this._puppet?.dispose();
    this._shatter = null; this._puppet = null;
    this.passes.clear();
    this.pool = [];
    this.dtex.clear();
  }
}
