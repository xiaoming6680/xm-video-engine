// 渲染脚本共用的部分：项目设置（src/config.ts）、ffmpeg 在哪、怎么收子进程、渲染锁（lock.ts）、命令行检查、常驻预览在哪。
import path from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
export * as config from '../src/config';

export const APP = path.resolve(import.meta.dir, '..');
export const ROOT = path.resolve(APP, '..');

/** ffmpeg：环境变量 FFMPEG → PATH → winget 装的 → 各盘根目录下解压的 ffmpeg*。和 tools/ffmpeg_path.py 同一套找法。 */
export function findFfmpeg(): string {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  const onPath = Bun.which('ffmpeg');
  if (onPath) return onPath;
  const winget = path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft/WinGet/Packages');
  if (process.env.LOCALAPPDATA && existsSync(winget)) {
    for (const f of new Bun.Glob('Gyan.FFmpeg*/**/bin/ffmpeg.exe').scanSync({ cwd: winget, onlyFiles: true })) return path.join(winget, f);
  }
  if (process.platform === 'win32') {
    for (const drive of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      if (!existsSync(`${drive}:/`)) continue;
      let names: string[] = [];
      try { names = readdirSync(`${drive}:/`); } catch { continue; } // 没插盘的光驱、没权限的盘：跳过
      const hit = names.filter((d) => d.startsWith('ffmpeg')).map((d) => `${drive}:/${d}/bin/ffmpeg.exe`).find((f) => existsSync(f));
      if (hit) return hit;
    }
  }
  return 'ffmpeg';
}

// ---- child processes
// On Windows nothing takes a process's children down when it dies: stopping only the outer shell (a task stop, a closed
// terminal) left render-par, every chunk's render.ts, their ffmpeg, the headless Edge and the vite servers running and
// holding out/<name>.seg. So the render scripts kill their own trees on the way out, watch the shells they were started
// from, and scripts/kill-render.ts clears what older runs left behind.

/** Kill `pid` and everything it started. */
export function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === 'win32') Bun.spawnSync(['taskkill', '/PID', String(pid), '/T', '/F'], { stdout: 'ignore', stderr: 'ignore', windowsHide: true });
  else {
    Bun.spawnSync(['pkill', '-KILL', '-P', String(pid)], { stdout: 'ignore', stderr: 'ignore' });
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

/** Whether a process exists (one owned by another user counts). */
export function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (e) { return !/ESRCH/.test(`${(e as { code?: string }).code ?? ''} ${e}`); }
}

export interface Proc { pid: number; ppid: number; name: string; cmd: string; start: number }

const WINDOWS = process.platform === 'win32';
const PROCESS_LIST = WINDOWS
  ? ['powershell', '-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { ' +
    '[pscustomobject]@{ pid=$_.ProcessId; ppid=$_.ParentProcessId; name=$_.Name; cmd=$_.CommandLine; ' +
    'start=$(if ($_.CreationDate) { [long](($_.CreationDate.ToUniversalTime() - [datetime]\'1970-01-01\').TotalMilliseconds) } else { 0 }) } } | ConvertTo-Json -Compress']
  : ['ps', '-axo', 'pid=,ppid=,etimes=,args='];
function parseProcesses(out: string): Proc[] {
  if (WINDOWS) {
    const rows = JSON.parse(out || '[]') as Proc | Proc[];
    return (Array.isArray(rows) ? rows : [rows]).map((p) => ({ ...p, cmd: p.cmd ?? '', name: p.name ?? '' }));
  }
  const now = Date.now();
  return out.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m !== null)
    .map((m) => ({ pid: +m[1]!, ppid: +m[2]!, start: now - +m[3]! * 1000, cmd: m[4]!, name: path.basename(m[4]!.split(' ')[0]!) }));
}
/** Every process: pid, parent, executable name, command line and start time (ms since the epoch). Takes 1–3 s on Windows. */
export const listProcesses = (): Proc[] => parseProcesses(Bun.spawnSync(PROCESS_LIST, { stdout: 'pipe', stderr: 'ignore' }).stdout.toString());
/** The same without holding up the caller. */
export const processes = async (): Promise<Proc[]> => parseProcesses(await new Response(Bun.spawn(PROCESS_LIST, { stdout: 'pipe', stderr: 'ignore' }).stdout).text());

/**
 * The processes this one was started through, nearest first (at most `depth`): the shell, an npm shim (sh / cmd
 * running bun), the terminal's shell. A walk stops at a parent that started after its child (its pid was reused).
 */
async function ancestors(depth = 3): Promise<number[]> {
  const by = new Map((await processes()).map((p) => [p.pid, p]));
  const out: number[] = [];
  let p = by.get(process.pid);
  while (p && out.length < depth) {
    const up = by.get(p.ppid);
    if (!up || up.pid <= 4 || (up.start && p.start && up.start > p.start + 1000)) break;
    out.push(up.pid);
    p = up;
  }
  return process.env.MSYSTEM ? [...new Set([...out, ...(await gitBashAncestors(depth))])] : out;
}
/**
 * 从 Git Bash 里启动时，Windows 的进程表接不上外面那几层（bash 起程序时换过一次进程，父进程号指着已经没了的那个），要问它自己的 ps：
 * 每行是 PID PPID PGID WINPID …，WINPID 才是 Windows 的进程号。
 */
async function gitBashAncestors(depth: number): Promise<number[]> {
  const ps = Bun.which('ps');
  if (!ps) return [];
  const text = await new Response(Bun.spawn([ps, '-l'], { stdout: 'pipe', stderr: 'ignore' }).stdout).text();
  const rows = text.split('\n').map((l) => /^\s*[A-Z]?\s*(\d+)\s+(\d+)\s+\d+\s+(\d+)\s/.exec(l)).filter((m) => m !== null).map((m) => ({ pid: +m[1]!, ppid: +m[2]!, win: +m[3]! }));
  const out: number[] = [];
  for (let p = rows.find((r) => r.win === process.pid); p && out.length < depth;) { p = rows.find((r) => r.pid === p!.ppid); if (p) out.push(p.win); }
  return out;
}

/** Call `stop` once when any of `pids` has gone (checked every 1.5 s; the timer never keeps the process alive). */
export function watchParents(pids: number[], stop: () => void) {
  const watch = pids.filter((p) => p > 4 && alive(p));
  if (!watch.length) return;
  const timer = setInterval(() => { if (watch.some((p) => !alive(p))) { clearInterval(timer); stop(); } }, 1500);
  timer.unref();
}
/** Call `stop` once when a shell this process was started from has gone. Finds them in the background: it takes 1–3 s on Windows. */
export function watchShells(stop: () => void) {
  ancestors().then((up) => watchParents(up, stop), (e: Error) => console.warn(`查不到是谁启动的，停掉外层终端时不会自动收尾（${e.message}）`));
}

// ---- 渲染锁：几个渲染共用一张显卡时排队，见 lock.ts
export { lockRender } from './lock';

// ---- 命令行
/**
 * 检查命令行参数，返回不带 -- 的那些。写错的参数直接报错，不悄悄忽略（写成 --time 12 却一直在渲第 0 秒，比报错难查得多）。
 * numbers：后面跟一个数的；words：后面跟别的值的；flags：单独一个的。
 */
export function checkArgs(argv: readonly string[], numbers: readonly string[], words: readonly string[], flags: readonly string[]): string[] {
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) { rest.push(a); continue; }
    const k = a.slice(2);
    if (flags.includes(k)) continue;
    if (!numbers.includes(k) && !words.includes(k)) throw new Error(`不认识的参数 --${k}。能用的有：${[...numbers, ...words, ...flags].map((x) => `--${x}`).join(' ')}`);
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) throw new Error(`--${k} 后面要跟一个值`);
    if (numbers.includes(k) && (v.trim() === '' || !Number.isFinite(+v))) throw new Error(`--${k} 后面要跟一个数，写的是「${v}」`);
  }
  return rest;
}
/** --samples：每帧平均几个子帧；'auto' 是逐帧自己定（Engine.render）。 */
export function parseSamples(text: string, auto = { min: 4, max: 324, tol: 3 }): number | typeof auto {
  if (text === 'auto') return auto;
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`--samples 后面写一个正整数，或 auto，写的是「${text}」`);
  return +text;
}
/**
 * 编 AAC 的参数，和 tools/ffmpeg_path.py 的 AAC 一样。关掉强度立体声（aac_is：高频只存一路，两个声道都用它）和噪声替代（aac_pns：高频的噪声
 * 不存，放的时候现造）：320k 用不着靠它们省地方，开着的话响的歌编完真峰值会凭空涨 2–4 dB，关了只涨 0.7 dB 左右。
 */
export const AAC = ['-c:a', 'aac', '-aac_coder', 'fast', '-aac_is', '0', '-aac_pns', '0', '-b:a', '320k'];

/** 参数写错这类人能看懂的错：只打一行说明就退出（退出码 2），不打调用栈。 */
export function orExit<T>(f: () => T): T {
  try { return f(); } catch (e) { console.error((e as Error).message); process.exit(2); }
}

// ---- 静帧：时刻怎么写、文件叫什么、常驻预览在哪
/**
 * 时刻列表：'12.5,13,14:15:0.1' → [12.5, 13, 14, 14.1, …, 15]。逗号隔开，每项是一个时刻，或 起:止:步长（两头都算，步长不写是 1 秒）。
 * 写错了就报错说清是哪一项。
 */
export function parseTimes(text: string): number[] {
  const out: number[] = [];
  for (const item of text.split(',').map((x) => x.trim()).filter(Boolean)) {
    const v = item.split(':').map(Number), [a, b, step] = [v[0]!, v[1] ?? v[0]!, v[2] ?? 1];
    if (v.length > 3 || v.some((x) => !Number.isFinite(x) || x < 0) || b < a || step <= 0) throw new Error(`时刻「${item}」看不懂：写一个秒数（12.5），或 起:止:步长（14:15:0.1）`);
    for (let i = 0; i <= Math.floor((b - a) / step + 1e-6); i++) out.push(+(a + i * step).toFixed(6));
  }
  if (!out.length) throw new Error('没有时刻：写成 12.5,13 或 14:15:0.1');
  return out;
}
/** 两位小数，和 Python 的 f'{t:.2f}' 一样（正好在中间的取偶数：0.125 → 0.12）：tools/ref.py 按这个名字找图。 */
const two = (t: number) => (Number.isInteger(t * 8) && !Number.isInteger(t * 4) ? Math.round(t * 50) / 50 : t).toFixed(2);
/** 一批静帧的文件名：f_0012.50.png；取样太密、两位小数会撞名的几张写到三位。 */
export function frameNames(times: readonly number[]): string[] {
  const same = new Map<string, Set<number>>();
  for (const t of times) same.set(two(t), (same.get(two(t)) ?? new Set()).add(t));
  return times.map((t) => `f_${same.get(two(t))!.size > 1 ? t.toFixed(3).padStart(8, '0') : two(t).padStart(7, '0')}.png`);
}

/** 常驻预览（render.ts serve）开着的时候把自己写在这个文件里，别的命令靠它找过去（client.ts）。token 防别的网页乱发请求；version 见 serveVersion。 */
export const SERVE_FILE = path.join(ROOT, 'out/.serve.json');
export interface ServeInfo { pid: number; port: number; token: string; preview: string; page: Record<string, string>; started: string; version?: string }
/**
 * 开着的常驻预览；没开就是 null。直接去问它，不查进程号：有的安全软件会让新进程第一次碰别的进程时卡三四秒，出图就快不起来了。
 */
export async function findServe(): Promise<ServeInfo | null> {
  if (!existsSync(SERVE_FILE)) return null;
  try {
    const s = JSON.parse(readFileSync(SERVE_FILE, 'utf-8')) as ServeInfo;
    const r = await fetch(`http://127.0.0.1:${s.port}/ping`, { headers: { 'x-token': s.token }, signal: AbortSignal.timeout(3000) });
    return r.ok ? s : null;
  } catch { return null; /* 文件是上次没收拾掉的，那边已经没人了 */ }
}
