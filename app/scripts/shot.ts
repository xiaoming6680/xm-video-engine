#!/usr/bin/env bun
// 看一眼某几个时刻：常驻预览（render.ts serve）开着就让它出图，一张不到一秒；没开就退回 render.ts stills（每次从零启动，十几秒）。
//   bun scripts/shot.ts 12.5,13,14.2                       几个时刻（歌曲秒）
//   bun scripts/shot.ts 12:13:0.1,20 --out ../out/shot     起:止:步长 可以和单个时刻混着写，一次要多少张都行
//     --samples N   每帧平均几个子帧（默认 1，没有运动模糊；auto 同导出）      --shutter 0.5
//     --fresh       先整页重新载入：换了素材、歌的数据、字体以后用（改场景、时间线、调色、引擎代码不用，出图前会自己换上）
//     --scale N、--only 条目、--query k=v、--song 目录         同 render.ts。要和服务开的时候写得一样才用它，差一个（包括一边写了一边没写）就退回
//                   stills：别的工具也调这个命令，不能因为开着的预览关了调色、换了候选场景，就悄悄拿到另一种图
//   bun scripts/shot.ts --status                            服务开着没有、开的是哪一页
//   bun scripts/shot.ts --stop                              关掉服务
// 单张出错不影响别的：场景出错的那张照样存下来（出错的场景是暗红底），最后列出哪一刻、哪个条目、什么错，退出码 1。
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { APP, ROOT, checkArgs, findServe, frameNames, orExit, parseSamples, parseTimes, type ServeInfo } from './common';
import { brief } from './frames';
import type { ShotLine } from './serve';

const argv = process.argv.slice(2);
const PAGE = ['scale', 'only', 'query', 'song'];
const [list] = orExit(() => checkArgs(argv, ['shutter', 'scale'], ['out', 'samples', 'only', 'query', 'song'], ['fresh', 'status', 'stop']));
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(`--${k}`);

const call = (s: ServeInfo, at: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${s.port}${at}`, { method: at === '/status' ? 'GET' : 'POST', headers: { 'x-token': s.token }, body: body === undefined ? undefined : JSON.stringify(body) });

/** 让常驻预览出图；返回有没有出错。 */
async function shoot(s: ServeInfo, times: number[], dir: string): Promise<boolean> {
  const t0 = performance.now();
  const res = await call(s, '/shot', { times, samples, shutter: +(opt('shutter') ?? 0.5), fresh: flag('fresh') });
  if (!res.ok) throw new Error(`常驻预览不接这个请求：${await res.text()}`);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const files: string[] = [], wrong: string[] = [], names = new Map(frameNames(times).map((f, i) => [times[i]!, f]));
  let slowest = 0, rest = '', answered = 0;
  const take = async (l: ShotLine) => {
    if ('changed' in l) {
      if (l.changed.length) console.log(`换上了改动：${l.changed.join('、')}`);
      for (const [f, m] of Object.entries(l.problems)) wrong.push(`${f} 没换上去，图是改之前的：\n${m.split('\n').slice(0, 12).join('\n')}`);
      return;
    }
    answered++;
    if (l.png) { const f = path.join(dir, names.get(l.t)!); await Bun.write(f, Buffer.from(l.png, 'base64')); files.push(f); slowest = Math.max(slowest, l.ms); }
    if (l.error) wrong.push(`${l.t} s 没有出图：${l.error}`);
    for (const x of l.failures) wrong.push(`${l.t} s [${x.id}] ${brief(x.message)}`);
  };
  const dec = new TextDecoder();
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    rest += dec.decode(chunk, { stream: true });
    for (let i = rest.indexOf('\n'); i >= 0; i = rest.indexOf('\n')) { await take(JSON.parse(rest.slice(0, i)) as ShotLine); rest = rest.slice(i + 1); }
  }
  if (answered < times.length) wrong.push(`${times.length - answered} 个时刻没有回应：常驻预览中途关掉了（看它自己打印的错误）`);
  console.log(`${files.length} 张，${((performance.now() - t0) / 1000).toFixed(1)} 秒${files.length > 1 ? `（最慢一张 ${(slowest / 1000).toFixed(1)} 秒）` : ''}`);
  console.log(files.length > 12 ? `${files.slice(0, 3).join('\n')}\n…\n${files.at(-1)}` : files.join('\n'));
  for (const w of wrong) console.error(`! ${w}`);
  return wrong.length > 0;
}

const s = await findServe();
if (flag('status') || flag('stop')) {
  if (!s) console.log('常驻预览没开');
  else if (flag('stop')) { await call(s, '/stop'); console.log('已经关掉常驻预览'); } else {
    const j = await (await call(s, '/status')).json() as { page: Record<string, string>; timeline: { id: string }[] };
    console.log(`开着（进程 ${s.pid}，${s.started}）：${s.preview}  ${JSON.stringify(j.page)}  ${j.timeline.length} 个条目`);
  }
  process.exit(0);
}

const times = orExit(() => parseTimes(list ?? '')), samples = orExit(() => parseSamples(opt('samples') ?? '1')), out = path.resolve(opt('out') ?? path.join(ROOT, 'out/shot'));
const same = (k: string, a?: string, b?: string) => (k === 'scale' ? +(a ?? 1) === +(b ?? 1) : a === b);
const other = s && PAGE.find((k) => !same(k, opt(k), s.page[k]));
if (s && !other) process.exit(await shoot(s, times, out) ? 1 : 0);
console.log(other ? `常驻预览开的时候 --${other} ${s!.page[other] === undefined ? '没有写' : `是 ${s!.page[other]}`}，和这次不一样，改用 stills` : '常驻预览没开，改用 stills（要快就先开着：bun scripts/render.ts serve）');
const pass = ['samples', 'shutter', ...PAGE].flatMap((k) => (opt(k) === undefined ? [] : [`--${k}`, opt(k)!]));
const p = Bun.spawn([process.execPath, 'scripts/render.ts', 'stills', '--t', times.join(','), '--out', out, ...pass], { cwd: APP, stdout: 'inherit', stderr: 'inherit' });
process.exit(await p.exited);
