// 常驻预览的服务端（render.ts serve）：Vite、无头浏览器、页面一直开着，看图和检查的命令发过来，在这里跑、一行行把结果送回去（client.ts）。
// 省掉的是启动：每次从零要起服务器、起浏览器、编译着色器，十几秒；这里一张图不到一秒。
//
// 改了文件不用重开：跑之前先让 Vite 把刚存盘的改动处理完（vite-hot.ts 的 /__hot/sync），等页面换上了再动手。换场景、时间线、调色不刷页面
// （src/hot.ts），改引擎文件会整页刷新一次。换了 Vite 不管的东西（素材、歌的数据、字体）用 --fresh。
//
// 页面开的时候 --scale、--only、--query、--song 就定死了，差一个就是另一种画面，所以每种写法各开各的页，绝不拿一种顶另一种。最多同时开两页
// （它们占显存），另开的那页五分钟没人用就关。
//
// 一条命令出错不影响下一条：页面卡死、崩溃就扔掉重开，显卡上下文丢了就重新载入再跑一遍。几条命令一起来就排队。
// 只监听 127.0.0.1；请求要带 out/.serve.json 里的口令。没人用满 --idle 分钟自己关掉。
//   GET  /ping                                    在不在
//   GET  /status                                  开着的是哪一页、时间线、整页载入过几次（loads）、有几条命令在跑和在等
//   POST /run   { cmd, argv, page, fresh }         跑一条命令（inspect.ts 的 COMMANDS）。一行一个 JSON：{ o } 正常输出，{ e } 问题，最后 { code } 退出码
//   POST /trim                                    让出显存：另开的页关掉，主页面重新载入，载过的场景都放掉（导出开始前叫一声）
//   POST /stop[?when=idle]                        关掉；idle：手上的跑完再关
import type { Browser, Page } from 'playwright-core';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { SERVE_FILE, type ServeInfo } from './common';
import { serveVersion } from './client';
import { ContextLost, grabber, type FrameGrabber } from './frames';
import { COMMANDS } from './inspect';
import { consoleText, type Entry, type Job } from './job';
import { contextLost, openPage } from './page';
import { describePage, samePage, type PageQuery } from './pagequery';

declare const window: any; // page.evaluate 里跑的那几段用：__pdoom 是 main.ts 的导出接口

export interface RunRequest { cmd: string; argv: string[]; page: PageQuery; fresh?: boolean }
/** /run 送回来的一行。 */
export type RunLine = { o: string } | { e: string } | { code: number };

export interface ServeOptions { browser: Browser; /** Vite 的地址。 */ url: string; query: PageQuery; idleMin: number; software: boolean; angle?: string }
/** 另开的那页多久没人用就关。 */
const SPARE_IDLE = 5 * 60000;
/** 页面里跑一段最多等几秒，再久当它卡死；真有一帧要渲几分钟的场景，把环境变量 RENDER_HANG_SECONDS 设大再开。 */
const HANG = +(process.env.RENDER_HANG_SECONDS || 180);
const wait = (ms: number) => Bun.sleep(ms);
const isGone = (e: unknown) => /Target (page, context or browser has been )?closed|Target crashed|Page crashed|has been closed/i.test(String(e));
const isNavigating = (e: unknown) => /context was destroyed|navigat/i.test(String(e));

/** 一种写法（--scale、--only、--query、--song）开着的一页。 */
class Slot {
  page!: Page;
  grab!: FrameGrabber;
  logs: string[] = [];
  loads = 0;
  used = Date.now();
  /** 崩溃、卡死、被关掉了：不能再用。 */
  dead = false;
  private constructor(readonly query: PageQuery, private o: ServeOptions) {}
  static async open(query: PageQuery, o: ServeOptions): Promise<Slot> {
    const s = new Slot(query, o);
    const { page, logs } = await openPage(o.browser, o.url, query, ['lazy=1', 'watch=1'], {
      software: o.software, angle: o.angle,
      before: (p) => { p.on('load', () => { s.loads++; }); p.on('crash', () => { s.dead = true; }); p.on('close', () => { s.dead = true; }); },
    });
    s.page = page; s.logs = logs; s.grab = grabber(page);
    return s;
  }
  /** 页面现在怎样；正在整页刷新时问不到，算没准备好。 */
  private async state() {
    try {
      return await this.page.evaluate(() => ({ boot: performance.timeOrigin, ready: !!window.__pdoom?.ready, error: (window.__pdoom?.error ?? null) as string | null, synced: (window.__pdoom?.synced ?? -1) as number }));
    } catch (e) { if (this.dead || isGone(e)) throw e; return { boot: 0, ready: false, error: null, synced: -1 }; }
  }
  /** 等页面准备好（newer：等到比这一次更新的页面，或处理过第 n 号改动）。broken：源文件有语法错误，页面可能起不来，别傻等。 */
  async settled(newer: { boot: number; n: number } | null = null, broken = false) {
    const t0 = performance.now();
    for (;;) {
      const s = await this.state();
      if (s.ready && (!newer || s.synced >= newer.n || s.boot !== newer.boot)) return;
      if (s.error) throw new Error(`页面起不来：\n${s.error}`);
      const ms = performance.now() - t0;
      if (ms > (broken ? 3000 : 120000)) throw new Error(broken ? '源文件有语法错误，页面起不来' : '等了两分钟页面还没准备好');
      await wait(30); // 隔一会儿问一次：页面可能正在刷新，没有别的信号可等
    }
  }
  async reload() { await this.page.reload({ waitUntil: 'commit' }); await this.settled(); }

  /** 刚存盘的改动都换上了才回来；返回改了哪些、哪些没换上去。 */
  async upToDate(): Promise<{ changed: string[]; problems: Record<string, string> }> {
    const before = await this.state(), r = await fetch(`${this.o.url}/__hot/sync`, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error(`Vite 没能处理改动：${await r.text()}`);
    if (!r.headers.get('content-type')?.includes('json')) throw new Error(`${this.o.url} 没有开热更新（带着 PDOOM_NO_HMR 起的），常驻预览用不了它`);
    const { n, changed, problems } = await r.json() as { n: number; changed: string[]; problems: Record<string, string> };
    try {
      if (before.ready) await this.settled({ boot: before.boot, n }, Object.keys(problems).length > 0); else await this.reload(); // 上次就没起来：文件改好了，重来
    } catch (e) { throw Object.assign(e as Error, { sync: { changed, problems } }); }
    const inPage: Record<string, string> = await this.page.evaluate(() => window.__pdoom.problems);
    for (const [f, m] of Object.entries(inPage)) problems[f] ??= m;
    return { changed, problems };
  }
  /** 关掉。卡死的页面不会自己关，直接让它的进程崩掉。 */
  async close(hung = false) {
    this.dead = true;
    this.grab?.stop();
    if (hung) {
      const cdp = await Promise.race([this.page.context().newCDPSession(this.page), wait(2000).then(() => null)]).catch(() => null);
      await Promise.race([cdp?.send('Page.crash').catch(() => { /* 崩了就没有回话 */ }), wait(1000)]);
    }
    await Promise.race([this.page.close().catch(() => { /* 已经没了 */ }), wait(3000)]);
  }
}

/** 页面里跑的一段太久没回来。 */
class Hung extends Error { readonly hung = true; }

export async function serve(o: ServeOptions): Promise<void> {
  const token = crypto.randomUUID(), home = await Slot.open(o.query, o), slots = [home];
  let last = Date.now(), waiting = 0, now = '', queue: Promise<unknown> = Promise.resolve(), stop!: () => void;
  const stopped = new Promise<void>((r) => { stop = r; });

  /** 开着的、和 q 一样的页；没有就另开一页，超过两页先关掉最久没用的那个另开的。 */
  async function slotFor(q: PageQuery, say: (l: RunLine) => void): Promise<Slot> {
    for (let i = slots.length - 1; i >= 0; i--) if (slots[i]!.dead) { const [d] = slots.splice(i, 1); await d!.close(); }
    const have = slots.find((s) => samePage(s.query, q));
    if (have) return have;
    const spare = slots.filter((s) => s !== home).sort((a, b) => a.used - b.used)[0];
    if (slots.length > 1 && spare) { slots.splice(slots.indexOf(spare), 1); await spare.close(); }
    if (!samePage(q, o.query)) say({ o: `另开一页：${describePage(q) || '（什么参数都不带）'}` });
    const s = await Slot.open(q, o);
    slots.push(s);
    return s;
  }

  const makeJob = (slot: Slot, argv: string[], say: (l: RunLine) => void, cancelled: () => boolean): Job => ({
    page: slot.page, grab: slot.grab, logs: slot.logs,
    opt: ((k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; }) as Job['opt'],
    flag: (k) => argv.includes(`--${k}`),
    out: (l) => say({ o: l }), err: (l) => say({ e: l }),
    async ask(what, f, patience = 1) {
      if (cancelled()) throw new Error('叫停了');
      const limit = Math.round(HANG * patience);
      let timer: Timer | undefined;
      const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Hung(`${what}：${limit} 秒还没好，当它卡死了。看看这个时间附近的场景有没有死循环、或者一帧里做了太多事；这一页已经扔掉，下一条命令会重新开`)), limit * 1000); });
      const run = f();
      run.catch(() => { /* 卡死以后才来的错：没人等它了 */ });
      try { return await Promise.race([run, late]); } finally { clearTimeout(timer); }
    },
  });

  /** 跑一条命令。显卡上下文丢了、拍的时候有人改了引擎文件（整页正好在刷新），重来一遍。 */
  async function run(req: RunRequest, say: (l: RunLine) => void, cancelled: () => boolean): Promise<number> {
    const slot = await slotFor(req.page, say);
    slot.used = Date.now();
    let code = 0;
    try {
      if (req.fresh) await slot.reload();
      const { changed, problems } = await slot.upToDate();
      if (changed.length) say({ o: `换上了改动：${changed.join('、')}` });
      for (const [f, m] of Object.entries(problems)) { code = 1; say({ e: `! ${f} 没换上去，画面是改之前的：\n${m.split('\n').slice(0, 12).join('\n')}` }); }
    } catch (e) {
      for (const [f, m] of Object.entries((e as { sync?: { problems: Record<string, string> } }).sync?.problems ?? {})) say({ e: `! ${f}：\n${m.split('\n').slice(0, 12).join('\n')}` });
      throw e;
    }
    for (let again = false; ; again = true) {
      let failed: unknown = null;
      try { code = Math.max(code, await COMMANDS[req.cmd as keyof typeof COMMANDS](makeJob(slot, req.argv, say, cancelled))); } catch (e) { failed = e; }
      if (failed instanceof Hung) { await slot.close(true); throw failed; }
      if (slot.dead || (failed && isGone(failed))) { slot.dead = true; throw new Error('页面崩溃了（多半是显存或内存不够：别的渲染正占着显卡）。再跑一次会重新开一页'); }
      const lost = failed instanceof ContextLost || (await contextLost(slot.page)) !== null;
      if (lost) await slot.reload(); else if (failed && isNavigating(failed)) await slot.settled(); else if (failed) throw failed; else break;
      if (again) throw lost ? new Error('显卡的 WebGL 上下文连着丢了两次（多半是显存不够：别的渲染正占着显卡），等它们跑完再试') : failed;
      if (lost) say({ e: '显卡的 WebGL 上下文丢过一次（多半是显存不够），页面已经重新载入，再跑一遍' });
    }
    if (slot.logs.length) say({ e: `浏览器控制台：\n${consoleText(slot.logs)}` });
    slot.logs.length = 0;
    slot.used = Date.now();
    return code;
  }

  /** 排上队；有人在前面就先说一声。 */
  function submit(req: RunRequest): Response {
    let cancelled = false;
    const line = (x: RunLine) => new TextEncoder().encode(`${JSON.stringify(x)}\n`);
    return new Response(new ReadableStream({
      start(c) {
        const say = (l: RunLine) => { if (!cancelled) c.enqueue(line(l)); };
        if (waiting) say({ o: `前面还有 ${waiting} 条命令${now ? `（正在跑 ${now}）` : ''}，排队等着` });
        waiting++;
        queue = queue.then(async () => {
          now = req.cmd;
          if (!cancelled) try { say({ code: await run(req, say, () => cancelled) }); } catch (e) { say({ e: `! ${(e as Error).message}` }); say({ code: 1 }); }
        }).catch((e) => console.error(`${req.cmd} 没跑成`, e)).finally(() => { now = ''; waiting--; last = Date.now(); if (!cancelled) c.close(); });
      },
      cancel() { cancelled = true; }, // 那头按了 Ctrl+C
    }), { headers: { 'Content-Type': 'application/x-ndjson' } });
  }
  const trim = async () => {
    for (const s of slots.splice(0)) if (s === home && !s.dead) slots.push(s); else await s.close();
    if (slots[0]) await slots[0].reload();
  };

  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 0,
    async fetch(req) {
      if (req.headers.get('x-token') !== token) return new Response('口令不对：见 out/.serve.json', { status: 403 });
      const url = new URL(req.url), at = url.pathname;
      if (at === '/ping') return new Response('ok'); // 只问在不在：正在出图也马上答
      if (at === '/status') {
        // （页面正忙着就先不等它的时间线）
        const tl = await Promise.race([home.dead ? [] : home.page.evaluate(() => window.__pdoom.timeline as Entry[]).catch(() => []), wait(3000).then(() => [])]);
        return Response.json({ page: o.query, others: slots.filter((s) => s !== home).map((s) => s.query), loads: home.loads, waiting, now, timeline: tl });
      }
      if (req.method !== 'POST') return new Response('没有这个地址', { status: 404 });
      if (at === '/stop') { if (url.searchParams.get('when') === 'idle') void queue.then(() => setTimeout(stop, 50)); else setTimeout(stop, 50); return new Response('ok'); }
      if (at === '/trim') { queue = queue.then(trim).catch((e) => console.error('让出显存没做成', e)); await queue; return new Response('ok'); }
      if (at !== '/run') return new Response('没有这个地址', { status: 404 });
      const r = await req.json() as RunRequest;
      if (!Object.hasOwn(COMMANDS, r.cmd) || !Array.isArray(r.argv) || !r.argv.every((x) => typeof x === 'string') || typeof r.page !== 'object') return new Response('看不懂这个请求', { status: 400 });
      return submit(r);
    },
  });

  const info: ServeInfo = { pid: process.pid, port: server.port!, token, preview: `${o.url}/`, page: o.query, started: new Date().toISOString(), version: serveVersion() };
  const dir = path.dirname(SERVE_FILE);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(SERVE_FILE, `${JSON.stringify(info, null, 1)}\n`, 'utf8');
  const tidy = () => { try { rmSync(SERVE_FILE, { force: true }); } catch { /* 正被别人读着：留着也不碍事，那边问不到就当没开 */ } };
  process.on('exit', tidy);
  const idle = setInterval(() => {
    if (waiting) return;
    if (o.idleMin > 0 && Date.now() - last > o.idleMin * 60000) { console.log(`${o.idleMin} 分钟没人用，关掉`); stop(); }
    const old = slots.find((s) => s !== home && Date.now() - s.used > SPARE_IDLE);
    if (old) { slots.splice(slots.indexOf(old), 1); queue = queue.then(() => old.close()); }
  }, 5000);
  let over = false;
  o.browser.on('disconnected', () => { if (!over) console.error('浏览器没了，常驻预览关掉；要用再开'); stop(); });
  console.log(`常驻预览开好了${describePage(o.query) ? `（${describePage(o.query)}）` : ''}。\n  看一轮：bun scripts/look.ts 12.5\n  出图：bun scripts/shot.ts 12.5,13 --out ../out/shot\n  浏览器里看：${info.preview}\n  关掉：Ctrl+C，或 bun scripts/shot.ts --stop${o.idleMin > 0 ? `；${o.idleMin} 分钟没人用自己关` : ''}`);
  await stopped;
  over = true;
  clearInterval(idle);
  await server.stop(true);
  for (const s of slots) s.grab.stop();
  tidy();
}
