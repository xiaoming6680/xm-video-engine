// 改完看一轮（render.ts look、look.ts），和按同一套快扫（src/engine/sweep.ts）做的单项检查：framing 查出框、glyphs 查缺字、scan 收场景的警告。
import path from 'node:path';
import { parseTimes, ROOT } from './common';
import { brief } from './frames';
import { dropSceneErrors, makeDir, middle, num, outFile, range, secs, timeline, type Command, type Entry, type Job } from './job';
import { contactSheet, type Cell, type Group } from './sheet';
import type { SweepOptions, SweepReport } from '../src/engine/sweep';

declare const window: any; // page.evaluate 里跑的那几段用：__pdoom 是 main.ts 的导出接口

// 成片按 60 帧出，看的也是那几帧：第 n 帧的时刻要和导出时一模一样地算（n × 1/60），不然正好在切点上的那一帧会算到另一边去
const FPS = 60, timeOf = (n: number) => n * (1 / FPS);
/** t 那一刻、或者它之后的第一帧。 */
export function frameAt(t: number) { let n = Math.max(0, Math.floor(t * FPS) - 1); while (timeOf(n) < t) n++; return n; }

/** 快扫这些时刻，拿回报告。 */
async function sweep(job: Job, times: number[], o: SweepOptions): Promise<SweepReport> {
  await job.ask('准备快扫', () => job.page.evaluate((x) => window.__pdoom.sweepStart(x), o));
  for (let i = 0; i < times.length;) i += await job.ask(`渲 ${secs(times[i]!)} 秒往后`, () => job.page.evaluate((x) => window.__pdoom.sweepRun(x) as Promise<number>, times.slice(i, i + 200)));
  return job.ask('汇总', () => job.page.evaluate(() => window.__pdoom.sweepReport() as SweepReport));
}

// ---- 说成人话
const span = (s: { from: number; to: number }) => (s.to - s.from < 1e-6 ? `${secs(s.from)} s` : `${secs(s.from)}–${secs(s.to)} s`);
const hex = (c: readonly number[]) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
/** 报错的第一行和位置；前面那句「scene … render error」条目名已经写了，不用再说。 */
const why = (m: string) => brief(m).replace(/^scene \S+ render error: /, '渲染时报错：');
/** 出框的一条。歌词不进终端：只说第几个字、在哪。 */
export function outText(o: SweepReport['out'][number]): string {
  const whole = o.first === 1 && o.last === o.total, what = o.name ? `主体「${o.name}」` : whole ? `这张图层上的 ${o.total} 个字` : `第 ${o.first}${o.last > o.first ? `–${o.last}` : ''} 个字（这张图层共 ${o.total} 个）`;
  const at = `位置 (${o.box[0]}, ${o.box[1]})–(${o.box[2]}, ${o.box[3]})`;
  if (o.kind === 'cut') return `被裁  ${span(o)} [${o.id}]：${what}超出自己的图层 ${o.px} 像素，露不全，${at}：把这个图层（画布）开大`;
  return o.kind === 'off' ? `出框  ${span(o)} [${o.id}]：${what}从${o.side}出去 ${o.px} 像素，${at}` : `贴边  ${span(o)} [${o.id}]：${what}离${o.side}只有 ${o.px} 像素，${at}`;
}
export const missText = (m: SweepReport['missing'][number]) => `${m.ch} ${m.code}  ${m.how}  ×${m.n}  第一次在 ${m.first.toFixed(2)} s  场景：${m.scenes.join('、')}  字体：${m.fonts.join(' | ')}`;
/** 整份报告，一条一行；`step`：扫的时候隔几秒一帧。 */
export function verdict(r: SweepReport): string[] {
  const out: string[] = [];
  for (const e of r.errors) out.push(`出错  ${span(e)} [${e.id}]：${why(e.message)}`);
  for (const o of r.out) out.push(outText(o));
  if (r.out.length) out.push('      （故意顶出画面的字：画字的那几句用 bleed(() => …) 包起来，或在时间线条目里写 params: { bleed: true }，就不再报）');
  if (r.missing.length) out.push(`缺字  ${r.missing.length} 个字用的字体里没有：\n${r.missing.slice(0, 12).map((m) => `        ${missText(m)}`).join('\n')}${r.missing.length > 12 ? '\n        …（全部的跑 render.ts glyphs）' : ''}\n        中文字体是裁过的，改了文案要重裁：analysis/make_fonts_zh.py`);
  // 同一个颜色反复出现的（频闪）合成一条
  const colors = new Map<string, SweepReport['flat']>();
  for (const f of r.flat) { const k = `${hex(f.rgb)}${f.ids.length ? ` [${f.ids.join('、')}]` : '，这时候没有任何条目'}`; colors.set(k, [...(colors.get(k) ?? []), f]); }
  for (const [k, fs] of colors) out.push(`纯色  ${fs.slice(0, 3).map(span).join('、')}${fs.length > 3 ? ` 等 ${fs.length} 处` : ''}（共 ${fs.reduce((s, f) => s + f.frames, 0)} 帧）整屏只有 ${k}：不是故意留的空，就是东西没画出来`);
  for (const f of r.flashes) out.push(`闪光  ${span(f)} 一秒里最多闪 ${f.perSecond} 次（${f.regions.join('、')}），超过每秒 3 次的安全线：要不要改、加不加警告卡由人定`);
  for (const t of r.tones) if (t.issues.length) out.push(`发灰  [${t.id}] ${t.issues.join('；')}`);
  return out;
}

// ---- 看一轮
interface Window { from: number; to: number }
/** 看哪几段：--from、--to 一段；写了时刻的，每个时刻看它所在的条目里前后 2 秒，挨着切点就把切点另一边的几帧也带上。 */
function windows(job: Job, tl: Entry[], times: number[], whole: Window): Window[] {
  if (!times.length) return [whole];
  const edge = 3 / FPS, out: Window[] = [];
  for (const t of [...times].sort((a, b) => a - b)) {
    const e = tl.find((x) => t >= x.start && t < x.end), pad = num(job, 'around', 2);
    const w = e ? { from: Math.max(e.start - edge, t - pad), to: Math.min(e.end + edge, t + pad) } : { from: t - 0.5, to: t + 0.5 };
    const near = out.find((x) => w.from <= x.to && w.to >= x.from);
    if (near) { near.from = Math.min(near.from, w.from); near.to = Math.max(near.to, w.to); } else out.push({ from: Math.max(0, w.from), to: w.to });
  }
  return out;
}
/** 扫哪些帧：平时隔一帧（闪光、纯色看得出来），切点前后四帧一帧不落；太长就隔得更稀，一共不超过 `max` 帧。 */
export function sweepFrames(ws: readonly Window[], cuts: readonly number[], max: number): { times: number[]; step: number } {
  const total = ws.reduce((s, w) => s + (w.to - w.from) * FPS, 0), step = Math.max(2, Math.ceil(total / max)), set = new Set<number>();
  for (const w of ws) {
    const a = Math.max(0, frameAt(w.from)), b = Math.max(a + 1, frameAt(w.to));
    // （隔得比两三帧还远时成对地取：看得出那一刻东西停没停）
    for (let n = a; n < b; n += step) { set.add(n); if (step > 3 && n + 1 < b) set.add(n + 1); }
    for (const c of cuts) for (let n = frameAt(c) - 4; n < frameAt(c) + 4; n++) if (n >= a && n < b) set.add(n);
  }
  return { times: [...set].sort((a, b) => a - b).map(timeOf), step: step / FPS };
}
/** 拼图放哪几格：点名要看的时刻；每个切点前后逐帧；每个条目在这一段里均匀几张。 */
function pickCells(tl: Entry[], ws: Window[], times: number[], bad: (t: number) => boolean): Group[] {
  const cell = (n: number, label: string): Cell => ({ t: timeOf(n), label: `${secs(timeOf(n))}s ${label}`, bad: bad(timeOf(n)) });
  const groups: Group[] = [], inside = (t: number) => ws.some((w) => t > w.from + 1e-6 && t < w.to - 1e-6);
  const at = (t: number, more = ''): Cell => ({ t, label: `${secs(t)}s ${tl.find((x) => t >= x.start && t < x.end)?.id ?? ''}${more}`, bad: bad(t) });
  if (times.length === 1) { const t = times[0]!; groups.push({ title: `${secs(t)} 秒和它前后，每 0.1 秒一张`, cells: [...(t >= 0.1 ? [at(t - 0.1)] : []), at(t, '  ← 要看的'), at(t + 0.1), at(t + 0.2)] }); }
  if (times.length > 1) groups.push({ title: '要看的时刻', cells: times.map((t) => at(t)) });
  const cuts = tl.filter((e) => e.start > 1e-3 && inside(e.start)), few = cuts.length <= 4;
  const name = (e: Entry) => `${tl.filter((x) => x !== e && x.start < e.start && x.end >= e.start - 1e-3).map((x) => x.id).join('+') || '（空）'} → ${e.id}`;
  if (few) for (const e of cuts) { const n = frameAt(e.start); groups.push({ title: `切点 ${secs(e.start)}  ${name(e)}（逐帧）`, cells: [cell(n - 2, '前 2 帧'), cell(n - 1, '前 1 帧'), cell(n, '第 1 帧'), cell(n + 1, '第 2 帧')] }); }
  else groups.push({ title: `${cuts.length} 个切点，各看前后一帧${cuts.length > 12 ? '（只放前 12 个，其余缩短 --from、--to 再看）' : ''}`, cells: cuts.slice(0, 12).flatMap((e) => { const n = frameAt(e.start); return [cell(n - 1, `→ ${e.id}`), cell(n, e.id)]; }) });
  const parts = ws.flatMap((w) => tl.filter((e) => e.end > w.from + 0.1 && e.start < w.to - 0.1).map((e) => ({ e, a: Math.max(e.start, w.from), b: Math.min(e.end, w.to) }))), each = parts.length <= 3 ? 4 : 2;
  const show = parts.slice(0, 12);
  if (each === 4) for (const { e, a, b } of show) groups.push({ title: `[${e.id}] ${secs(e.start)}–${secs(e.end)}，这一段里均匀 4 张`, cells: [0, 1, 2, 3].map((i) => cell(Math.round((a + ((b - a) * (i + 0.5)) / 4) * FPS), '')) });
  else if (show.length) groups.push({ title: `每个条目里均匀 2 张${parts.length > 12 ? '（只放前 12 个条目）' : ''}`, cells: show.flatMap(({ e, a, b }) => [0.3, 0.75].map((k) => cell(Math.round((a + (b - a) * k) * FPS), e.id))) });
  return groups;
}

export const look: Command = async (job) => {
  const t0 = performance.now(), times = job.opt('t') ? parseTimes(job.opt('t', '')) : [], tl = await timeline(job);
  if (times.length > 12) throw new Error(`一次最多看 12 个时刻（写了 ${times.length} 个）：连着看一段用 --from、--to，只要图用 shot.ts`);
  if (!times.length && !job.opt('from') && !job.opt('to')) throw new Error('要看哪里：写一个时刻（look.ts 12.5），或者一段（look.ts --from 10 --to 15）');
  const ws = windows(job, tl, times, times.length ? { from: 0, to: 0 } : await range(job)), cuts = tl.map((e) => e.start).filter((t) => t > 1e-3);
  const on = tl.filter((e) => ws.some((w) => e.end > w.from && e.start < w.to)), swept = sweepFrames(ws, cuts, num(job, 'max', 240));
  // 量发灰：每个条目中段（只取扫到的那几帧）
  const tone = on.map((e) => ({ id: e.id, times: [...new Set(middle(e, 5).map((t) => swept.times.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a), -1)))].filter((t) => t >= e.start + Math.min(0.2, 0.15 * (e.end - e.start)) && t < e.end - Math.min(0.15, 0.1 * (e.end - e.start))) })).filter((x) => x.times.length);
  const r = await sweep(job, swept.times, { look: true, safe: num(job, 'safe', 22), tone }), took = performance.now() - t0;
  const marks = [...r.errors, ...r.out.filter((o) => o.kind !== 'near')], bad = (t: number) => marks.some((m) => t >= m.from - 1e-3 && t <= m.to + 1e-3);
  const label = times.length ? times.slice(0, 3).map(secs).join('_') : `${secs(ws[0]!.from)}-${secs(ws[0]!.to)}`, out = outFile(job, `out/look/look_${label}.png`);
  const pic = await contactSheet(job, pickCells(tl, ws, times, bad), 4, 480);
  await Bun.write(out, pic.png);
  // 点名要看的时刻再各存一张原尺寸
  const full: string[] = [], dir = makeDir(path.dirname(out));
  for (const t of times.slice(0, 4)) { const f = path.join(dir, `f_${secs(t)}.png`); await Bun.write(f, (await job.ask(`渲 ${t} 秒`, () => job.grab.still(t))).png); full.push(f); }
  const lines = verdict(r);
  job.out(`看了 ${ws.map(span).join('、')}：${on.map((e) => `${e.id}（${secs(e.start)}–${secs(e.end)}）`).join('、') || '没有条目'}，扫 ${r.frames} 帧${swept.step > 0.05 ? `（隔 ${(swept.step * FPS).toFixed(0)} 帧取一帧，太稀，闪光查不准：分段看）` : ''}，${(took / 1000).toFixed(1)} 秒，连拼图 ${((performance.now() - t0) / 1000).toFixed(1)} 秒`);
  job.out(`拼图：${out}`);
  if (full.length) job.out(`原尺寸：\n${full.join('\n')}`);
  job.out(lines.length ? lines.map((l) => (l.startsWith(' ') ? l : `! ${l}`)).join('\n') : '没查出问题：没有报错、出框、缺字、发灰、整屏纯色、超限的闪光。好不好看要自己看拼图');
  dropSceneErrors(job.logs);
  return r.errors.length ? 1 : 0;
};

// ---- 单项检查
/** from 到 to 每隔 step 秒一处；`pairs`：每处连着取两帧，看得出东西停没停。 */
function every(from: number, to: number, step: number, pairs = false): number[] {
  if (!(step > 0)) throw new Error(`--step 要大于 0，写的是 ${step}`);
  return Array.from({ length: Math.ceil((to - from) / step - 1e-6) }, (_, i) => from + i * step).flatMap((t) => (pairs ? [t, t + 1 / FPS] : [t]));
}

/** 整支片子查出框。 */
export const framing: Command = async (job) => {
  const { from, to } = await range(job), step = num(job, 'step', 0.25), safe = num(job, 'safe', 22), r = await sweep(job, every(from, to, step, true), { safe });
  const out = outFile(job, 'out/qa/framing.json'), hard = r.out.filter((o) => o.kind !== 'near');
  await Bun.write(out, JSON.stringify({ from, to, step, safe, out: r.out }, null, 1));
  job.out(`${from}–${to} 秒每 ${step} 秒查一次：${hard.length} 处出框或被裁，${r.out.length - hard.length} 处离边不到 ${safe} 像素 -> ${out}`);
  for (const o of r.out) job.out(`  ${outText(o)}`);
  if (r.out.length) job.out('  （正在动的不算；故意顶出画面的字用 bleed(() => …) 包起来，或在时间线条目里写 params: { bleed: true }）');
  for (const e of r.errors) job.err(`! ${span(e)} [${e.id}] 场景出错，这一段没查到：${why(e.message)}`);
  dropSceneErrors(job.logs);
  return hard.length || r.errors.length ? 1 : 0;
};

/** 画过、但用的字体里没有的字。 */
export const glyphs: Command = async (job) => {
  const { from, to } = await range(job), step = num(job, 'step', 0.1), r = await sweep(job, every(from, to, step), {});
  job.out(`${from}–${to} 秒每 ${step} 秒查一次（连同这些场景载入时画的）：${r.missing.length} 个缺字`);
  for (const m of r.missing) job.out(`  ${missText(m)}`);
  for (const e of r.errors) job.err(`! ${span(e)} [${e.id}] 场景出错，这一段没查到：${why(e.message)}`);
  dropSceneErrors(job.logs);
  return r.missing.length || r.errors.length ? 1 : 0;
};

/** 渲一遍不存图，把场景自己用 console.warn 报的问题（比如查走光的 MODESTY）全打出来。 */
export const scan: Command = async (job) => {
  const { from, to } = await range(job), step = num(job, 'step', 0.1), r = await sweep(job, every(from, to, step), {}), warn = r.warnings.filter((w) => !/404|deprecated/.test(w.text));
  job.out(`${from}–${to} 秒每 ${step} 秒渲一次：${warn.length} 条警告`);
  for (const w of warn) job.out(`[${w.level}] ${w.id.endsWith(' (init)') ? `[${w.id.slice(0, -7)}] 载入时` : `${secs(w.t)} s [${w.id}]`} ${w.text}`);
  job.logs.length = 0;
  return 0;
};
