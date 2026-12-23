// 从页面收帧、存成 PNG：render.ts stills 和常驻预览（serve.ts）共用。
//
// 页面把原始像素直接发到本机的一个端口（src/engine/framestream.ts），这边用 Bun 自带的 libdeflate 编码，1080p 一张几十毫秒。让浏览器自己编、
// 再转成文字传出来要四五百毫秒，反复看图时大半时间都花在那上面。
import type { Page } from 'playwright-core';
import type { FrameFormat } from '../src/engine/readback';

declare const window: any; // page.evaluate 里跑的那段用：__pdoom 是 main.ts 的导出接口

/** 一帧里出错的地方（Engine.failures）：哪个条目、什么错。 */
export interface Failure { id: string; message: string }
export interface Still { png: Uint8Array; samples: number; failures: Failure[] }
export type Samples = number | { min: number; max: number; tol: number };
/** 显卡上的东西没了（WebGL 上下文丢失）：这一页再也画不出东西，要重新载入。 */
export class ContextLost extends Error {}

/** 像素 → PNG。rgba：从下到上，每像素 4 字节（WebGL 读回来的样子；成片不透明，不存透明度）；rgb24：从上到下，每像素 3 字节（src/engine/readback.ts）。 */
export function encodePng(px: Uint8Array, w: number, h: number, format: FrameFormat = 'rgba'): Uint8Array {
  // 每行前面一个字节是滤波方式，0 = 不滤波：带颗粒的画面滤波省不了多少，还慢
  const rows = new Uint8Array((w * 3 + 1) * h);
  if (format === 'rgb24') for (let y = 0; y < h; y++) rows.set(px.subarray(y * w * 3, (y + 1) * w * 3), y * (w * 3 + 1) + 1);
  else for (let y = 0, d = 0; y < h; y++) {
    d++;
    for (let s = (h - 1 - y) * w * 4, end = s + w * 4; s < end; s += 4, d += 3) { rows[d] = px[s]!; rows[d + 1] = px[s + 1]!; rows[d + 2] = px[s + 2]!; }
  }
  const deflated = Bun.deflateSync(rows, { library: 'libdeflate', level: 1 });
  // PNG 里要的是 zlib 格式：两个字节的头 + 压缩数据 + 原始数据的 Adler-32
  const z = new Uint8Array(deflated.length + 6);
  z.set([0x78, 0x01]); z.set(deflated, 2); new DataView(z.buffer).setUint32(z.length - 4, Bun.hash.adler32(rows));
  const head = new Uint8Array(13), size = new DataView(head.buffer);
  size.setUint32(0, w); size.setUint32(4, h); head.set([8, 2], 8); // 每通道 8 位，RGB
  const chunk = (type: string, data: Uint8Array) => {
    const b = new Uint8Array(12 + data.length), v = new DataView(b.buffer);
    v.setUint32(0, data.length); b.set(new TextEncoder().encode(type), 4); b.set(data, 8);
    v.setUint32(8 + data.length, Bun.hash.crc32(b.subarray(4, 8 + data.length)));
    return b;
  };
  return Buffer.concat([Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), chunk('IHDR', head), chunk('IDAT', z), chunk('IEND', new Uint8Array())]);
}

/** 每像素几个字节。 */
export const frameBytes = (f: FrameFormat) => (f === 'rgb24' ? 3 : 4);

/** 错误说明的第一行，加上出错的是哪个文件里的哪个函数。 */
export function brief(message: string): string {
  const at = /\n\s+at (\S+) \(?https?:\/\/[^/]+\/(src\/[^?:)]+)/.exec(message);
  return `${message.split('\n')[0]}${at ? `（${at[2]} 的 ${at[1]}）` : ''}`;
}

export interface FrameGrabber {
  /** 渲 t 这一刻（要用的场景没载入就先载），收回来编成 PNG。场景出错的照样有图，错在 failures 里。 */
  still(t: number, samples?: Samples, shutter?: number): Promise<Still>;
  stop(): void;
}
/** 开一个收帧的端口；一次收一帧。 */
export function grabber(page: Page): FrameGrabber {
  const key = `/${crypto.randomUUID()}`; // 别的网页猜不到这个地址
  let got: Uint8Array | null = null;
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, srv) { return new URL(req.url).pathname === key && srv.upgrade(req) ? undefined : new Response(null, { status: 404 }); },
    websocket: {
      maxPayloadLength: 1 << 28, // 8K 一帧 133 MB
      message(ws, m) { got = m as Uint8Array; ws.send('ok'); },
    },
  });
  return {
    async still(t, samples = 1, shutter = 0.5) {
      got = null;
      const r = await page.evaluate(async ([x, s, sh, url]) => {
        const P = window.__pdoom;
        try {
          const k: number = await P.still(x, s, sh);
          await P.send(url);
          return { k, w: P.width as number, h: P.height as number, format: P.format as 'rgb24' | 'rgba', failures: P.failures as Failure[], lost: P.contextLost() != null };
        } catch (e) {
          if (P.contextLost() != null) return { lost: true as const };
          throw e;
        }
      }, [t, samples, shutter, `ws://127.0.0.1:${server.port}${key}`] as const);
      if (r.lost) throw new ContextLost('显卡的 WebGL 上下文丢失');
      const px = got as Uint8Array | null;
      const bytes = r.w * r.h * frameBytes(r.format);
      if (!px || px.length !== bytes) throw new Error(`像素没有收全：${px?.length ?? 0} 字节，应有 ${bytes}`);
      return { png: encodePng(px, r.w, r.h, r.format), samples: r.k, failures: r.failures };
    },
    stop: () => void server.stop(true),
  };
}
