// 把一帧一帧的原始像素发给渲染脚本（scripts/video.ts、frames.ts）的 WebSocket。
//
// 经过一个 SharedWorker 发，不在页面里直接发：驱动浏览器的 Playwright 会监听页面和普通 Worker 的网络，每发一帧它都把整帧转成文字再抄
// 一份，1080p 一帧要一百来毫秒；SharedWorker 的网络它不管。
// 缓冲区是交出去、用完再还回来的，不复制；`lanes` 条连接轮流发，第 n 帧总在第 n % lanes 条上，收的一端照这个顺序拼回来。
// 1080p 每帧 25 毫秒 → 9 毫秒（一条连接、整块复制、带透明度 → 两条、交出去、不带透明度）。
export class FrameStream {
  /** 发出去几帧、对方确认收下几帧。 */
  sent = 0;
  acked = 0;
  private error: Error | null = null;
  private wake: (() => void)[] = [];
  private spare: ArrayBuffer[] = [];
  private constructor(private port: MessagePort) {}

  static async open(url: string, lanes = 1): Promise<FrameStream> {
    const worker = new SharedWorker(new URL('./framestream.worker.ts', import.meta.url), { type: 'module' }), { port } = worker;
    const s = new FrameStream(port);
    let opened = 0;
    worker.onerror = () => port.onmessage!(new MessageEvent('message', { data: { error: '发帧用的 SharedWorker 没有载入成功' } }));
    port.onmessage = (e: MessageEvent<{ open?: true; ack?: true; back?: ArrayBuffer; error?: string }>) => {
      if (e.data.open) opened++;
      if (e.data.ack) s.acked++;
      if (e.data.back) s.spare.push(e.data.back);
      if (e.data.error) s.error = new Error(e.data.error);
      const w = s.wake; s.wake = [];
      for (const f of w) f();
    };
    port.postMessage({ url, lanes });
    await s.until(() => opened >= lanes);
    return s;
  }

  private async until(ok: () => boolean) {
    while (!ok()) {
      if (this.error) throw this.error;
      await new Promise<void>((r) => { this.wake.push(r); });
    }
  }
  /** 一块 `bytes` 大的缓冲区：还回来的旧的，没有就新开。 */
  buffer(bytes: number): Uint8Array<ArrayBuffer> {
    for (let b = this.spare.pop(); b; b = this.spare.pop()) if (b.byteLength === bytes) return new Uint8Array(b);
    return new Uint8Array(bytes);
  }
  /** 发一帧，缓冲区从此归这边，不能再用；还没确认的到了 `inflight` 帧就先等着，编码跟不上时不会在内存里越堆越多。 */
  async send(px: Uint8Array<ArrayBuffer>, inflight = 1): Promise<void> {
    await this.until(() => this.sent - this.acked < inflight);
    this.port.postMessage({ px: px.buffer }, [px.buffer]);
    this.sent++;
  }
  /** 等到发出去的都确认了。 */
  flush() { return this.until(() => this.acked >= this.sent); }
  async close() { await this.flush(); this.port.postMessage({ close: true }); this.port.close(); }
}
