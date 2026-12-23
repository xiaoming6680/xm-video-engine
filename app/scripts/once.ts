// render.ts 自己开一次性的服务器、浏览器、页面来跑：导出（video、beatcheck、animatic），stills、--no-serve 的看图和检查，以及常驻预览本身（serve）。
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { trimServe } from './client';
import { config, findFfmpeg, findServe, killTree, lockRender, processes, ROOT, watchParents, watchShells } from './common';
import { pickEncoder, type EncChoice } from './encoder';
import { FileLog } from './fingerprint';
import { grabber, type Samples } from './frames';
import { COMMANDS, hist } from './inspect';
import { consoleText, makeDir, type Job } from './job';
import { contextLost, contextLostError, ContextLostError, launch, openPage, startServer, useServer } from './page';
import { scaleOf, type PageQuery } from './pagequery';
import { serve } from './serve';
import { defaultOut, exportVideo } from './video';

declare const window: any; // page.evaluate 里跑的那几段用：__pdoom 是 main.ts 的导出接口

/** render.ts 看懂了的命令行。 */
export interface Run { mode: string; /** 出视频的几种。 */ films: boolean; opt: Job['opt']; flag: Job['flag']; query: PageQuery; samples: Samples; enc: EncChoice; songFile: string }

// 这一次起的进程（Vite、ffmpeg）和占着的渲染锁：不管怎么结束都收掉、放掉；浏览器归 Playwright 收，被叫停时整棵进程树一起结束
const kids = new Set<number>();
let cleaned = false, unlock = () => {};
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const pid of kids) killTree(pid);
  unlock();
}
function abort(why: string, code = 1) {
  console.error(`\n${why}，停掉渲染`);
  cleanup();
  if (process.platform === 'win32') killTree(process.pid); // （连浏览器；自己也到此为止）
  process.exit(code);
}
const started = (pid: number) => { kids.add(pid); };

/** 导出一段视频，打印结果。 */
async function film(r: Run, page: Page, used: FileLog | null) {
  const { opt } = r, quick = r.mode !== 'video', ffmpeg = findFfmpeg(), k = scaleOf(r.query), size = [config.W * k, config.H * k] as const;
  const dur: number = await page.evaluate(() => window.__pdoom.duration);
  const from = +opt('from', String(config.VIDEO_START)), to = +opt('to', String(Math.min(dur, config.VIDEO_END ?? Infinity)));
  if (!(to > from)) throw new Error(`--from ${from} --to ${to}：结束要比开始晚`);
  const out = path.resolve(opt('out') ?? defaultOut(ROOT, r.mode));
  makeDir(path.dirname(out));
  // 声音的滤镜：--af，没写用 src/config.ts 的 AUDIO_FILTER（母带太响时的例子在那里），再没有就原样
  const audio = r.flag('noaudio') ? null : { file: r.songFile, filter: opt('af', config.AUDIO_FILTER ?? '') };
  const done = await exportVideo(page, {
    ffmpeg, from, to, fps: +opt('fps', quick ? '30' : '60'), samples: r.samples, shutter: +opt('shutter', '0.5'), out, size, audio, quick, started,
    encoder: await pickEncoder(ffmpeg, r.enc, size, (m) => console.log(m)), crf: opt('crf', quick ? '23' : '16'), preset: opt('preset'), x264: opt('x264', 'aq-mode=3'),
  });
  console.log(`\nwrote ${out} (${done.frames} frames in ${done.seconds.toFixed(1)}s)`); // （render-par.ts 和别的脚本认这一行，格式别改）
  console.log(`sub-frames per frame (count:frames): ${hist(done.used)}`);
  if (used) writeFileSync(opt('manifest', ''), JSON.stringify(await used.manifest(page), null, 1), 'utf8');
}

/** 开一页跑完；返回退出码。场景出错、显卡上下文丢失都要说清楚。 */
async function work(r: Run, browser: Browser, url: string): Promise<number> {
  const { mode, opt, flag } = r, used = opt('manifest') ? new FileLog() : null;
  // 导出一段（分段导出的每一段）只载入碰得到这一段的场景（main.ts 的 ?span）；看图和检查用到哪个载哪个
  const span = mode === 'video' && opt('from') && opt('to') ? [`span=${opt('from')},${opt('to')}`] : [];
  const extra = r.films ? [...(mode === 'video' ? [] : [`${mode}=1`]), ...span] : ['lazy=1', 'watch=1'];
  const { page, logs } = await openPage(browser, url, r.query, extra, { software: flag('software'), angle: opt('angle'), before: (p) => used?.listen(p) });
  let code = 0;
  try {
    if (r.films) await film(r, page, used); else {
      const grab = grabber(page);
      try { code = await COMMANDS[mode as keyof typeof COMMANDS]({ page, grab, opt, flag, logs, out: (l) => console.log(l), err: (l) => console.error(l), ask: (_what, run) => run() }); } finally { grab.stop(); }
    }
    const errors: string[] = await page.evaluate(() => window.__pdoom.errors);
    if (errors.length) console.error(`SCENE ERRORS（没载起来的场景）：\n${errors.join('\n')}`);
    const lost = await contextLost(page);
    if (lost) throw contextLostError(lost.at);
    if (logs.length) console.error(`BROWSER LOG（浏览器控制台）：\n${consoleText(logs)}`);
    return code;
  } catch (e) {
    if (e instanceof ContextLostError) throw e;
    const lost = await contextLost(page);
    throw lost ? contextLostError(lost.at, e) : e;
  }
}

export async function runOnce(r: Run): Promise<void> {
  const { mode, opt, flag } = r;
  process.on('exit', cleanup);
  process.on('SIGINT', () => abort('按了 Ctrl+C', 130));
  process.on('SIGTERM', () => abort('收到结束信号', 143));
  process.on('SIGHUP', () => abort('终端窗口关了', 129)); // （Windows 关掉控制台窗口也是它）
  const orphaned = () => abort('启动这次渲染的进程没了');
  // （常驻预览不跟着启动它的终端走：--idle 到时间，或 shot.ts --stop）
  if (opt('parent')) watchParents([+opt('parent', '')], orphaned); else if (!flag('no-watch') && mode !== 'serve') watchShells(orphaned);

  if (mode === 'serve') {
    const on = await findServe();
    if (on) { console.log(`常驻预览已经开着：${on.preview}（看一轮用 bun scripts/look.ts，出图用 bun scripts/shot.ts，关掉用 bun scripts/shot.ts --stop）`); process.exit(0); }
  }
  let stuck = false;
  try {
    if (r.films) {
      if (!flag('no-lock')) unlock = await lockRender(`${path.basename(ROOT)} render.ts ${mode} ${opt('from', '')}–${opt('to', '')}`);
      if (!opt('parent')) await trimServe(); // （分段导出由 render-par.ts 统一叫一次）
    }
    const at = opt('url'), server = at ? await useServer(at) : await startServer({ live: mode === 'serve', port: +opt('port', '0'), started });
    try {
      const browser = await launch({ channel: opt('channel'), angle: opt('angle'), headed: flag('headed') });
      try {
        if (mode === 'serve') await serve({ browser, url: server.url, query: r.query, idleMin: +opt('idle', '30'), software: flag('software'), angle: opt('angle') });
        else process.exitCode = await work(r, browser, server.url);
      } finally { stuck = !(await Promise.race([browser.close().then(() => true), Bun.sleep(15000).then(() => false)])); }
    } finally { server.stop(); kids.clear(); }
  } catch (e) {
    console.error(`! ${(e as Error).message}`);
    process.exitCode = 1;
  }
  cleanup(); // （锁早点放，别等进程退出）
  // 有一页卡死了，浏览器自己关不掉：直接结束它（Playwright 不告诉我们它的进程号，按「我起的」找）
  if (stuck) for (const p of await processes()) if (p.ppid === process.pid && /edge|chrom/i.test(p.name)) killTree(p.pid);
  process.exit(); // （退出码前面设好了；不等还没到点的计时器）
}
