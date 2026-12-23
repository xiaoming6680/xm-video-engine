#!/usr/bin/env bun
// 看一眼某几个时刻的原尺寸静帧：常驻预览出图，一张不到一秒（没开就在后台开一个，client.ts）；用不了就退回 render.ts stills（从零启动，十几秒）。
//   bun scripts/shot.ts 12.5,13,14.2                       几个时刻（歌曲秒）
//   bun scripts/shot.ts 12:13:0.1,20 --out ../out/shot     起:止:步长 可以和单个时刻混着写，一次要多少张都行
//     --samples N   每帧平均几个子帧（默认 1，没有运动模糊；auto 同导出）      --shutter 0.5
//     --fresh       先整页重新载入：换了素材、歌的数据、字体以后用（改场景、时间线、调色、引擎代码不用，出图前会自己换上）
//     --scale N、--only 条目、--query k=v、--song 目录         同 render.ts。每种写法各有各的页，不会拿错画面
//     --no-serve    不用常驻预览
//   bun scripts/shot.ts --status                            服务开着没有、开的是哪一页、在跑什么
//   bun scripts/shot.ts --stop                              关掉服务
// 单张出错不影响别的：场景出错的那张照样存下来（出错的场景是暗红底），最后列出哪一刻、哪个条目、什么错，退出码 1。
// 改完一处想连切点带检查一起看：look.ts。
import path from 'node:path';
import { runOnServe, serveStatus, stopServe } from './client';
import { APP, checkArgs, findServe, orExit, parseSamples, parseTimes, ROOT } from './common';
import { describePage, PAGE_KEYS, pageQuery } from './pagequery';

const argv = process.argv.slice(2);
const [list] = orExit(() => checkArgs(argv, ['shutter', 'scale', 'min-samples', 'max-samples', 'tol'], ['out', 'samples', 'only', 'query', 'song'], ['fresh', 'status', 'stop', 'no-serve']));
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(`--${k}`);

if (flag('status') || flag('stop')) {
  const s = await findServe();
  if (!s) console.log('常驻预览没开');
  else if (flag('stop')) { await stopServe(s); console.log('已经关掉常驻预览'); } else {
    const j = await serveStatus(s);
    console.log(`开着（进程 ${s.pid}，${s.started}）：${s.preview}  ${describePage(j.page) || '没带参数'}  ${j.timeline.length} 个条目${j.others.length ? `；另开着 ${j.others.map(describePage).join('、')}` : ''}${j.waiting ? `；正在跑 ${j.now || '…'}，一共 ${j.waiting} 条` : ''}`);
  }
  process.exit(0);
}

const times = orExit(() => parseTimes(list ?? ''));
orExit(() => parseSamples(opt('samples') ?? '1'));
const args = ['--t', times.join(','), ...['out', 'samples', 'shutter', 'min-samples', 'max-samples', 'tol', ...PAGE_KEYS].flatMap((k) => (opt(k) === undefined ? [] : [`--${k}`, opt(k)!]))];
const code = flag('no-serve') ? null : await runOnServe('shot', args, pageQuery(opt), flag('fresh'));
if (code !== null) process.exit(code);
// （render.ts 在 app/ 里跑，--out 要按敲命令的地方算）
const out = path.resolve(opt('out') ?? path.join(ROOT, 'out/shot'));
const p = Bun.spawn([process.execPath, 'scripts/render.ts', 'stills', ...args.filter((a, i) => a !== '--out' && args[i - 1] !== '--out'), '--out', out], { cwd: APP, stdout: 'inherit', stderr: 'inherit' });
process.exit(await p.exited);

