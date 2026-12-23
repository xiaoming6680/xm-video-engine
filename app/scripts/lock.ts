// 渲染锁：几个渲染共用一张显卡时排队。一起跑会爆显存，Windows 重置显卡驱动，整个桌面卡死，所以整段渲染（render-par.ts、render.ts video）同一时间
// 只让一个跑；看几张静帧、常驻预览不用占。约定和 tools/gpu_lock.py 一样（全文在它开头，改一边要改两边），能和 Blender 那边互相排队：
//   锁是一个目录，要占的有两处，两处都占到才算拿到：① 用户主目录下的 .render_lock，这台电脑共用，项目放在哪都排得到一起；② 项目文件夹上一级的
//   .render_lock，旧脚本只认这一处。环境变量 RENDER_LOCK 写了路径就只占它。两处是同一个目录时只占一次。
//   占：先看一眼，哪一处已经在了就等那一处；都空着才按 ①② 的顺序建目录，建好一处马上写 owner.txt。中途被抢先，就把这一轮占的倒着放掉再等：
//   手里占着一处去等另一处，旧脚本丢下的一把锁就会让全机的渲染都卡住。放：按 ②①，删掉 owner.txt 和目录；里面写的不是自己了就不动它。
//   owner.txt 一行：谁 | 什么时候 | pid=进程号（可以有几个）。写了进程号、而且全没了，才算主人不在，可以清掉；没写的一律当有人在用，只等不抢。
//   拿着锁的把 RENDER_LOCK_PID 设成自己的进程号；它启动的渲染看哪一处写着这个号，那一处就直接用，不等也不删，只把自己的 pid 添在后面，
//   没写着的那一处照常去占。
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { alive, processes, ROOT } from './common';

interface LockOwner { text: string; pids: number[]; written: number }
const NAME = '.render_lock';
/** 同一个目录的不同写法（大小写、联接）认成一个；锁平时不在，只能认它外面那层。 */
function sameAs(dir: string) {
  let up = path.dirname(dir);
  try { up = realpathSync.native(up); } catch { /* 外面那层也还没有：按写的算 */ }
  const full = path.join(up, path.basename(dir));
  return process.platform === 'win32' ? full.toLowerCase() : full;
}
/** 要占的几处，按占的先后。 */
export function lockDirs(root = ROOT, home = homedir()): string[] {
  const env = process.env.RENDER_LOCK?.trim();
  if (env) return [path.resolve(env)];
  const both = [path.join(home, NAME), path.resolve(root, '..', NAME)];
  return sameAs(both[0]!) === sameAs(both[1]!) ? [both[0]!] : both;
}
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

function writeOwner(dir: string, text: string) {
  const f = path.join(dir, 'owner.txt');
  writeFileSync(`${f}.tmp`, text, 'utf-8');
  patient(() => renameSync(`${f}.tmp`, f));
}
/** 几处一起占：全占到返回 null；有一处被占着，就把这一轮占的倒着放掉，返回那一处。 */
function take(dirs: readonly string[], text: string): string | null {
  const taken = dirs.find((d) => existsSync(d)); // 先看一眼，省得占了又放
  if (taken) return taken;
  const got: string[] = [];
  let busy: string | null = null;
  try {
    for (const d of dirs) {
      if (!makeLock(d)) { busy = d; break; }
      got.push(d);
      writeOwner(d, text);
    }
  } catch (e) { for (const d of got.reverse()) removeLock(d); throw e; }
  if (busy) for (const d of got.reverse()) removeLock(d);
  return busy;
}
/** 上级进程占着的那几处：借用，把自己的进程号添在后面。（添在文件末尾，不整个重写：几个分段同时启动，各写各的不会互相盖掉） */
function borrow(dirs: readonly string[]): string[] {
  const up = +(process.env.RENDER_LOCK_PID ?? 0);
  return !up ? [] : dirs.filter((d) => {
    const pids = lockOwner(d)?.pids;
    if (!pids?.includes(up)) return false;
    if (!pids.includes(process.pid)) appendFileSync(path.join(d, 'owner.txt'), ` pid=${process.pid}`);
    return true;
  });
}

/**
 * 占住渲染锁，占不到就等。返回放锁的函数：同步的，进程退出时也能调，多调几次没关系。
 * who：写进锁里给别人看的，是谁在渲什么。wait：最多等多少秒（默认一直等），到时间还没拿到就报错。dirs：占哪几处，默认按约定。
 */
export async function lockRender(who: string, o: { wait?: number; poll?: number; log?: (m: string) => void; dirs?: readonly string[] } = {}): Promise<() => void> {
  const dirs = o.dirs ?? lockDirs(), log = o.log ?? console.log, poll = o.poll ?? 5, t0 = performance.now(), waited = () => (performance.now() - t0) / 1000;
  const held = borrow(dirs), need = dirs.filter((d) => !held.includes(d)), before = process.env.RENDER_LOCK_PID;
  if (!need.length) return () => {};
  for (const d of need) if (!existsSync(path.dirname(d))) mkdirSync(path.dirname(d), { recursive: true });
  const name = who.replaceAll('|', '/').split(/\s+/).filter(Boolean).join(' ') || '没写名字';
  let said = '', saidAt = -1, text = '';
  for (;;) {
    const busy = take(need, text = `${name} | ${localTime()} | pid=${process.pid}`);
    if (!busy) break;
    const own = lockOwner(busy);
    if (!own) continue;
    const up = own.pids.some(alive), fresh = own.text !== said || saidAt < 0 || waited() - saidAt > 300;
    const about = `${own.text || '（没有 owner.txt）'}（${up ? '进程还在' : own.pids.length ? '进程已经不在' : '没写进程号，判断不了还在不在用'}）`;
    if (fresh && (up || !own.pids.length)) log(`[渲染锁] 等着：${about}`);
    if (fresh) { said = own.text; saidAt = waited(); }
    // 平时只看进程号还在不在；刚看到这个主人、还有以后每五分钟，细看一遍是不是还是那个进程（要列一遍进程，一两秒）
    if (own.pids.length && (!up || fresh) && (await lockState(own)) === 'gone' && (await clearLock(busy))) { log(`[渲染锁] 清掉主人已经不在的锁：${own.text}`); continue; }
    if (o.wait !== undefined && waited() >= o.wait) throw new Error(`等了 ${waited().toFixed(0)} 秒还没拿到渲染锁 ${busy}：${about}`);
    await Bun.sleep(poll * 1000); // 目录锁没有通知，只能隔一会儿看一眼
  }
  process.env.RENDER_LOCK_PID = String(process.pid);
  let mine = true;
  return () => {
    if (!mine) return;
    mine = false;
    if (before === undefined) delete process.env.RENDER_LOCK_PID; else process.env.RENDER_LOCK_PID = before;
    for (const d of [...need].reverse()) {
      const now = lockOwner(d);
      if (now?.text.startsWith(text)) removeLock(d); // （后面可能多了子进程的 pid）
      else log(`[渲染锁] 锁已经不是自己的了，没有动它：${now?.text ?? d}`);
    }
  };
}
