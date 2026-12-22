// 文字测试用的假浏览器：量字用 public/fonts 里真字体的宽度（opentype.js 读），画的动作记下来给测试看。不是测试文件，被 text*.test.ts 引用。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { font, loadFonts, ot, splitFace } from '../src/engine/type';

const FONTS = path.resolve(import.meta.dir, '../public/fonts');

/** 只记折线的 Path2D：够 pathops 的并轮廓用。 */
export class FakePath {
  subs: { x: number; y: number }[][] = [];
  rects: number[][] = [];
  moveTo(x: number, y: number) { this.subs.push([{ x, y }]); }
  lineTo(x: number, y: number) { this.subs[this.subs.length - 1]!.push({ x, y }); }
  closePath() { /* 判断里外时本来就按闭合算 */ }
  rect(x: number, y: number, w: number, h: number) { this.rects.push([x, y, w, h]); this.subs.push([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]); }
  addPath(p: FakePath, m: Partial<Record<'a' | 'b' | 'c' | 'd' | 'e' | 'f', number>> = {}) {
    const { a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 } = m;
    for (const s of p.subs) this.subs.push(s.map((q) => ({ x: a * q.x + c * q.y + e, y: b * q.x + d * q.y + f })));
  }
  winding(x: number, y: number) {
    let w = 0;
    for (const s of this.subs) s.forEach((p, i) => {
      const q = s[(i + 1) % s.length]!, up = p.y <= y && q.y > y, down = p.y > y && q.y <= y;
      if ((up || down) && p.x + ((y - p.y) / (q.y - p.y)) * (q.x - p.x) > x) w += up ? 1 : -1;
    });
    return w;
  }
}

/** 一次画的动作：画了什么、当时的变换和线宽。 */
export interface Call { op: string; args: unknown[]; m: number[]; lineWidth: number; alpha: number; font: string; stroke: unknown; fill: unknown }

function glyphOf(families: string[], ch: string) {
  for (const f of families) { const o = ot(f), g = o.charToGlyph(ch); if (g.index > 0) return { o, g }; }
  const o = ot(families[0]!);
  return { o, g: o.charToGlyph(ch) };
}
function measure(css: string, text: string) {
  const m = /^(?:(\d+) )?([\d.e+-]+)px (.+)$/.exec(css)!, size = +m[2]!, wght = +(m[1] ?? 400), fams = m[3]!.split(', ').map((f) => f.replace(/"/g, ''));
  let width = 0, up = 0, down = 0;
  for (const ch of text) {
    const { o, g } = glyphOf(fams, ch), v = (o.tables as Record<string, unknown>).fvar ? { variation: { wght } } : undefined;
    const adv = v ? (o as any).variation.getTransform(g, v.variation).advanceWidth : g.advanceWidth;
    width += ((adv ?? 0) / o.unitsPerEm) * size;
    const b = g.getPath(0, 0, size, v as any, o).getBoundingBox();
    up = Math.max(up, -b.y1); down = Math.max(down, b.y2);
  }
  return { width, actualBoundingBoxAscent: up, actualBoundingBoxDescent: down };
}

/** 记账的 2D 上下文。 */
export class FakeCtx {
  calls: Call[] = [];
  clips: { path: FakePath | null; rule?: string }[] = [];
  font = '10px sans-serif'; textAlign = 'left'; textBaseline = 'alphabetic'; letterSpacing = '0px'; lineJoin = 'miter'; lineCap = 'butt';
  fillStyle: unknown = '#000'; strokeStyle: unknown = '#000'; lineWidth = 1; globalAlpha = 1; filter = 'none';
  private m = [1, 0, 0, 1, 0, 0];
  private stack: Record<string, unknown>[] = [];
  save() { const { calls, clips, stack, ...s } = this as any; this.stack.push({ ...s, m: [...this.m] }); void calls; void clips; void stack; }
  restore() { Object.assign(this, this.stack.pop()); }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number) { this.m = [a, b, c, d, e, f]; }
  transform(a: number, b: number, c: number, d: number, e: number, f: number) {
    const [A, B, C, D, E, F] = this.m as [number, number, number, number, number, number];
    this.m = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F];
  }
  translate(x: number, y: number) { this.transform(1, 0, 0, 1, x, y); }
  scale(x: number, y: number) { this.transform(x, 0, 0, y, 0, 0); }
  rotate(r: number) { this.transform(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0); }
  measureText(s: string) { return measure(this.font, s); }
  isPointInPath(p: FakePath, x: number, y: number) { return p.winding(x, y) !== 0; }
  clip(p?: FakePath | string, rule?: string) { this.clips.push(p instanceof FakePath ? { path: p, rule } : { path: null, rule: p }); }
  private log(op: string, args: unknown[]) { this.calls.push({ op, args, m: [...this.m], lineWidth: this.lineWidth, alpha: this.globalAlpha, font: this.font, stroke: this.strokeStyle, fill: this.fillStyle }); }
  fillText(...a: unknown[]) { this.log('fillText', a); }
  strokeText(...a: unknown[]) { this.log('strokeText', a); }
  fill(...a: unknown[]) { this.log('fill', a); }
  stroke(...a: unknown[]) { this.log('stroke', a); }
  fillRect(...a: unknown[]) { this.log('fillRect', a); }
  strokeRect(...a: unknown[]) { this.log('strokeRect', a); }
  beginPath() { /* 只看画了几笔，不看形状 */ }
  moveTo() { /* 同上 */ }
  lineTo() { /* 同上 */ }
  closePath() { /* 同上 */ }
  rect() { /* 同上 */ }
  setLineDash() { /* 同上 */ }
}
export const ctx = () => { const f = new FakeCtx(); return { f, c: f as unknown as CanvasRenderingContext2D }; };

const g = globalThis as unknown as Record<string, unknown>;
const KEYS = ['document', 'fetch', 'FontFace', 'Path2D'] as const;
const saved = new Map<string, unknown>();

/** 装上假浏览器并载入引擎的字体；测完调 uninstall 还原，别影响同一个进程里的其他测试。broken 里的字体文件给一堆废字节。 */
export async function install(broken: string[] = []) {
  for (const k of KEYS) saved.set(k, g[k]);
  g.document = { createElement: () => ({ width: 1, height: 1, getContext: () => new FakeCtx() }), fonts: { add() { /* 不用登记 */ }, ready: Promise.resolve(), check: () => true } };
  g.fetch = async (u: string) => { const f = u.replace(/^fonts\//, ''), b = broken.includes(f) ? Buffer.from('not a font at all') : readFileSync(path.join(FONTS, f)); return { arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; };
  g.FontFace = class { async load() { return this; } };
  g.Path2D = FakePath;
  await loadFonts();
}
export function uninstall() { for (const k of KEYS) { if (saved.get(k) === undefined) delete g[k]; else g[k] = saved.get(k); } }

/** 字体里真有这个字吗（字体自己或它的中文替身）。 */
export const inFont = (face: string, ch: string) => font(face, 10).replace(/^(\d+ )?[\d.]+px /, '').split(', ').some((f) => ot(splitFace(f.replace(/"/g, ''))[0]).charToGlyphIndex(ch) > 0);
