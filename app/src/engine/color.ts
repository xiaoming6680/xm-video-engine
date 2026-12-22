// 颜色：CSS 颜色字符串和数之间的换算。全引擎只有这一份解析，要认颜色都从这里拿，不要各写各的。
//
//   srgb('#e4001c')           → [0.894, 0, 0.11]        显示值 0–1（看起来的值：调色、比较、Canvas 用）
//   linear('#e4001c')         → [0.776, 0, 0.011]       线性值 0–1（着色器、渲染目标、灯光用）
//   parseColor('#e4001c80')   → [0.894, 0, 0.11, 0.5]   显示值加不透明度；认不出来是 null
//   fade('#e4001c', 0.3)      → 'rgba(228,0,28,0.3)'    给 Canvas 2D：同一个颜色换个不透明度
//   css([0.776, 0, 0.011])    → 'rgb(228,0,28)'         线性值变回 CSS（第四个数是不透明度）
//   mixColor('#f00', '#00f', 0.5)                       按光混（在线性值上混），中间不发灰
//
// 认得的写法：#rgb、#rgba、#rrggbb、#rrggbbaa（# 可以不写）、rgb() / rgba()（逗号或空格隔开，数或百分比）、hsl()、
// CSS 颜色名、transparent。项目调色板的键名（'signal' 这类）不在这里认，见 palette.ts 的 rgba()。
import { Color, SRGBColorSpace } from 'three';

export type RGB = [number, number, number];
export type RGBA = [number, number, number, number];

/** 一个通道：显示值（sRGB）→ 线性值，都是 0–1。 */
export const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
/** 一个通道：线性值 → 显示值（sRGB），都是 0–1。 */
export const toSrgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

const HEX = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NUM = String.raw`([+-]?[\d.]+%?)`;
const RGB_FN = new RegExp(String.raw`^rgba?\(\s*${NUM}[\s,]+${NUM}[\s,]+${NUM}(?:[\s,/]+${NUM})?\s*\)$`, 'i');
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** '50%' → 0.5；不带百分号的除以 full。 */
const part = (s: string, full: number) => clamp01(s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s) / full);

function parse(str: string): RGBA | null {
  const hex = HEX.exec(str)?.[1];
  if (hex) {
    const h = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex;
    const at = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
    return [at(0), at(2), at(4), h.length === 8 ? at(6) : 1];
  }
  const m = RGB_FN.exec(str);
  if (m) return [part(m[1]!, 255), part(m[2]!, 255), part(m[3]!, 255), m[4] === undefined ? 1 : part(m[4], 1)];
  if (str === 'transparent') return [0, 0, 0, 0];
  if (Object.hasOwn(Color.NAMES, str) || /^hsla?\(/.test(str)) {
    const c = new Color().setStyle(str).getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);
    return [c.r, c.g, c.b, 1];
  }
  return null;
}

// 同一个颜色每帧要问很多遍：记住结果（逐帧变的 rgba(…) 会越积越多，满了就清空重来）
const seen = new Map<string, RGBA | null>();
/** CSS 颜色 → 显示值 [r, g, b, a]（0–1）；认不出来返回 null。 */
export function parseColor(str: string): RGBA | null {
  let c = seen.get(str);
  if (c === undefined) {
    c = parse(str.trim().toLowerCase());
    if (seen.size >= 1024) seen.clear();
    seen.set(str, c);
  }
  return c ? [...c] : null;
}
function must(str: string): RGBA {
  const c = parseColor(str);
  if (!c) throw new Error(`认不出的颜色「${str}」：可以写 #rrggbb、rgb(…)、hsl(…) 或 CSS 颜色名`);
  return c;
}

/** CSS 颜色 → 显示值 0–1（不看不透明度）；认不出来就报错。 */
export function srgb(str: string): RGB { const [r, g, b] = must(str); return [r, g, b]; }
/** CSS 颜色 → 线性值 0–1（不看不透明度）：着色器的 uniform、合成器的 tint、清屏颜色都用它；认不出来就报错。 */
export function linear(str: string): RGB { const [r, g, b] = must(str); return [toLinear(r), toLinear(g), toLinear(b)]; }

const byte = (v: number) => Math.round(255 * clamp01(v));
/** 同一个颜色换成不透明度 a（原来带的不透明度不算）；认不出来的原样返回，交给 Canvas 自己处理。 */
export function fade(str: string, a: number): string {
  const c = parseColor(str);
  return c ? `rgba(${byte(c[0])},${byte(c[1])},${byte(c[2])},${a})` : str;
}
/** 线性值 [r, g, b] 或 [r, g, b, a] → CSS 颜色（超出 0–1 的截断）。 */
export function css(c: readonly number[]): string {
  const [r, g, b] = [0, 1, 2].map((i) => byte(toSrgb(c[i] ?? 0)));
  return c.length > 3 ? `rgba(${r},${g},${b},${+c[3]!.toFixed(4)})` : `rgb(${r},${g},${b})`;
}
/** 两个颜色按光混（线性）：u = 0 是 a，1 是 b。 */
export function mixColor(a: string, b: string, u: number): string {
  const A = linear(a), B = linear(b);
  return css(A.map((x, i) => x + (B[i]! - x) * u));
}
