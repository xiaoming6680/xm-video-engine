// 看图、查东西的命令：render.ts 的 shot（stills）、sheet、perf、info、cues、curves、track、tone、gpu；look、framing、scan、glyphs 在 review.ts。
// 用法写在 render.ts 开头。都跑在一个开着的页面上，不管那是常驻预览还是一次性的（job.ts）。
import path from 'node:path';
import type { INSPECT } from './client';
import { config, frameNames, parseSamples, parseTimes, ROOT } from './common';
import { brief, ContextLost } from './frames';
import { dropSceneErrors, makeDir, middle, num, outFile, pass, range, timeline, type Command, type Job } from './job';
import { framing, glyphs, look, scan } from './review';
import { contactSheet } from './sheet';
import { toneIssues, type Tone, type ToneLimits } from '../src/engine/tone';

declare const window: any; // page.evaluate 里跑的那几段用：__pdoom 是 main.ts 的导出接口

const samplesOf = (job: Job) => parseSamples(job.opt('samples', '1'), { min: num(job, 'min-samples', 4), max: num(job, 'max-samples', 324), tol: num(job, 'tol', 3) });
export const hist = (h: Record<string, number>) => Object.entries(h).sort((a, b) => +a[0] - +b[0]).map(([k, v]) => `${k}:${v}`).join(' ');

/** 一个个时刻出图；某一张出错不影响别的，最后一起报。`where`：没写 --out 时放哪；`all`：文件名全列出来。 */
const shots = (where: string, all: boolean): Command => async (job) => {
  const t0 = performance.now(), times = parseTimes(job.opt('t', '0')), names = frameNames(times), dir = makeDir(path.resolve(job.opt('out') ?? path.join(ROOT, where)));
  const samples = samplesOf(job), files: string[] = [], wrong: string[] = [];
  let slowest = 0;
  for (const [i, t] of times.entries()) {
    const a = performance.now();
    try {
      const r = await job.ask(`渲 ${t} 秒`, () => job.grab.still(t, samples, num(job, 'shutter', 0.5)), 3), f = path.join(dir, names[i]!);
      if (typeof samples !== 'number') job.out(`t=${t}：${r.samples} 个子帧`);
      await Bun.write(f, r.png);
      files.push(f);
      for (const x of r.failures) wrong.push(`${t} s [${x.id}] ${brief(x.message)}`);
    } catch (e) {
      if (e instanceof ContextLost || (e as { hung?: true }).hung || /context was destroyed|navigat|Target closed/i.test(String(e))) throw e; // 后面的也出不来了
      wrong.push(`${t} s 没有出图：${(e as Error).message}`);
    }
    slowest = Math.max(slowest, performance.now() - a);
  }
  job.out(`${files.length} 张，${((performance.now() - t0) / 1000).toFixed(1)} 秒${files.length > 1 ? `（最慢一张 ${(slowest / 1000).toFixed(1)} 秒）` : ''}`);
  job.out(files.length > 12 && !all ? `${files.slice(0, 3).join('\n')}\n…\n${files.at(-1)}` : files.join('\n'));
  if (wrong.length) job.err(`出错的（场景出错时图里是暗红底）：\n${wrong.map((w) => `! ${w}`).join('\n')}`);
  dropSceneErrors(job.logs);
  return wrong.length ? 1 : 0;
};

const sheet: Command = async (job) => {
  const from = num(job, 'from', config.VIDEO_START), to = num(job, 'to', config.VIDEO_START + 10), n = Math.max(1, Math.round(num(job, 'n', 12)));
  let times = Array.from({ length: n }, (_, i) => from + ((to - from) * i) / Math.max(1, n - 1));
  if (job.opt('times')) times = parseTimes(job.opt('times', ''));
  if (job.flag('cuts')) {
    // 每个切点前后各两格：前 0.1 秒、前一帧、后一帧、后 0.1 秒
    times = (await timeline(job)).slice(1).flatMap((e) => [e.start - 0.1, e.start - 1 / 60, e.start + 1 / 60, e.start + 0.1]);
    if (!times.length) throw new Error('--cuts：时间线上只有一个条目，没有切点');
  }
  const out = outFile(job, `out/sheets/sheet_${from}-${to}.png`);
  const r = await contactSheet(job, [{ cells: times.map((t) => ({ t, label: `${t.toFixed(2)}s` })) }], Math.max(1, Math.round(num(job, 'cols', 4))), 320);
  await Bun.write(out, r.png);
  job.out(out);
  if (r.failures.length) {
    const seen = new Set<string>();
    job.err(`有 ${new Set(r.failures.map((f) => f.t)).size} 格里的场景出错了（暗红底的）：\n${r.failures.filter((f) => !seen.has(f.id + f.message) && seen.add(f.id + f.message)).map((f) => `! ${f.t.toFixed(2)} s [${f.id}] ${brief(f.message)}`).join('\n')}`);
  }
  return 0;
};

const perf: Command = async (job) => {
  const from = num(job, 'from', config.VIDEO_START), to = num(job, 'to', config.VIDEO_START + 5);
  const r = await job.ask(`量 ${from}–${to} 秒的速度`, () => job.page.evaluate(async ({ from, to, samples, shutter }) => {
    const P = window.__pdoom, ms: number[] = [], buf = new Uint8Array(P.width * P.height * 4), used: Record<number, number> = {};
    P.pauseWatch(true);
    try {
      await P.still(from);
      // 每 60 帧看一次显卡上有几张纹理：一直涨就是漏（按尺寸留着渲染目标、画布没还）
      const tex: number[] = [P.engine.renderer.info.memory.textures];
      for (let t = from; t < to; t += 1 / 60) {
        await P.engine.ensure(t);
        const a = performance.now();
        P.at = t;
        await P.engine.prepare(t, 1 / 60, samples, shutter); // 逐帧载素材（Scene.prepare）也算这一帧的时间
        const k = P.engine.render(t, 1 / 60, false, samples, shutter);
        used[k] = (used[k] ?? 0) + 1;
        await P.engine.readPixelsAsync(buf);
        ms.push(performance.now() - a);
        if (ms.length % 60 === 0) tex.push(P.engine.renderer.info.memory.textures);
      }
      ms.sort((a, b) => a - b);
      return { n: ms.length, avg: ms.reduce((a, b) => a + b, 0) / ms.length, p50: ms[ms.length >> 1]!, p95: ms[Math.floor(ms.length * 0.95)]!, max: ms[ms.length - 1]!, used, tex };
    } finally { P.pauseWatch(false); }
  }, { from, to, samples: samplesOf(job), shutter: num(job, 'shutter', 0.5) }), 10);
  job.out(`${r.n} 帧  平均 ${r.avg.toFixed(1)}ms  p50 ${r.p50.toFixed(1)}  p95 ${r.p95.toFixed(1)}  最慢 ${r.max.toFixed(1)}  子帧数 ${hist(r.used)}`);
  job.out(`每 60 帧的纹理数（一直涨就是显存泄漏）：${r.tex.join(' ')}`);
  return 0;
};

const info: Command = async (job) => {
  // （歌词只报行号、时间、字数：原文不进终端）
  const r = await job.ask('读时间线和歌词行', () => job.page.evaluate(() => {
    const P = window.__pdoom;
    return { tl: P.timeline as { id: string; start: number; end: number }[], lines: P.engine.lyrics.lines.map((l: any) => ({ i: l.i, start: l.start, end: l.end, n: [...l.text].length, words: l.words.length })) as { i: number; start: number; end: number; n: number; words: number }[] };
  }));
  for (const e of r.tl) {
    job.out(`${e.id.padEnd(11)} ${e.start.toFixed(2).padStart(7)} – ${e.end.toFixed(2).padStart(7)}`);
    for (const l of r.lines.filter((x) => x.start >= e.start - 0.05 && x.start < e.end - 0.05)) job.out(`   第 ${String(l.i).padStart(2)} 行  ${l.start.toFixed(2).padStart(7)} – ${l.end.toFixed(2).padStart(7)}  ${l.n} 个字，${l.words} 个词`);
  }
  return 0;
};

const cues: Command = async (job) => {
  const list = await job.ask('载入所有场景，收集卡点', () => job.page.evaluate(() => window.__pdoom.cues()), 3), out = outFile(job, 'out/qa/cues.json');
  await Bun.write(out, JSON.stringify({ cues: list }, null, 1));
  job.out(`${list.length} 个卡点 -> ${out}`);
  return 0;
};

/** kfe 轨道画成图，配上拍点和切点：看不到动起来的样子，也能读出动作。 */
const curves: Command = async (job) => {
  const { from, to } = await range(job), step = num(job, 'step', 0.05);
  await job.ask('准备', () => job.page.evaluate(() => window.__pdoom.curvesStart()));
  await pass(job, from, to, step);
  const sheets: { scene: string; png: string; tracks: any[] }[] = await job.ask('画曲线图', () => job.page.evaluate(() => window.__pdoom.curves()));
  const dir = makeDir(path.resolve(job.opt('out') ?? path.join(ROOT, 'out/qa/curves')));
  for (const s of sheets) {
    const f = path.join(dir, `${s.scene.replace(/[^\w.-]+/g, '_')}.png`);
    await Bun.write(f, Buffer.from(s.png, 'base64'));
    job.out(`${s.scene}：${s.tracks.length} 条轨道 -> ${f}`);
    for (const r of s.tracks) {
      const keys = r.keys.map((k: any) => `${k.song}s${k.beatMs === null ? '' : Math.abs(k.beatMs) <= 17 ? '(拍上)' : `(拍${k.beatMs > 0 ? '+' : ''}${k.beatMs}ms)`}`).join(' ');
      job.out(`  ${r.id}${r.overridden ? ' ●' : ''}  ${r.segments.map((x: any) => x.shape).join(' / ')}  峰速 ${r.peakSpeed}/s @${r.peakAt}s  关键帧 ${keys}${r.note ? `\n    ! ${r.note}` : ''}`);
    }
  }
  await Bun.write(path.join(dir, 'curves.json'), JSON.stringify({ from, to, sheets: sheets.map(({ scene, tracks }) => ({ scene, tracks })) }, null, 1));
  if (!sheets.length) job.out(`${from}–${to} 秒里没有可拖的轨道：场景里用 engine/tracks.ts 的 kfe(t, '名字', 关键帧) 写的动作才画得出来`);
  return 0;
};

const track: Command = async (job) => {
  const { from, to } = await range(job);
  const data = await job.ask('逐帧读元素位置', () => job.page.evaluate(([a, b, f]) => window.__pdoom.track(a, b, f), [from, to, num(job, 'fps', 30)] as const), 3), out = outFile(job, 'out/qa/track.json');
  await Bun.write(out, JSON.stringify({ from, to, ...data }));
  const names = new Set<string>(data.frames.flatMap((f: { p: object }) => Object.keys(f.p)));
  job.out(`${data.frames.length} 帧，${names.size} 个登记了轨迹的元素 -> ${out}`);
  return 0;
};

/** 每个条目量几帧明暗，打印一张表，发灰的标出来。 */
const tone: Command = async (job) => {
  const { from, to } = await range(job), lim: Partial<ToneLimits> = { ...(job.opt('black') ? { black: num(job, 'black', 0) } : {}), ...(job.opt('white') ? { white: num(job, 'white', 0) } : {}) }, n = Math.max(1, Math.round(num(job, 'n', 5)));
  const rows: { id: string; start: number; end: number; times: number[]; tone: Tone | null; issues: string[] }[] = [], pc = (v: number) => v.toFixed(2).padStart(6);
  job.out(`${'条目'.padEnd(14)}${'时间'.padEnd(16)}最暗1%   5%   中位   95%  最亮1%  色度`);
  for (const e of (await timeline(job)).filter((x) => x.end > from && x.start < to)) {
    const times = middle(e, n), t: Tone | null = await job.ask(`量 [${e.id}] 的明暗`, () => job.page.evaluate((x) => window.__pdoom.tone(x), times)), issues = t ? toneIssues(t, lim) : [];
    rows.push({ id: e.id, start: e.start, end: e.end, times, tone: t, issues });
    job.out(`${e.id.padEnd(16)}${`${e.start.toFixed(2)}–${e.end.toFixed(2)}`.padEnd(16)}${t ? [t.p1, t.p5, t.p50, t.p95, t.p99, t.chroma].map(pc).join(' ') : '  全黑，没有可量的'}`);
    for (const m of issues) job.out(`    ! ${m}`);
  }
  const gray = rows.filter((r) => r.issues.length);
  job.out(gray.length ? `${rows.length} 个条目里 ${gray.length} 个发灰：${gray.map((r) => r.id).join('、')}` : `${rows.length} 个条目都没有发灰`);
  await Bun.write(outFile(job, 'out/qa/tone.json'), JSON.stringify({ limits: lim, entries: rows }, null, 1));
  return 0;
};

const gpu: Command = async (job) => {
  job.out(await job.ask('问显卡', () => job.page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')!, ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  })));
  return 0;
};

export const COMMANDS: Record<(typeof INSPECT)[number], Command> = { shot: shots('out/shot', false), stills: shots('out/stills', true), sheet, perf, info, cues, curves, track, tone, gpu, look, framing, scan, glyphs };
