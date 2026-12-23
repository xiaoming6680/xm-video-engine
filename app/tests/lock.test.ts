// 渲染锁（scripts/common.ts 的 lockRender）：约定写在那里，和 tools/gpu_lock.py 是同一套。
import { afterAll, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, lockRender } from '../scripts/common';
import { lockDirs } from '../scripts/lock';

const BASE = path.join(ROOT, 'out', `测试锁 !${process.pid}`), DIR = path.join(BASE, '锁'), OWNER = path.join(DIR, 'owner.txt');
const env = { lock: process.env.RENDER_LOCK, pid: process.env.RENDER_LOCK_PID };
const said: string[] = [], quick = { poll: 0.02, log: (m: string) => { said.push(m); } };
const owner = () => readFileSync(OWNER, 'utf-8');
/** 别人占着的锁：owner.txt 写着这一行（null = 没有这个文件），`ago` 秒之前写的。 */
function taken(text: string | null, ago = 0) {
  mkdirSync(DIR, { recursive: true });
  if (text === null) return;
  writeFileSync(OWNER, text);
  const at = Date.now() / 1000 - ago; utimesSync(OWNER, at, at);
}
/** 已经结束的进程的号。 */
async function deadPid() { const p = Bun.spawn(process.platform === 'win32' ? ['cmd', '/c', 'exit'] : ['true']); await p.exited; return p.pid; }

beforeEach(() => { rmSync(BASE, { recursive: true, force: true }); process.env.RENDER_LOCK = DIR; delete process.env.RENDER_LOCK_PID; said.length = 0; });
afterAll(() => {
  rmSync(BASE, { recursive: true, force: true });
  if (env.lock === undefined) delete process.env.RENDER_LOCK; else process.env.RENDER_LOCK = env.lock;
  if (env.pid === undefined) delete process.env.RENDER_LOCK_PID; else process.env.RENDER_LOCK_PID = env.pid;
});

test('拿锁写明是谁、什么时候、进程号，放锁清干净，多放几次没关系', async () => {
  const free = await lockRender('示例 | 整片', quick);
  expect(owner()).toMatch(new RegExp(`^示例 / 整片 \\| \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d[+-]\\d\\d:\\d\\d \\| pid=${process.pid}$`));
  expect(Math.abs(Date.parse(owner().split(' | ')[1]!) - Date.now())).toBeLessThan(2000);
  expect(process.env.RENDER_LOCK_PID).toBe(String(process.pid));
  free(); free();
  expect(existsSync(DIR)).toBe(false);
  expect(process.env.RENDER_LOCK_PID).toBeUndefined();
});

test('有人占着就等，放了马上轮到自己', async () => {
  const free = await lockRender('甲', quick);
  delete process.env.RENDER_LOCK_PID; // 装作是另一个进程
  let got = false;
  const second = lockRender('乙', quick).then((f) => { got = true; return f; });
  await Bun.sleep(150);
  expect(got).toBe(false);
  expect(said.filter((m) => m.includes('等着')).length).toBe(1); // 说一次是谁占着，不刷屏
  free();
  (await second)();
  expect(existsSync(DIR)).toBe(false);
}, 20000);

test('主人的进程没了：清掉，接着用', async () => {
  taken(`甲 | 2026-01-01T00:00:00+08:00 | pid=${await deadPid()}`);
  const free = await lockRender('乙', quick);
  expect(owner()).toStartWith('乙 |');
  expect(said.some((m) => m.includes('清掉'))).toBe(true);
  free();
});

test('进程号被后来的别的进程用了，也算主人不在', async () => {
  taken(`甲 | 2020-01-01T00:00:00+08:00 | pid=${process.pid}`, 86400 * 365);
  (await lockRender('乙', quick))();
  expect(said.some((m) => m.includes('清掉'))).toBe(true);
}, 20000);

test('判断不了主人还在不在：只等，不抢', async () => {
  for (const text of ['甲 | 昨天晚上', '', null]) {
    taken(text);
    await expect(lockRender('乙', { ...quick, wait: 0.1 })).rejects.toThrow('没写进程号');
    expect(existsSync(DIR)).toBe(true);
    rmSync(DIR, { recursive: true });
  }
});

test('几个进程号里有一个还在，就还有人用', async () => {
  taken(`甲 | 2026-01-01T00:00:00+08:00 | pid=${await deadPid()} pid=${process.pid}`);
  await expect(lockRender('乙', { ...quick, wait: 0.1 })).rejects.toThrow('进程还在');
}, 20000);

test('拿着锁的进程启动的渲染直接借用：不等，不删，把自己的号添上', async () => {
  const p = Bun.spawn(process.platform === 'win32' ? ['ping', '-n', '20', '127.0.0.1'] : ['sleep', '20'], { stdout: 'ignore' });
  try {
    taken(`甲 | 2026-01-01T00:00:00+08:00 | pid=${p.pid}`);
    process.env.RENDER_LOCK_PID = String(p.pid);
    const free = await lockRender('甲的一段', { ...quick, wait: 0 });
    expect(owner()).toBe(`甲 | 2026-01-01T00:00:00+08:00 | pid=${p.pid} pid=${process.pid}`);
    free();
    expect(existsSync(OWNER)).toBe(true);
  } finally { p.kill(); }
}, 20000); // （有的安全软件会让一个进程第一次碰别的进程时卡三四秒）

test('锁换了主人：放的时候不动它', async () => {
  const free = await lockRender('甲', quick);
  writeFileSync(OWNER, '乙 | 2026-01-01T00:00:00+08:00 | pid=1');
  free();
  expect(owner()).toStartWith('乙');
  expect(said.some((m) => m.includes('不是自己的了'))).toBe(true);
});

// 两处都占：这台电脑共用的一处，和旧脚本只认的一处
const TWO = [path.join(BASE, '共用'), path.join(BASE, '旧')] as const, two = { ...quick, dirs: TWO };
test('占哪几处：RENDER_LOCK 只占它；没写占主目录和项目上一级；是同一个目录只占一次', () => {
  expect(lockDirs()).toEqual([DIR]);
  delete process.env.RENDER_LOCK;
  const root = path.join(BASE, '甲', '项目'), home = path.join(BASE, '家');
  expect(lockDirs(root, home)).toEqual([path.join(home, '.render_lock'), path.join(BASE, '甲', '.render_lock')]);
  expect(lockDirs(root, path.join(BASE, '甲'))).toEqual([path.join(BASE, '甲', '.render_lock')]);
});
test('两处都占到才算，内容一样；放的时候都清干净', async () => {
  const free = await lockRender('甲', two), read = (d: string) => readFileSync(path.join(d, 'owner.txt'), 'utf-8');
  expect(read(TWO[0])).toStartWith('甲 |');
  expect(read(TWO[1])).toBe(read(TWO[0]));
  free();
  expect(TWO.some((d) => existsSync(d))).toBe(false);
});
test('只有旧的那处被占着：等的时候不占着共用的那处', async () => {
  mkdirSync(TWO[1], { recursive: true });
  writeFileSync(path.join(TWO[1], 'owner.txt'), `旧脚本 | 2026-01-01T00:00:00+08:00 | pid=${process.pid}`);
  await expect(lockRender('乙', { ...two, wait: 0.1 })).rejects.toThrow('旧脚本');
  expect(existsSync(TWO[0])).toBe(false);
  rmSync(TWO[1], { recursive: true });
  (await lockRender('乙', two))();
}, 20000);
test('上级只占着旧的那处：那处借用，共用的那处照常占，只放自己占的', async () => {
  const p = Bun.spawn(process.platform === 'win32' ? ['ping', '-n', '20', '127.0.0.1'] : ['sleep', '20'], { stdout: 'ignore' });
  try {
    mkdirSync(TWO[1], { recursive: true });
    writeFileSync(path.join(TWO[1], 'owner.txt'), `上级 | 2026-01-01T00:00:00+08:00 | pid=${p.pid}`);
    process.env.RENDER_LOCK_PID = String(p.pid);
    const free = await lockRender('下级', two);
    expect(readFileSync(path.join(TWO[0], 'owner.txt'), 'utf-8')).toStartWith('下级 |');
    expect(readFileSync(path.join(TWO[1], 'owner.txt'), 'utf-8')).toEndWith(`pid=${p.pid} pid=${process.pid}`);
    free();
    expect(existsSync(TWO[0])).toBe(false);
    expect(readFileSync(path.join(TWO[1], 'owner.txt'), 'utf-8')).toStartWith('上级 |');
    expect(process.env.RENDER_LOCK_PID).toBe(String(p.pid));
  } finally { p.kill(); }
}, 20000);

// 和 Python 那一份互相排队
const PY = path.join(ROOT, 'tools/gpu_lock.py'), py = Bun.which('py') ? ['py', '-3'] : [Bun.which('python3') ?? ''];
const python = (...a: string[]) => { const { RENDER_LOCK_PID: _, ...e } = process.env; return Bun.spawn([...py, PY, ...a], { env: { ...e, PYTHONUTF8: '1' }, stdout: 'pipe', stderr: 'pipe' }); };
test.skipIf(!existsSync(PY) || !py[0])('和 tools/gpu_lock.py 互相认得', async () => {
  const free = await lockRender('这边', quick);
  const status = python('status');
  expect(await new Response(status.stdout).text()).toContain('这边');
  const queued = python('run', '--who', '那边', '--', process.execPath, '-e', 'await Bun.sleep(1500)');
  await Bun.sleep(1500);
  expect(owner()).toStartWith('这边');       // 那边在等
  free();
  for (let i = 0; i < 200 && !(existsSync(OWNER) && owner().startsWith('那边')); i++) await Bun.sleep(50);
  expect(owner()).toStartWith('那边');
  (await lockRender('这边', quick))();       // 换这边等
  expect(await queued.exited).toBe(0);
}, 60000);
