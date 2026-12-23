// 看图和检查的命令（inspect.ts、review.ts 里那些）跑在哪都一样：常驻预览里（serve.ts），或者 render.ts 自己开的一次性页面里。
// 这里是它们拿到手的东西：页面、命令行参数、往哪打字。
import type { Page } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { config, ROOT } from './common';
import type { FrameGrabber } from './frames';

declare const window: any; // page.evaluate 里跑的那几段用：__pdoom 是 main.ts 的导出接口

export interface Entry { id: string; start: number; end: number }
export interface Job {
  page: Page;
  grab: FrameGrabber;
  /** 命令行里写的值；没写就是 d。 */
  opt(k: string): string | undefined;
  opt(k: string, d: string): string;
  flag(k: string): boolean;
  /** 打给人看的：正常输出、问题。 */
  out(line: string): void;
  err(line: string): void;
  /** 等页面跑完一段；`what`：在干什么（卡住了要说得出是哪里）。太久没回来就当它卡死了；本来就慢的，`patience` 写平常的几倍。 */
  ask<T>(what: string, run: () => Promise<T>, patience?: number): Promise<T>;
  /** 从上一条命令以后浏览器控制台里的警告和错误；命令自己说过的就从里面去掉，剩下的最后一起打出来。 */
  logs: string[];
}
/** 一条命令：跑完返回退出码。 */
export type Command = (job: Job) => Promise<number>;

export const num = (job: Job, k: string, d: number) => +job.opt(k, String(d));
export const timeline = (job: Job): Promise<Entry[]> => job.ask('读时间线', () => job.page.evaluate(() => window.__pdoom.timeline));
/** 要看的时间段：--from、--to，没写就是整支片子。 */
export async function range(job: Job): Promise<{ from: number; to: number }> {
  const dur: number = await job.ask('读时长', () => job.page.evaluate(() => window.__pdoom.duration));
  const from = num(job, 'from', config.VIDEO_START), to = num(job, 'to', Math.min(dur, config.VIDEO_END ?? Infinity));
  if (!(to > from)) throw new Error(`--from ${from} --to ${to}：结束要比开始晚（片子是 ${config.VIDEO_START}–${Math.min(dur, config.VIDEO_END ?? Infinity).toFixed(2)} 秒）`);
  return { from, to };
}
/** 从 from 到 to 每隔 step 秒渲一帧（不存图）。 */
export async function pass(job: Job, from: number, to: number, step: number) {
  if (!(step > 0)) throw new Error(`--step 要大于 0，写的是 ${step}`);
  for (let t = from; t < to;) t = await job.ask(`渲 ${t.toFixed(2)} 秒往后`, () => job.page.evaluate(([a, b, s]) => window.__pdoom.pass(a, b, s) as Promise<number>, [t, to, step] as const));
}

/** 输出放哪：--out，没写就是项目里的 d；文件夹顺手建好。 */
export function outFile(job: Job, d: string): string {
  const f = path.resolve(job.opt('out') ?? path.join(ROOT, d));
  makeDir(path.dirname(f));
  return f;
}
/** （Windows 上 Bun 对已经有的、名字带中文的文件夹会报已存在，recursive 也一样） */
export function makeDir(dir: string) { if (!existsSync(dir)) mkdirSync(dir, { recursive: true }); return dir; }
/** 条目中段均匀的 n 个时刻：开头的闪、结尾的溶解不算这个镜头的样子。 */
export function middle(e: { start: number; end: number }, n: number): number[] {
  const len = e.end - e.start, a = e.start + Math.min(0.4, 0.3 * len), b = e.end - Math.min(0.25, 0.2 * len);
  return Array.from({ length: n }, (_, i) => a + ((b - a) * (i + 0.5)) / n);
}
/** 场景自己报的错已经一条条说过了，控制台里的同一批就不再打一遍。 */
export function dropSceneErrors(logs: string[]) { for (let i = logs.length - 1; i >= 0; i--) if (/^\[error\] scene \S+ (failed|render error)/.test(logs[i]!)) logs.splice(i, 1); }
/** 控制台里的话，一样的合成一条（× 几次），最多 40 条。 */
export function consoleText(logs: readonly string[]): string {
  const n = new Map<string, number>();
  for (const l of logs) n.set(l, (n.get(l) ?? 0) + 1);
  return [...n].slice(0, 40).map(([l, k]) => (k > 1 ? `${l}  ×${k}` : l)).join('\n');
}
/** 秒，三位小数，末尾的 0 不写。 */
export const secs = (t: number) => t.toFixed(3).replace(/0$/, '');
