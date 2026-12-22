// 常驻预览的服务端（render.ts serve）：Vite、无头浏览器、页面一直开着，shot.ts 把时刻发过来，这里出图送回去。省掉的是启动：
// 每次 stills 都要重新起服务器、起浏览器、编译着色器，十几秒；这里一张不到一秒。
//
// 改了文件不用重开：出图之前先让 Vite 把刚存盘的改动处理完（vite-hot.ts 的 /__hot/sync），等页面换上了再拍。换场景、时间线、调色不刷页面
// （src/hot.ts），改引擎文件会整页刷新一次。换了 Vite 不管的东西（素材、歌的数据、字体）用 shot.ts --fresh。
//
// 只监听 127.0.0.1；请求要带 out/.serve.json 里的口令。没人用满 --idle 分钟自己关掉（浏览器占着显存）。
//   GET  /ping                                       在不在
//   GET  /status                                     开着的是哪一页、时间线、整页载入过几次（loads）
//   POST /shot  { times, samples, shutter, fresh }     一行一个 JSON：先是 { changed, problems }，然后每个时刻一行 { t, ms, png（base64）| error, failures }
//   POST /stop
import type { Page } from 'playwright-core';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { SERVE_FILE, type ServeInfo } from './common';
import { ContextLost, grabber, type Failure, type Samples, type Still } from './frames';

export interface ShotJob { times: number[]; samples: Samples; shutter: number; fresh?: boolean }
/** /shot 送回来的一行。 */
export type ShotLine =
  | { changed: string[]; problems: Record<string, string> }
  | { t: number; ms: number; png?: string; error?: string; failures: Failure[] };

declare const window: any; // page.evaluate 里跑的那几段用：__pdoom 是 main.ts 的导出接口

export async function serve(o: { page: Page; preview: string; query: Record<string, string>; idleMin: number }): Promise<void> {
  const { page } = o, token = crypto.randomUUID(), grab = grabber(page);
  let last = Date.now(), busy = 0, loads = 1, queue: Promise<unknown> = Promise.resolve(), stop!: () => void;
  const stopped = new Promise<void>((r) => { stop = r; });

  /** 页面现在怎样；正在整页刷新时问不到，算没准备好。 */
  const state = async () => {
    try {
      return await page.evaluate(() => ({ boot: performance.timeOrigin, ready: !!window.__pdoom?.ready, error: (window.__pdoom?.error ?? null) as string | null, synced: (window.__pdoom?.synced ?? -1) as number }));
    } catch { return { boot: 0, ready: false, error: null, synced: -1 }; }
  };
  /** 等页面准备好（newer：等到比这一次更新的页面，或处理过第 n 号改动）。broken：源文件有语法错误，页面可能起不来，别傻等。 */
  async function settled(newer: { boot: number; n: number } | null, broken: boolean) {
    const t0 = performance.now();
    for (;;) {
      const s = await state();
      if (s.ready && (!newer || s.synced >= newer.n || s.boot !== newer.boot)) return;
      if (s.error) throw new Error(`页面起不来：\n${s.error}`);
      const ms = performance.now() - t0;
      if (ms > (broken ? 3000 : 120000)) throw new Error(broken ? '源文件有语法错误，页面起不来' : '等了两分钟页面还没准备好');
      await Bun.sleep(30); // 隔一会儿问一次：页面可能正在刷新，没有别的信号可等
    }
  }
  const reload = async () => { await page.reload({ waitUntil: 'commit' }); await settled(null, false); };

  /** 刚存盘的改动都换上了才回来；返回改了哪些、哪些没换上去。 */
  async function upToDate(): Promise<{ changed: string[]; problems: Record<string, string> }> {
    const before = await state();
    const r = await fetch(`${o.preview}__hot/sync`, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error(`Vite 没能处理改动：${await r.text()}`);
    if (!r.headers.get('content-type')?.includes('json')) throw new Error(`${o.preview} 没有开热更新（带着 PDOOM_NO_HMR 起的），常驻预览用不了它`);
    const { n, changed, problems } = await r.json() as { n: number; changed: string[]; problems: Record<string, string> };
    const broken = Object.keys(problems).length > 0;
    try {
      if (before.ready) await settled({ boot: before.boot, n }, broken); else await reload(); // 上次就没起来：文件改好了，重来
    } catch (e) { throw Object.assign(e as Error, { sync: { changed, problems } }); }
    const inPage: Record<string, string> = await page.evaluate(() => window.__pdoom.problems);
    for (const [f, m] of Object.entries(inPage)) problems[f] ??= m;
    return { changed, problems };
  }

  async function shoot(t: number, job: ShotJob): Promise<Still> {
    try { return await grab.still(t, job.samples, job.shutter); } catch (e) {
      if (e instanceof ContextLost) { await reload(); throw new Error('显卡的 WebGL 上下文丢失（多半是显存不够：别的渲染正占着显卡），页面已经重新载入，再拍一次试试'); }
      // 拍的时候有人改了引擎文件，页面正好整页刷新：等它起来再拍一次
      if (!/context was destroyed|navigat|Target closed/i.test(String(e))) throw e;
      await settled(null, false);
      return grab.still(t, job.samples, job.shutter);
    }
  }

  async function run(job: ShotJob, send: (l: ShotLine) => void) {
    try { if (job.fresh) await reload(); send(await upToDate()); } catch (e) {
      send((e as { sync?: ShotLine }).sync ?? { changed: [], problems: {} });
      for (const t of job.times) send({ t, ms: 0, error: (e as Error).message, failures: [] });
      return;
    }
    for (const t of job.times) {
      const t0 = performance.now(), ms = () => Math.round(performance.now() - t0);
      try {
        const r = await shoot(t, job);
        send({ t, ms: ms(), png: Buffer.from(r.png).toString('base64'), failures: r.failures });
      } catch (e) { send({ t, ms: ms(), error: (e as Error).message, failures: [] }); }
    }
  }

  const line = (x: unknown) => new TextEncoder().encode(`${JSON.stringify(x)}\n`);
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 0,
    async fetch(req) {
      if (req.headers.get('x-token') !== token) return new Response('口令不对：见 out/.serve.json', { status: 403 });
      const at = new URL(req.url).pathname;
      if (at === '/ping') return new Response('ok'); // 只问在不在：正在出图也马上答
      if (at === '/status') return Response.json({ page: o.query, loads, timeline: await page.evaluate(() => window.__pdoom.timeline) });
      if (at === '/stop' && req.method === 'POST') { setTimeout(stop, 50); return new Response('ok'); }
      if (at !== '/shot' || req.method !== 'POST') return new Response('没有这个地址', { status: 404 });
      const job = await req.json() as ShotJob;
      if (!Array.isArray(job.times) || !job.times.every((t) => Number.isFinite(t) && t >= 0)) return new Response('times 要是一串秒数', { status: 400 });
      // 只有一个页面：几个人同时要图就排队
      busy++;
      return new Response(new ReadableStream({
        start(c) {
          queue = queue.then(() => run(job, (l) => c.enqueue(line(l)))).catch((e) => console.error('出图失败', e)).finally(() => { busy--; last = Date.now(); c.close(); });
        },
      }), { headers: { 'Content-Type': 'application/x-ndjson' } });
    },
  });

  const info: ServeInfo = { pid: process.pid, port: server.port!, token, preview: o.preview, page: o.query, started: new Date().toISOString() };
  const dir = path.dirname(SERVE_FILE);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(SERVE_FILE, `${JSON.stringify(info, null, 1)}\n`, 'utf8');
  const tidy = () => { try { rmSync(SERVE_FILE, { force: true }); } catch { /* 正被别人读着：留着也不碍事，那边问不到就当没开 */ } };
  process.on('exit', tidy);
  const idle = setInterval(() => { if (o.idleMin > 0 && !busy && Date.now() - last > o.idleMin * 60000) { console.log(`${o.idleMin} 分钟没人用，关掉`); stop(); } }, 5000);
  page.on('close', stop);
  page.on('crash', () => { console.error('页面崩溃（多半是显存或内存不够），常驻预览关掉；要用再开'); stop(); });
  page.on('load', () => { loads++; });
  console.log(`常驻预览开好了。\n  出图：bun scripts/shot.ts 12.5,13 --out ../out/shot\n  浏览器里看：${o.preview}\n  关掉：Ctrl+C，或 bun scripts/shot.ts --stop${o.idleMin > 0 ? `；${o.idleMin} 分钟没人用自己关` : ''}`);
  await stopped;
  clearInterval(idle);
  await server.stop(true);
  grab.stop();
  tidy();
}
