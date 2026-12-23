// 画的时候顺手记下来的检查信息：字和主体落在画面的哪里（查出框），哪个字在用的字体里没有（查缺字），场景报的警告。
// 只有检查用的页面（网址带 ?watch：render.ts serve、look、frame、glyphs、scan）才装上；导出、静帧、人看的预览里什么都不做。
//
// 场景里能用的两个（平时调它们没有开销）：
//   bleed(() => c.fillText(…))                      这段里画的字是故意出血的（顶出画面的大字、边上的装饰字），查出框时跳过；
//                                                   整个条目都是这样就在时间线条目里写 params: { bleed: true }
//   watchBox('logo', [x, y, w, h])                  除了字还要查的主体，画面逻辑像素；第三个参数给画布的 ctx，就按它当前的变换、跟着那张
//   watchBox('卡片', [0, 0, w, h], c)               画布走（图层里画的用这种）
//
// 字的位置怎么来的：fillText / strokeText 时按当前变换算出外框，记在那张画布上；合成器把画布叠到画面、图层带着位移缩放旋转透视摆放时，
// 外框跟着同一个变换走，最后落在画面上。查不到的：贴在三维物体表面的字，直接用轮廓描的空心字（没有经过 fillText），被扭曲类效果挪动的
// 只按没扭之前算。这些用 watchBox 报。
import * as THREE from 'three';
import { Compositor, FSPass, PH, PW, SCALE, rtScale, type CompositeOpts } from './gl';
import { Fx } from './effects';
import { Hud } from './hud';
import { Post } from './post';
import { families, glyphScope } from './glyphcheck';
import { hasGlyph, outlineMiss } from './type';

/** 四个角，占所在画布（或画面）的比例，y 向下：[x0, y0, …, x3, y3]。 */
export type Quad = number[];
/** 画过的一处字（一次 fillText），或 watchBox 报的一个主体。 */
export interface Ink {
  /** 哪个条目画的。 */
  id: string;
  /** 画在哪张画布上（编号），是这张画布上的第几处。同一帧里两者合起来认得出是哪一处。 */
  on: number;
  k: number;
  /** 几个字；主体是 0，名字在 name。 */
  n: number;
  name?: string;
  q: Quad;
  /** 超出自己那张画布多少（画布上的逻辑像素，四边里最多的）；大于 0 就是被画布的边裁掉了。 */
  cut: number;
}

// ---- 场景里用的
let on = false, free = 0;
/** 这段里画的字是故意出血的，查出框时跳过。 */
export function bleed<T>(draw: () => T): T {
  free++;
  try { return draw(); } finally { free--; }
}
/** 报一个要查出框的主体：画面逻辑像素的 [x, y, w, h]；给了 c 就按它当前的变换、跟着那张画布走。 */
export function watchBox(name: string, [x, y, w, h]: readonly [number, number, number, number], c?: CanvasRenderingContext2D) {
  if (!on || free) return;
  if (c) { note(c, name, 0, x, y, x + w, y + h); return; }
  const W = PW / SCALE, H = PH / SCALE;
  loose.push({ id: glyphScope.id, on: 0, k: loose.length, n: 0, name, q: rect(x / W, y / H, (x + w) / W, (y + h) / H), cut: 0 });
}

// ---- 记在画布、渲染目标上的外框
const inks = new WeakMap<object, Ink[]>();
let loose: Ink[] = [], shown: Ink[] = [], installed = false, inner = 0, hud = 0, canvases = 0;
const numbers = new WeakMap<object, number>();
const numberOf = (o: object) => { let n = numbers.get(o); if (n === undefined) numbers.set(o, (n = ++canvases)); return n; };
const rect = (x0: number, y0: number, x1: number, y1: number): Quad => [x0, y0, x1, y0, x1, y1, x0, y1];
const each = (q: Quad, f: (x: number, y: number) => readonly [number, number]): Quad => { const o: Quad = []; for (let i = 0; i < 8; i += 2) o.push(...f(q[i]!, q[i + 1]!)); return o; };
export function boxOf(q: Quad): [number, number, number, number] {
  return [Math.min(q[0]!, q[2]!, q[4]!, q[6]!), Math.min(q[1]!, q[3]!, q[5]!, q[7]!), Math.max(q[0]!, q[2]!, q[4]!, q[6]!), Math.max(q[1]!, q[3]!, q[5]!, q[7]!)];
}

type Ctx2D = CanvasRenderingContext2D;
const rawTransform = (c: Ctx2D): DOMMatrix => Object.getPrototypeOf(c).getTransform.call(c); // （引擎按倍率改过 ctx 自己的 getTransform，这里要画布的真实像素）
/** 画布坐标 → 占画布的比例。 */
function onCanvas(c: Ctx2D) {
  const m = rawTransform(c), { width, height } = c.canvas;
  return (x: number, y: number) => [(m.a * x + m.c * y + m.e) / width, (m.b * x + m.d * y + m.f) / height] as const;
}
function note(c: Ctx2D, name: string | undefined, n: number, x0: number, y0: number, x1: number, y1: number) {
  const q = each(rect(x0, y0, x1, y1), onCanvas(c)), b = boxOf(q), { width, height } = c.canvas;
  let list = inks.get(c.canvas);
  if (!list) inks.set(c.canvas, (list = []));
  if (list.length > 4000) list.splice(0, 2000); // 每帧重画却从来不清的画布：只留新的
  list.push({ id: glyphScope.id, on: numberOf(c.canvas), k: list.length, n, name, q, cut: Math.max(-b[0] * width, -b[1] * height, (b[2] - 1) * width, (b[3] - 1) * height) / SCALE });
}

/** 颜色的不透明度：渐变、图案、没有写透明度的都算 1。 */
const alphaOf = (s: string | CanvasGradient | CanvasPattern) => (typeof s !== 'string' ? 1 : +(/^rgba\(.*,\s*([\d.]+)\s*\)$/.exec(s)?.[1] ?? 1));
function noteText(c: Ctx2D, text: string, x: number, y: number, maxWidth: number | undefined, stroke: boolean) {
  const s = String(text), n = Array.from(s).filter((ch) => ch.trim()).length;
  if (!n) return;
  checkGlyphs(s, c.font);
  if (free || hud || c.globalAlpha * alphaOf(stroke ? c.strokeStyle : c.fillStyle) < 0.04) return;
  const m = c.measureText(s), k = maxWidth !== undefined && m.width > maxWidth ? maxWidth / m.width : 1, p = stroke ? c.lineWidth / 2 : 0;
  note(c, undefined, n, x - m.actualBoundingBoxLeft * k - p, y - m.actualBoundingBoxAscent - p, x + m.actualBoundingBoxRight * k + p, y + m.actualBoundingBoxDescent + p);
}

/** 纹理上的外框：渲染目标的纹理，或画布的纹理。 */
const inksOf = (tex: THREE.Texture | null | undefined): Ink[] | undefined => (tex ? inks.get(tex) ?? (tex.image && typeof tex.image === 'object' ? inks.get(tex.image as object) : undefined) : undefined);
function put(tex: THREE.Texture, list: Ink[]) {
  const have = inks.get(tex);
  if (have) have.push(...list); else inks.set(tex, [...list]);
}
/** 载入时画好、现在才上画面的字，算在正在画的条目头上。 */
const here = (k: Ink): string => (k.id.endsWith(INIT) ? glyphScope.id : k.id);

/** Compositor.draw 的几何：图层上的比例坐标 → 目标上的比例坐标。摆在镜头后面的点是 NaN。 */
export function placeQuad(q: Quad, o: Pick<CompositeOpts, 'scale' | 'offset' | 'transform'>, layer: readonly [number, number], target: readonly [number, number]): Quad {
  const [su, sv] = o.scale ?? [1, 1], [ou, ov] = o.offset ?? [0, 0], xf = o.transform;
  // 着色器里 uv = (画面 uv − 0.5) × scale + 0.5 + offset（y 向上），这里反过来
  let r = o.scale || o.offset ? each(q, (x, y) => [(x - 0.5 - ou) / su + 0.5, 0.5 - (0.5 - y - ov) / sv]) : q;
  if (!xf) return r;
  const [lw, lh] = xf.size ?? layer, [tw, th] = target;
  if (xf.matrix) {
    const m = xf.matrix as number[];
    return each(r, (x, y) => {
      const X = x * lw, Y = y * lh, w = m[6]! * X + m[7]! * Y + m[8]!;
      return w > 1e-9 ? [(m[0]! * X + m[1]! * Y + m[2]!) / w / tw, (m[3]! * X + m[4]! * Y + m[5]!) / w / th] : [NaN, NaN];
    });
  }
  const [px, py] = xf.position ?? [tw / 2, th / 2], [ax, ay] = xf.anchor ?? [lw / 2, lh / 2];
  const [sx, sy] = typeof xf.scale === 'number' ? [xf.scale, xf.scale] : xf.scale ?? [1, 1], a = ((xf.rotation ?? 0) * Math.PI) / 180, C = Math.cos(a), S = Math.sin(a);
  r = each(r, (x, y) => { const X = (x * lw - ax) * sx, Y = (y * lh - ay) * sy; return [(px + C * X - S * Y) / tw, (py + S * X + C * Y) / th]; });
  return r;
}

// ---- 缺字
export interface Miss { ch: string; code: string; how: string; fonts: string[]; scenes: string[]; first: number; n: number }
const INIT = ' (init)';
/** 载入时画的缺字按条目记着，场景重建时忘掉；画面里的每次查之前清掉。 */
const missInit = new Map<string, Map<string, Miss>>(), missDrawn = new Map<string, Miss>();
const covered = new Map<string, boolean>();
/** 列出来的字体里第一个是引擎登记的说了算；轮到不是引擎登记的，就是浏览器自己找字体了。 */
function has(fams: string[], ch: string): boolean {
  const key = `${fams.join('|')}\u0000${ch}`;
  let ok = covered.get(key);
  if (ok === undefined) {
    ok = false;
    for (const f of fams) { const h = hasGlyph(f, ch); if (h === null) break; if (h) { ok = true; break; } }
    covered.set(key, ok);
  }
  return ok;
}
function miss(ch: string, font: string, how: string) {
  const id = glyphScope.id, to = id.endsWith(INIT) ? missInit.get(id) ?? missInit.set(id, new Map()).get(id)! : missDrawn, k = `${ch}\u0000${how}`;
  let m = to.get(k);
  if (!m) to.set(k, (m = { ch, code: `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`, how, fonts: [], scenes: [], first: glyphScope.t, n: 0 }));
  if (!m.fonts.includes(font)) m.fonts.push(font);
  if (!m.scenes.includes(id || '?')) m.scenes.push(id || '?');
  m.n++;
}
function checkGlyphs(text: string, cssFont: string) {
  let fams: string[] | null = null;
  for (const ch of Array.from(text)) {
    if (!ch.trim() || ch.codePointAt(0)! < 0x20 || /[\u200b-\u200f\ufe0e\ufe0f]/.test(ch)) continue;
    fams ??= families(cssFont);
    if (!has(fams, ch)) miss(ch, fams.join(', '), 'Canvas2D → 系统字体');
  }
}

// ---- 场景报的警告
export interface Warning { id: string; t: number; level: 'warning' | 'error'; text: string }
let warnings: Warning[] = [];
/** 载入时的那几条留到场景重建。 */
let initWarnings: Warning[] = [];

// ---- 装上、读出来
// 下面改的是浏览器画布和引擎自己几个类的原型（运行时补丁）：检查只在专门的页面里要，不想让每个画字、叠图的地方都多一次判断，也不用场景配合。
// 哪天 Compositor、Fx、FSPass、Post 自己留了「画完一层告诉我」的口子，hookPasses 就可以撤掉；画布那几个没有别的办法。
function hookCanvas(P: Ctx2D) {
  const { fillText, strokeText, clearRect, fillRect, drawImage } = P;
  P.fillText = function (text, x, y, w) { if (on) noteText(this, text, x, y, w, false); return w === undefined ? fillText.call(this, text, x, y) : fillText.call(this, text, x, y, w); };
  P.strokeText = function (text, x, y, w) { if (on) noteText(this, text, x, y, w, true); return w === undefined ? strokeText.call(this, text, x, y) : strokeText.call(this, text, x, y, w); };
  /** 这一块被擦掉、盖住了：完全在里面的字就没了。 */
  const wipe = (c: Ctx2D, x: number, y: number, w: number, h: number) => {
    const list = inks.get(c.canvas);
    if (!list?.length) return;
    const b = boxOf(each(rect(x, y, x + w, y + h), onCanvas(c))), e = 1e-4;
    if (b[0] <= e && b[1] <= e && b[2] >= 1 - e && b[3] >= 1 - e) { list.length = 0; return; }
    const left = list.filter((k) => { const i = boxOf(k.q); return !(i[0] >= b[0] && i[1] >= b[1] && i[2] <= b[2] && i[3] <= b[3]); });
    if (left.length < list.length) inks.set(c.canvas, left);
  };
  P.clearRect = function (x, y, w, h) { if (on) wipe(this, x, y, w, h); return clearRect.call(this, x, y, w, h); };
  P.fillRect = function (x, y, w, h) {
    if (on && this.globalCompositeOperation === 'source-over' && this.globalAlpha * alphaOf(this.fillStyle) > 0.99) wipe(this, x, y, w, h);
    return fillRect.call(this, x, y, w, h);
  };
  P.drawImage = function (this: Ctx2D, img: CanvasImageSource, ...a: number[]) {
    const from = on && !free && this.globalAlpha >= 0.04 ? inks.get(img) : undefined;
    if (from?.length) {
      const { width: iw, height: ih } = img as HTMLCanvasElement;
      const [sx, sy, sw, sh, dx, dy, dw, dh] = a.length > 4 ? a as [number, number, number, number, number, number, number, number] : [0, 0, iw, ih, a[0]!, a[1]!, a[2] ?? iw, a[3] ?? ih];
      const f = onCanvas(this);
      put2D(this.canvas, from.map((k) => ({ ...k, q: each(k.q, (u, v) => f(dx + ((u * iw - sx) / sw) * dw, dy + ((v * ih - sy) / sh) * dh)) })));
    }
    return (drawImage as (this: Ctx2D, img: CanvasImageSource, ...a: number[]) => void).call(this, img, ...a);
  } as Ctx2D['drawImage'];
}
const put2D = (canvas: object, list: Ink[]) => { const have = inks.get(canvas); if (have) { if (have.length < 4000) have.push(...list); } else inks.set(canvas, list); };

/** 合成器、效果、全屏 pass 把画面从一张搬到另一张：上面的字跟着搬。 */
function hookPasses() {
  const nested = <T>(f: () => T): T => { inner++; try { return f(); } finally { inner--; } };
  const live = () => on && inner === 0;
  const { draw } = Compositor.prototype, { run } = Fx.prototype, pass = FSPass.prototype.render, post = Post.prototype.render, hudDraw = Hud.prototype.draw;
  Compositor.prototype.draw = function (r, tex, target, o = {}) {
    const go = live() && target;
    nested(() => draw.call(this, r, tex, target, o));
    if (!go) return;
    const src = inksOf(tex)?.slice();
    if (o.mode === 'replace' && !o.transform) inks.delete(target.texture);
    if (!src?.length || (o.opacity ?? 1) < 0.04) return;
    const s = rtScale(target), img = tex.image as { width?: number; height?: number } | null;
    const layer = [(img?.width || PW) / SCALE, (img?.height || PH) / SCALE] as const, size = [target.width / s, target.height / s] as const;
    put(target.texture, src.map((k) => ({ ...k, id: here(k), q: placeQuad(k.q, o, layer, size) })).filter((k) => k.q.every(Number.isFinite)));
  };
  Fx.prototype.run = function (...a) {
    const go = live(), src = go ? inksOf(a[1])?.slice() : undefined;
    nested(() => run.apply(this, a));
    if (go) inks.set(a[2].texture, src ?? []);
  };
  FSPass.prototype.render = function (r, target, clear) {
    const go = live() && target;
    let from: Ink[] = [];
    if (go) for (const u of Object.values(this.u)) {
      const tex = u.value as THREE.Texture | null, img = (tex?.isTexture && tex.image) as { width?: number; height?: number } | null, list = img ? inksOf(tex) : undefined;
      // （和目标一样长宽比的才当成铺满全幅；小贴图被采到哪里，这里不知道）
      if (list?.length && Math.abs((img!.width! * target.height) / (img!.height! * target.width) - 1) < 0.02) from = [...from, ...list.map((k) => ({ ...k, id: here(k) }))];
    }
    pass.call(this, r, target, clear);
    if (!go) return;
    if (clear || this.mat.blending === THREE.NoBlending) inks.delete(target.texture);
    if (from.length) put(target.texture, from);
  };
  // 后期进来的就是这一帧的画面，到这里位置都定了
  Post.prototype.render = function (this: Post, ...a: Parameters<typeof post>) {
    if (live()) for (const x of a as unknown[]) if ((x as THREE.Texture | null)?.isTexture) shown.push(...(inksOf(x as THREE.Texture) ?? []));
    return nested(() => post.apply(this, a));
  } as typeof post;
  Hud.prototype.draw = function (...a) { hud++; try { return hudDraw.apply(this, a); } finally { hud--; } };
}

/** 装上检查（场景载入之前调一次）。 */
export function installWatch(renderer: THREE.WebGLRenderer) {
  if (installed) return;
  installed = on = true;
  hookCanvas(CanvasRenderingContext2D.prototype);
  if (typeof OffscreenCanvasRenderingContext2D !== 'undefined') hookCanvas(OffscreenCanvasRenderingContext2D.prototype as unknown as Ctx2D);
  hookPasses();
  const clear = renderer.clear;
  renderer.clear = function (color = true, ...a) { const rt = renderer.getRenderTarget(); if (color && rt) inks.delete(rt.texture); return clear.call(renderer, color, ...a); };
  outlineMiss.hook = (ch, family) => miss(ch, family, '轮廓 → 空白');
  // 场景（重新）建起来的时候引擎把 id 设成「条目 (init)」：上一版载入时的记录作废
  let id = glyphScope.id;
  Object.defineProperty(glyphScope, 'id', {
    configurable: true, enumerable: true, get: () => id,
    set(v: string) { id = v; if (v.endsWith(INIT)) { missInit.delete(v); initWarnings = initWarnings.filter((w) => w.id !== v); } },
  });
  for (const [name, level] of [['warn', 'warning'], ['error', 'error']] as const) {
    const say = console[name].bind(console);
    console[name] = (...a: unknown[]) => {
      say(...a);
      const w: Warning = { id, t: glyphScope.t, level, text: a.map((x) => (x instanceof Error ? x.stack ?? x.message : String(x))).join(' ') };
      (id.endsWith(INIT) ? initWarnings : warnings).push(w);
    };
  }
}
/** 先不记（量速度时）；没装过的不受影响。 */
export function pauseWatch(p: boolean) { on = installed && !p; }

/** 从头记：清掉上次的缺字和警告（载入时的那些还留着）。 */
export function resetWatch() { missDrawn.clear(); warnings = []; }
/** 渲一帧之前调。 */
export function beginFrame() { loose = []; shown = []; }
/** 刚渲的这一帧上的字和主体（占画面的比例）；同一处经过几张图叠了几遍的只留一份。 */
export function frameInks(): Ink[] {
  const seen = new Set<string>(), out: Ink[] = [];
  for (const k of [...shown, ...loose]) {
    const key = `${k.on}|${k.k}|${k.name ?? ''}|${k.q.map((v) => v.toFixed(4)).join()}`;
    if (!seen.has(key)) { seen.add(key); out.push(k); }
  }
  return out;
}
/** 缺的字，最常出现的在前。`ids`：载入时画的只算这些条目的；不给就全算。 */
export function missing(ids?: ReadonlySet<string>): Miss[] {
  const all = new Map<string, Miss>();
  const add = (m: Miss) => {
    const k = `${m.ch}\u0000${m.how}`, a = all.get(k);
    if (!a) { all.set(k, { ...m, fonts: [...m.fonts], scenes: [...m.scenes] }); return; }
    a.n += m.n; a.first = Math.min(a.first, m.first); a.fonts = [...new Set([...a.fonts, ...m.fonts])]; a.scenes = [...new Set([...a.scenes, ...m.scenes])];
  };
  for (const [id, ms] of missInit) if (!ids || ids.has(id.slice(0, -INIT.length))) for (const m of ms.values()) add(m);
  for (const m of missDrawn.values()) add(m);
  return [...all.values()].sort((a, b) => b.n - a.n);
}
/** 场景载入时和这一轮里打到控制台的警告、错误。 */
export const warned = (): Warning[] => [...initWarnings, ...warnings];
