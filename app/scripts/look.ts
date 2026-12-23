#!/usr/bin/env bun
// 改完一处看一轮：几张关键静帧拼成一张图（要看的时刻、每个切点前后逐帧、每个条目里均匀几张），加上文字结论：哪些条目报错、字或主体出框、缺字、
// 发灰、整屏只有一个颜色的帧、可能超限的闪光。几秒一轮。
//   bun scripts/look.ts 12.5                 12.5 秒所在的条目，前后 2 秒（--around 改）；原尺寸的 12.5 秒也存一张
//   bun scripts/look.ts 12.5,30.2            一次看几处
//   bun scripts/look.ts --from 10 --to 15    一段
//     --out ../out/wip/a.png                 拼图存哪（默认 out/look/）
//     --safe 22                              离画面边不到几个像素算贴边          --max 240   最多扫几帧（段子太长会隔得更稀，闪光就查不准）
//     --scale、--only、--query、--song、--fresh、--no-serve     同 render.ts
// 拼图里红框的是有问题的那几格。退出码：场景报错、改动没换上去是 1，其余都是 0（出框、发灰这些只是提醒，由看图的人定）。
import path from 'node:path';
import { runOnServe } from './client';
import { APP, checkArgs, orExit, parseTimes } from './common';
import { pageQuery } from './pagequery';

const argv = process.argv.slice(2);
const rest = orExit(() => checkArgs(argv, ['from', 'to', 'around', 'safe', 'max', 'scale'], ['t', 'out', 'only', 'query', 'song'], ['fresh', 'no-serve']));
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const args = argv.filter((a, i) => !(rest.includes(a) && !argv[i - 1]?.startsWith('--')) && a !== '--fresh' && a !== '--no-serve');
if (rest.length) args.push('--t', rest.join(','));
orExit(() => { const i = args.indexOf('--t'); if (i >= 0) parseTimes(args[i + 1]!); });
const fresh = argv.includes('--fresh'), code = argv.includes('--no-serve') ? null : await runOnServe('look', args, pageQuery(opt), fresh);
if (code !== null) process.exit(code);
const p = Bun.spawn([process.execPath, 'scripts/render.ts', 'look', '--no-serve', ...args.map((a, i) => (args[i - 1] === '--out' ? path.resolve(a) : a))], { cwd: APP, stdout: 'inherit', stderr: 'inherit' });
process.exit(await p.exited);
