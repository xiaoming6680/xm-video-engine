// 拼图：把一串时刻各渲一帧，缩小排在一张图里（render.ts sheet、look）。
import type { Failure } from './frames';
import type { Job } from './job';

declare const window: any; // page.evaluate 里跑的那段用：__pdoom 是 main.ts 的导出接口

export interface Cell { t: number; label: string; /** 有问题的：红框。 */ bad?: boolean }
export interface Group { /** 这一组上面写一行字；没有就不写。 */ title?: string; cells: Cell[] }

/** 渲、拼、编成 PNG。每组另起一行；`long`：每格长边多少像素。failures：哪一刻、哪个条目、什么错。 */
export async function contactSheet(job: Job, groups: Group[], cols: number, long: number): Promise<{ png: Uint8Array; failures: (Failure & { t: number })[] }> {
  const n = groups.reduce((s, g) => s + g.cells.length, 0);
  const r = await job.ask(`拼图（${n} 格）`, () => job.page.evaluate(async ({ groups, cols, long }) => {
    const P = window.__pdoom, src = document.getElementById('c') as HTMLCanvasElement;
    const W = P.width / P.scale, H = P.height / P.scale, k = long / Math.max(W, H), cw = Math.round(W * k), ch = Math.round(H * k), pad = 4, lab = 18, head = 24;
    const wide = Math.min(cols, Math.max(...groups.map((g) => g.cells.length)));
    const rows = (g: Group) => Math.ceil(g.cells.length / cols) * (ch + lab + pad) + (g.title ? head : 0);
    const cv = document.createElement('canvas');
    cv.width = wide * (cw + pad) + pad; cv.height = groups.reduce((s, g) => s + rows(g), 0) + pad;
    const c = cv.getContext('2d')!;
    c.imageSmoothingQuality = 'high';
    c.fillStyle = '#222'; c.fillRect(0, 0, cv.width, cv.height);
    const failures: { t: number; id: string; message: string }[] = [];
    let top = pad;
    for (const g of groups) {
      if (g.title) { c.fillStyle = '#fff'; c.font = '600 15px sans-serif'; c.fillText(g.title, pad + 2, top + 17); top += head; }
      for (const [i, cell] of g.cells.entries()) {
        // （await：要用的场景没载入、要逐帧载素材的，等它画好）
        await P.still(cell.t);
        for (const f of P.failures) failures.push({ t: cell.t, ...f });
        const x = pad + (i % cols) * (cw + pad), y = top + Math.floor(i / cols) * (ch + lab + pad);
        c.drawImage(src, x, y + lab, cw, ch);
        c.fillStyle = cell.bad ? '#ff6b5e' : '#ddd'; c.font = '13px monospace'; c.fillText(cell.label, x + 2, y + 13);
        if (cell.bad) { c.strokeStyle = '#ff3b2f'; c.lineWidth = 3; c.strokeRect(x + 1.5, y + lab + 1.5, cw - 3, ch - 3); }
      }
      top += Math.ceil(g.cells.length / cols) * (ch + lab + pad);
    }
    return { url: cv.toDataURL('image/png'), failures };
  }, { groups, cols, long }), 1 + n / 30);
  return { png: Buffer.from(r.url.slice(r.url.indexOf(',') + 1), 'base64'), failures: r.failures };
}
