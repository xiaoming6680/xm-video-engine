// Shared by the render scripts: the project settings (src/config.ts), where ffmpeg is, taking child processes down, the render lock
// (one render on the GPU at a time), command line checks, and where the resident preview is.
import path from 'node:path';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  if (process.platform === 'win32') Bun.spawnSync(['taskkill', '/PID', String(pid), '/T', '/F'], { stdout: 'ignore', stderr: 'ignore' });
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

// ---- 渲染锁：几个渲染共用一张显卡时排队
// 一起跑会爆显存，Windows 重置显卡驱动，整个桌面卡死。整段渲染（render-par.ts、render.ts video）同一时间只让一个跑；看几张静帧、常驻预览
// 不用占。约定和 tools/gpu_lock.py 一样，能和 Blender 那边互相排队：
//   锁是一个目录：环境变量 RENDER_LOCK，没设就是项目文件夹上一级的 .render_lock，所以放在同一个文件夹下的几个项目共用一把
//   拿锁 = 建这个目录，放锁 = 删掉里面的 owner.txt 和这个目录
//   owner.txt 一行：谁 | 什么时候 | pid=进程号（可以有几个）。写了进程号、而且全没了，才算主人不在，可以清掉；没写的一律当有人在用，只等不抢
//   拿着锁的把 RENDER_LOCK_PID 设成自己的进程号；它启动的渲染看到锁里写着这个号就直接用，不等也不删，只把自己的 pid 添在后面
interface LockOwner { text: string; pids: number[]; written: number }
const lockDir = () => path.resolve(process.env.RENDER_LOCK?.trim() || path.join(ROOT, '..', '.render_lock'));
const errno = (e: unknown) => (e as { code?: string }).code ?? '';

/** 锁里写的是谁；没有锁是 null。 */
function lockOwner(dir: string): LockOwner | null {
  const own = (text: string, written: number): LockOwner => ({ text, pids: [...text.matchAll(/\bpid=(\d+)/g)].map((m) => +m[1]!), written });
  let made: number;
  try { made = statSync(dir).mtimeMs; } catch (e) { if (errno(e) === 'ENOENT') return null; throw e; }
  const f = path.join(dir, 'owner.txt');
  try { return own(readFileSync(f, 'utf-8').split(/\s+/).filter(Boolean).join(' '), statSync(f).mtimeMs); } catch {
    return existsSync(dir) ? own('', made) : null; // 刚建好还没写、正在被改写：这一眼看不到内容，当有人在用
  }
}
/** 主人还在不在；'unknown'：没写进程号，判断不了。 */
async function lockState(o: LockOwner): Promise<'alive' | 'gone' | 'unknown'> {
  if (!o.pids.length) return 'unknown';
  const up = o.pids.filter(alive);
  if (!up.length) return 'gone';
  // 比这行字还晚启动的，是后来的别的进程用了同一个号（留 5 秒给时钟误差）
  const start = new Map((await processes()).map((p) => [p.pid, p.start]));
  return up.some((pid) => (start.get(pid) ?? 0) <= o.written + 5000) ? 'alive' : 'gone';
}
/** 改、删锁里的文件：Windows 上别人正读着它、或刚删还没删干净时会报没权限、目录不空，退让一下再试，两秒还不行就照原样报出来。 */
function patient(f: () => void) {
  for (let k = 0; ; k++) {
    try { return f(); } catch (e) {
      if (errno(e) === 'ENOENT') return;
      if (k >= 40 || !/EPERM|EACCES|EBUSY|ENOTEMPTY/.test(errno(e))) throw e;
      Bun.sleepSync(50);
    }
  }
}
/** 删掉锁目录。只认 owner.txt：里面有别的东西就报错，不乱删。 */
function removeLock(dir: string) {
  for (const f of ['owner.txt', 'owner.txt.tmp']) patient(() => rmSync(path.join(dir, f)));
  try { patient(() => rmdirSync(dir)); } catch (e) { throw new Error(`渲染锁 ${dir} 删不掉，请手动处理：${(e as Error).message}`); }
}
/** 清掉主人已经不在的锁：先占住 .break（同一时间只让一个人清），再重读一遍确认。返回清掉了没有。 */
async function clearLock(dir: string): Promise<boolean> {
  const guard = `${dir}.break`;
  try { mkdirSync(guard); } catch {
    // 别人正在清；清锁只要几毫秒，放了一分钟的是清的人死在半路了
    if (existsSync(guard) && Date.now() - statSync(guard).mtimeMs > 60000) patient(() => rmdirSync(guard));
    return false;
  }
  try {
    const now = lockOwner(dir);
    if (!now || (await lockState(now)) !== 'gone') return false;
    removeLock(dir);
    return true;
  } finally { patient(() => rmdirSync(guard)); }
}
/** 建锁目录：建成是 true，已经有人占着是 false。 */
function makeLock(dir: string): boolean {
  for (let k = 0; ; k++) {
    try { mkdirSync(dir); return true; } catch (e) {
      if (errno(e) === 'EEXIST' || existsSync(dir)) return false;
      if (k >= 10) throw new Error(`建不了渲染锁 ${dir}：${(e as Error).message}。换个地方就设环境变量 RENDER_LOCK`);
      Bun.sleepSync(50); // Windows 上目录刚被删、还没删干净时会报没权限
    }
  }
}
/** 本地时间，带时区：2026-01-02T03:04:05+08:00。 */
function localTime() {
  const now = new Date(), off = -now.getTimezoneOffset(), two = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${new Date(now.getTime() + off * 60000).toISOString().slice(0, 19)}${off < 0 ? '-' : '+'}${two(off / 60)}:${two(off % 60)}`;
}

/**
 * 占住渲染锁，占不到就等。返回放锁的函数：同步的，进程退出时也能调，多调几次没关系。
 * who：写进锁里给别人看的，是谁在渲什么。wait：最多等多少秒（默认一直等），到时间还没拿到就报错。
 */
export async function lockRender(who: string, o: { wait?: number; poll?: number; log?: (m: string) => void } = {}): Promise<() => void> {
  const dir = lockDir(), log = o.log ?? console.log, poll = o.poll ?? 5, t0 = performance.now(), waited = () => (performance.now() - t0) / 1000;
  const up = +(process.env.RENDER_LOCK_PID ?? 0), held = up ? lockOwner(dir) : null;
  if (held?.pids.includes(up)) {
    // 上级拿着锁，借用。（添在文件末尾，不整个重写：几个分段同时启动，各写各的不会互相盖掉）
    if (!held.pids.includes(process.pid)) appendFileSync(path.join(dir, 'owner.txt'), ` pid=${process.pid}`);
    return () => {};
  }
  if (!existsSync(path.dirname(dir))) mkdirSync(path.dirname(dir), { recursive: true });
  let said = '', saidAt = -1;
  while (!makeLock(dir)) {
    const own = lockOwner(dir);
    if (!own) continue;
    const up = own.pids.some(alive), fresh = own.text !== said || saidAt < 0 || waited() - saidAt > 300;
    const about = `${own.text || '（没有 owner.txt）'}（${up ? '进程还在' : own.pids.length ? '进程已经不在' : '没写进程号，判断不了还在不在用'}）`;
    if (fresh && (up || !own.pids.length)) log(`[渲染锁] 等着：${about}`);
    if (fresh) { said = own.text; saidAt = waited(); }
    // 平时只看进程号还在不在；刚看到这个主人、还有以后每五分钟，细看一遍是不是还是那个进程（要列一遍进程，一两秒）
    if (own.pids.length && (!up || fresh) && (await lockState(own)) === 'gone' && (await clearLock(dir))) { log(`[渲染锁] 清掉主人已经不在的锁：${own.text}`); continue; }
    if (o.wait !== undefined && waited() >= o.wait) throw new Error(`等了 ${waited().toFixed(0)} 秒还没拿到渲染锁 ${dir}：${about}`);
    await Bun.sleep(poll * 1000); // 目录锁没有通知，只能隔一会儿看一眼
  }
  const text = `${who.replaceAll('|', '/').split(/\s+/).filter(Boolean).join(' ') || '没写名字'} | ${localTime()} | pid=${process.pid}`;
  try {
    writeFileSync(path.join(dir, 'owner.txt.tmp'), text, 'utf-8');
    renameSync(path.join(dir, 'owner.txt.tmp'), path.join(dir, 'owner.txt'));
  } catch (e) { removeLock(dir); throw e; }
  process.env.RENDER_LOCK_PID = String(process.pid);
  let mine = true;
  return () => {
    if (!mine) return;
    mine = false;
    delete process.env.RENDER_LOCK_PID;
    const now = lockOwner(dir);
    if (now?.text.startsWith(text)) removeLock(dir); // （后面可能多了子进程的 pid）
    else log(`[渲染锁] 锁已经不是自己的了，没有动它：${now?.text ?? dir}`);
  };
}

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

/** 常驻预览（render.ts serve）开着的时候把自己写在这个文件里，shot.ts 靠它找过去。token 防别的网页乱发请求。 */
export const SERVE_FILE = path.join(ROOT, 'out/.serve.json');
export interface ServeInfo { pid: number; port: number; token: string; preview: string; page: Record<string, string>; started: string }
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
