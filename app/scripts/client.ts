// 把看图、检查的命令交给常驻预览（serve.ts）跑：render.ts、shot.ts、look.ts 共用。
// 没开着就在后台替你开一个（第一次多等几秒，后面都快），20 分钟没人用自己关；脚本自己改过了，开着的是旧的，就重开一次。
// 不想要：--no-serve，或者设环境变量 RENDER_NO_SERVE=1，退回每次从零启动。
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { APP, findServe, ROOT, SERVE_FILE, type ServeInfo } from './common';
import { describePage, PAGE_KEYS, type PageQuery } from './pagequery';
import type { RunLine, RunRequest } from './serve';

/** 看图和检查的命令（做法在 inspect.ts 的 COMMANDS）。 */
export const INSPECT = ['look', 'shot', 'stills', 'sheet', 'framing', 'glyphs', 'tone', 'curves', 'cues', 'track', 'scan', 'info', 'perf', 'gpu'] as const;

/** 常驻预览自己不会换上的那些文件（它跑着的脚本、它读过的设置）的指纹：变了就要重开。 */
export function serveVersion(): string {
  const files = [...readdirSync(path.join(APP, 'scripts')).filter((f) => f.endsWith('.ts')).sort().map((f) => `scripts/${f}`), 'vite.config.ts', 'src/config.ts', 'src/engine/tone.ts'];
  return Bun.hash(files.map((f) => readFileSync(path.join(APP, f), 'utf8')).join('\0')).toString(36);
}

const call = (s: ServeInfo, at: string, body?: unknown) => fetch(`http://127.0.0.1:${s.port}${at}`, { method: 'POST', headers: { 'x-token': s.token }, body: body === undefined ? undefined : JSON.stringify(body) });
export async function stopServe(s: ServeInfo, when?: 'idle') { try { await call(s, `/stop${when ? '?when=idle' : ''}`); } catch { /* 关得比回话还快 */ } }
export async function serveStatus(s: ServeInfo) {
  const r = await fetch(`http://127.0.0.1:${s.port}/status`, { headers: { 'x-token': s.token } });
  return await r.json() as { page: PageQuery; others: PageQuery[]; loads: number; waiting: number; now: string; timeline: { id: string; start: number; end: number }[] };
}
/** 导出要用显卡了：开着的常驻预览把载过的场景放掉。没开、答不上来都没关系。 */
export async function trimServe() {
  const s = await findServe();
  if (s) try { await fetch(`http://127.0.0.1:${s.port}/trim`, { method: 'POST', headers: { 'x-token': s.token }, signal: AbortSignal.timeout(20000) }); } catch { /* 正忙着：不等它了，显存不够时分段导出自己会等 */ }
}

const LOG = path.join(ROOT, 'out/.serve.log'), STARTING = path.join(ROOT, 'out/.serve.starting');
/** 在后台开一个，等它好了返回；开不起来返回 null（原因打出来了）。几个命令同时想开，只开一个。 */
async function start(page: PageQuery): Promise<ServeInfo | null> {
  const t0 = performance.now(), out = path.dirname(SERVE_FILE);
  if (!existsSync(out)) mkdirSync(out, { recursive: true });
  let mine = false;
  try { mkdirSync(STARTING); mine = true; } catch {
    // 别的命令正在开；放了三分钟的，是开的人死在半路了
    if (existsSync(STARTING) && Date.now() - statSync(STARTING).mtimeMs > 180000) { rmdirSync(STARTING); return start(page); }
  }
  try {
    const log = mine ? openSync(LOG, 'w') : -1;
    // detached：不跟着这条命令、这个终端一起退出
    const p = mine ? Bun.spawn([process.execPath, 'scripts/render.ts', 'serve', '--idle', '20', ...PAGE_KEYS.flatMap((k) => (page[k] === undefined ? [] : [`--${k}`, page[k]!]))], { cwd: APP, stdin: 'ignore', stdout: log, stderr: log, detached: true, windowsHide: true }) : null;
    p?.unref();
    if (mine) { closeSync(log); console.log(`常驻预览没开，在后台开一个${describePage(page) ? `（${describePage(page)}）` : ''}：这次多等几秒，后面都快。20 分钟没人用自己关，马上关用 bun scripts/shot.ts --stop`); }
    while (performance.now() - t0 < 150000) {
      const s = await findServe();
      if (s) return s;
      if (p && p.exitCode !== null) break;
      if (!p && !existsSync(STARTING)) return findServe(); // 那边开好了，或者没开成
      await Bun.sleep(150); // 开好了会写 out/.serve.json，隔一会儿看一眼
    }
    if (mine) { p?.kill(); console.error(`常驻预览没开起来：\n${readFileSync(LOG, 'utf8').trim().split('\n').slice(-15).join('\n')}`); }
    return null;
  } finally { if (mine) try { rmdirSync(STARTING); } catch { /* 被别人当成过期的清掉了 */ } }
}

/** 相对路径按敲命令的人所在的目录算，交出去之前写成绝对的。 */
const absolute = (argv: string[]) => argv.map((a, i) => (argv[i - 1] === '--out' ? path.resolve(a) : a));

/** 交给常驻预览跑，输出照样打在这边；返回退出码。用不了（没开起来、不让开）返回 null，由调用的人从零启动。 */
export async function runOnServe(cmd: string, argv: string[], page: PageQuery, fresh = false): Promise<number | null> {
  if (process.env.RENDER_NO_SERVE) return null;
  let s = await findServe();
  if (s && s.version !== serveVersion()) {
    console.log('脚本或 config.ts 改过，常驻预览重开一次');
    await stopServe(s, 'idle');
    for (const end = Date.now() + 60000; Date.now() < end && await findServe();) await Bun.sleep(100); // 等它把手上的跑完、把状态文件收走
    s = null;
  }
  s ??= await start(page);
  if (!s) return null;
  const req: RunRequest = { cmd, argv: absolute(argv), page, fresh };
  const res = await call(s, '/run', req);
  if (!res.ok) throw new Error(`常驻预览不接这个请求：${await res.text()}`);
  let code: number | null = null, rest = '';
  const dec = new TextDecoder();
  const take = (l: RunLine) => { if ('o' in l) console.log(l.o); else if ('e' in l) console.error(l.e); else code = l.code; };
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      rest += dec.decode(chunk, { stream: true });
      for (let i = rest.indexOf('\n'); i >= 0; i = rest.indexOf('\n')) { take(JSON.parse(rest.slice(0, i)) as RunLine); rest = rest.slice(i + 1); }
    }
  } catch (e) { console.error(`和常驻预览的连接断了：${(e as Error).message}`); }
  if (code === null) { console.error(`! 没跑完：常驻预览中途关掉了（它最后说的在 ${LOG}）。再跑一次会重新开`); return 1; }
  return code;
}
