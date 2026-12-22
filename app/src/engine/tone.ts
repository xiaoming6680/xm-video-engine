// 量一帧画面的明暗：亮度分位、色度，和「黑位抬高」「高光不到顶」的判断（render.ts tone 用；网页里按需载入）。
// 只看分位、不看平均：均值对上了，明暗可能已经压扁。两样不算在内：遮幅的黑边（上下或左右一样宽的纯黑）、细小的亮白（字）。

export interface Tone {
  /** 亮度（显示值 0–1）的分位：最暗的 1%、5% …… 最亮的 1%。 */
  p1: number; p5: number; p25: number; p50: number; p75: number; p95: number; p99: number;
  /** 色度：每个像素最大通道减最小通道，取平均（0 = 全灰）。 */
  chroma: number;
  /** 算进去的像素占整幅多少。 */
  used: number;
}
export interface ToneLimits { black: number; white: number }
/** 黑位高过 black、最亮处低于 white 就报。0.06 ≈ 8 位的 15，0.8 ≈ 204。 */
export const TONE_LIMITS: ToneLimits = { black: 0.06, white: 0.8 };

const SMALL = 320;
/** 按面积缩到 SMALL 宽（RGB，0–1）。 */
function shrink(px: Uint8Array, w: number, h: number) {
  const sw = Math.min(SMALL, w), sh = Math.max(1, Math.round((h * sw) / w)), out = new Float32Array(sw * sh * 3);
  for (let y = 0; y < sh; y++) {
    const y0 = Math.floor((y * h) / sh), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / sh));
    for (let x = 0; x < sw; x++) {
      const x0 = Math.floor((x * w) / sw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / sw));
      let r = 0, g = 0, b = 0;
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) { const k = (j * w + i) * 4; r += px[k]!; g += px[k + 1]!; b += px[k + 2]!; }
      const n = (x1 - x0) * (y1 - y0) * 255, o = (y * sw + x) * 3;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
    }
  }
  return { px: out, w: sw, h: sh };
}
/** 遮幅里面的画面：从两头往里数整行、整列纯黑的，取两头里窄的那个（只有一头黑，是画面自己暗，不裁）。 */
function inside(lum: Float32Array, w: number, h: number) {
  const dark = (n: number, at: (i: number) => number) => { for (let i = 0; i < n; i++) if (at(i) > 6 / 255) return false; return true; };
  const row = (y: number) => dark(w, (i) => lum[y * w + i]!), col = (x: number) => dark(h, (i) => lum[i * w + x]!);
  const bar = (n: number, black: (i: number) => boolean) => { let k = 0; while (k < n / 2 - 1 && black(k) && black(n - 1 - k)) k++; return k; };
  const y = bar(h, row), x = bar(w, col);
  return { top: y, bottom: h - y, left: x, right: w - x };
}
/** 细小的亮白：自己很白、周围 9 × 9 平均不亮，多半是字。 */
function isInk(low: Float32Array, w: number, h: number, x: number, y: number) {
  if (low[y * w + x]! < 0.65) return false;
  let s = 0, n = 0;
  for (let j = Math.max(0, y - 4); j <= Math.min(h - 1, y + 4); j++) for (let i = Math.max(0, x - 4); i <= Math.min(w - 1, x + 4); i++) { s += low[j * w + i]!; n++; }
  return s / n < 0.47;
}

/** 几帧（RGBA，每帧 w × h）合在一起量。整幅都是黑的返回 null。 */
export function toneOf(frames: readonly Uint8Array[], w: number, h: number): Tone | null {
  const Y: number[] = [];
  let chroma = 0, total = 0;
  for (const f of frames) {
    const s = shrink(f, w, h), n = s.w * s.h, lum = new Float32Array(n), low = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const r = s.px[i * 3]!, g = s.px[i * 3 + 1]!, b = s.px[i * 3 + 2]!;
      lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b; low[i] = Math.min(r, g, b);
    }
    total += n;
    const B = inside(lum, s.w, s.h);
    for (let y = B.top; y < B.bottom; y++) for (let x = B.left; x < B.right; x++) {
      if (isInk(low, s.w, s.h, x, y)) continue;
      const i = y * s.w + x;
      Y.push(lum[i]!); chroma += Math.max(s.px[i * 3]!, s.px[i * 3 + 1]!, s.px[i * 3 + 2]!) - low[i]!;
    }
  }
  Y.sort((a, b) => a - b);
  if (!Y.length || Y[Y.length - 1]! < 6 / 255) return null;
  const at = (q: number) => Y[Math.min(Y.length - 1, Math.floor(q * Y.length))]!;
  return { p1: at(0.01), p5: at(0.05), p25: at(0.25), p50: at(0.5), p75: at(0.75), p95: at(0.95), p99: at(0.99), chroma: chroma / Y.length, used: Y.length / total };
}

/** 发灰的地方，说成人话；没有问题是空的。 */
export function toneIssues(t: Tone, lim: ToneLimits = TONE_LIMITS): string[] {
  const out: string[] = [];
  if (t.p1 > lim.black) out.push(`黑位抬高：最暗的 1% 在 ${t.p1.toFixed(3)}，高过 ${lim.black}`);
  if (t.p99 < lim.white) out.push(`高光不到顶：最亮的 1% 在 ${t.p99.toFixed(3)}，不到 ${lim.white}（字不算）`);
  return out;
}
