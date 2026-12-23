// 查缺字、查出框共用的两样（framewatch.ts 用）：现在画的是哪个场景的哪一刻，和从 CSS 字体简写里拆出字体名。

/** The scene being drawn (set by the engine), so a miss can say where it happened. */
export const glyphScope = { id: '', t: 0 };

/** The family list of a CSS font shorthand ('700 48px "Archivo-1000-700", "NotoSansSC-700"' → both names). */
export function families(cssFont: string): string[] {
  const m = /(?:^|\s)[\d.]+(?:e[-+]?\d+)?(?:px|pt|em|rem|%)(?:\s*\/\s*[\d.]+\w*)?\s+(.+)$/i.exec(cssFont.trim());
  return (m ? m[1]! : cssFont).split(',').map((f) => f.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}
