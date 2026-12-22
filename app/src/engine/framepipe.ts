// 把一帧一帧的原始像素发给渲染脚本（scripts/render.ts、frames.ts）的 WebSocket。
//
// 经过一个 SharedWorker 发，不在页面里直接发：驱动浏览器的 Playwright 会监听页面和普通 Worker 的网络，每发一帧它都把整帧转成文字再抄
// 一份，1080p 一帧要一百来毫秒，导出就卡在这上面；SharedWorker 的网络它不管，一帧十几毫秒。
export class FramePipe {
  /** 发出去几帧、对方确认收下几帧。 */
  sent = 0;
  acked = 0;
  private error: Error | null = null;
  private wake: (() => void)[] = [];
  private constructor(private port: MessagePort) {}

  static async open(url: string): Promise<FramePipe> {
    const worker = new SharedWorker(new URL('./framepipe.worker.ts', import.meta.url), { type: 'module' }), { port } = worker;
    const pipe = new FramePipe(port);
    let opened = false;
    worker.onerror = () => port.onmessage!(new MessageEvent('message', { data: { error: '发帧用的 SharedWorker 没有载入成功' } }));
    port.onmessage = (e: MessageEvent<{ open?: true; acked?: number; error?: string }>) => {
      if (e.data.open) opened = true;
      if (e.data.acked !== undefined) pipe.acked = e.data.acked;
      if (e.data.error) pipe.error = new Error(e.data.error);
      const w = pipe.wake; pipe.wake = [];
      for (const f of w) f();
    };
    port.postMessage(url);
    await pipe.until(() => opened);
    return pipe;
  }

  private async until(ok: () => boolean) {
    while (!ok()) {
      if (this.error) throw this.error;
      await new Promise<void>((r) => { this.wake.push(r); });
    }
  }
  /** 发一帧（马上抄走，缓冲区可以接着用）；还没确认的到了 `inflight` 帧就先等着，编码跟不上时不会在内存里越堆越多。 */
  async send(px: Uint8Array, inflight = 1): Promise<void> {
    await this.until(() => this.sent - this.acked < inflight);
    this.port.postMessage(px);
    this.sent++;
  }
  /** 等到发出去的都确认了。 */
  flush() { return this.until(() => this.acked >= this.sent); }
  async close() { await this.flush(); this.port.postMessage(null); this.port.close(); }
}
