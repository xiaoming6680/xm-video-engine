// 导出视频：页面逐帧渲、把像素发过来，这边交给 ffmpeg 编码（render.ts video、beatcheck、animatic）。
import path from 'node:path';
import type { Page } from 'playwright-core';
import { AAC, config } from './common';
import { encodeArgs, type Encoder } from './encoder';
import { frameBytes, type Samples } from './frames';
import type { FrameFormat } from '../src/engine/readback';

declare const window: any; // page.evaluate 里跑的那段用：__pdoom 是 main.ts 的导出接口

export interface VideoOptions {
  ffmpeg: string;
  from: number; to: number; fps: number;
  samples: Samples; shutter: number;
  out: string;
  /** 输出尺寸（像素）。 */
  size: readonly [number, number];
  encoder: Encoder;
  crf: string; preset?: string; x264: string;
  /** 只给自己看结构的片子（beatcheck、animatic）：编码求快。 */
  quick: boolean;
  /** 歌的文件和滤镜；不要声音就是 null。 */
  audio: { file: string; filter: string } | null;
  /** ffmpeg 一起来就交出去：中途被停也收得掉。 */
  started(pid: number): void;
}
const LANES = 2, INFLIGHT = 6;

/** 返回渲了几帧、花了几秒、每种子帧数各几帧。 */
export async function exportVideo(page: Page, o: VideoOptions): Promise<{ frames: number; seconds: number; used: Record<string, number> }> {
  const format: FrameFormat = await page.evaluate(() => window.__pdoom.format), [w, h] = o.size, bytes = w * h * frameBytes(format);
  const args = [o.ffmpeg, '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', format, '-s', `${w}x${h}`, '-r', String(o.fps), '-i', 'pipe:0'];
  if (o.audio) args.push('-ss', String(o.from), '-t', String(o.to - o.from), '-i', o.audio.file);
  // 帧是 sRGB（最后一步的 toSRGB）：按 BT.709 的矩阵换算并打上标签。不写的话 ffmpeg 用 BT.601 换算，播放器和平台却把没标的高清当 BT.709 解，
  // 每个颜色都会偏。用 setparams：-color_* 那几个输出选项到不了码流里
  args.push('-vf', `${format === 'rgba' ? 'vflip,' : ''}scale=out_color_matrix=bt709,setparams=color_primaries=bt709:color_trc=bt709`, ...encodeArgs(o.encoder, o));
  if (o.audio) args.push(...(o.audio.filter ? ['-af', o.audio.filter] : []), ...AAC, '-shortest');
  args.push('-movflags', '+faststart', o.out);
  const ff = Bun.spawn(args, { stdin: 'pipe', stdout: 'inherit', stderr: 'pipe' });
  o.started(ff.pid);
  // （边读边留最后几行：编码出错时说得出原因）
  let said = '';
  const listen = (async () => { const d = new TextDecoder(); for await (const c of ff.stderr) said = (said + d.decode(c, { stream: true })).slice(-4000); })();

  const total = Math.round(o.to * o.fps) - Math.round(o.from * o.fps), t0 = performance.now(), key = `/${crypto.randomUUID()}`;
  let frames = 0, failed: Error | null = null, wake = () => {};
  // 第 n 帧在第 n % LANES 条连接上：每条连接自己是有序的，轮着取就是原来的顺序
  const lanes = Array.from({ length: LANES }, () => [] as { px: Uint8Array; done: () => void }[]);
  let writing = false;
  async function drain() {
    if (writing) return;
    writing = true;
    try {
      for (let next = lanes[frames % LANES]!.shift(); next; next = lanes[frames % LANES]!.shift()) {
        if (next.px.length !== bytes) throw new Error(`第 ${frames} 帧收到 ${next.px.length} 字节，应有 ${bytes}`);
        ff.stdin.write(next.px);
        await ff.stdin.flush();
        frames++;
        next.done();
        if (frames % 60 === 0 || frames === total) {
          const el = (performance.now() - t0) / 1000;
          process.stdout.write(`\r${frames}/${total} 帧  ${(frames / el).toFixed(1)} fps  还要 ${((total - frames) / (frames / el)).toFixed(0)} 秒   `);
        }
      }
    } catch (e) { failed = e as Error; }
    writing = false;
    wake();
  }
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, srv) {
      const u = new URL(req.url);
      return u.pathname === key && srv.upgrade(req, { data: { lane: +(u.searchParams.get('lane') ?? 0) } }) ? undefined : new Response(null, { status: 404 });
    },
    websocket: {
      data: {} as { lane: number },
      maxPayloadLength: Math.max(64 << 20, bytes + 1024),
      // 编码收下了才回话：页面最多比编码快几帧，4K 编得慢也不会在内存里越堆越多
      message(ws, m) { lanes[ws.data.lane]!.push({ px: m as Uint8Array, done: () => { ws.send('ok'); } }); void drain(); },
    },
  });
  // ffmpeg 中途没了：别傻等
  const gone = ff.exited.then(async (code) => { await listen; if (frames < total) throw new Error(`ffmpeg 提前退出（${code}）：${said.trim() || '没有说原因'}`); });
  const used: Record<string, number> = await Promise.race([
    (async () => {
      const u = await page.evaluate((x) => window.__pdoom.stream(x), { from: o.from, to: o.to, fps: o.fps, ws: `ws://127.0.0.1:${server.port}${key}`, lanes: LANES, samples: o.samples, shutter: o.shutter, inflight: INFLIGHT });
      while (frames < total && !failed) await new Promise<void>((r) => { wake = r; });
      if (failed) throw failed;
      return u;
    })(),
    gone.then(() => new Promise<never>(() => {})),
  ]);
  ff.stdin.end();
  await ff.exited;
  await listen;
  server.stop();
  if (ff.exitCode !== 0) throw new Error(`编码失败（ffmpeg 退出码 ${ff.exitCode}）：${said.trim()}`);
  if (said.trim()) console.error(said.trim());
  return { frames, seconds: (performance.now() - t0) / 1000, used };
}

/** 默认的输出位置：成片用 config.ts 的 OUT，确认片各有各的。 */
export const defaultOut = (root: string, mode: string) => path.join(root, mode === 'beatcheck' ? 'out/check/beatcheck.mp4' : mode === 'animatic' ? 'out/animatic/animatic.mp4' : config.OUT);
