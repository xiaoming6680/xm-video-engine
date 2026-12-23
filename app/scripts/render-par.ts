#!/usr/bin/env bun
// 整片导出：歌切成几段，每段一个浏览器渲（render.ts video --noaudio），几段一起跑，最后原样拼起来、配上声音。
//   bun scripts/render-par.ts [--workers 4] [--chunk 8] [--from <VIDEO_START>] [--to <VIDEO_END>] [--out <config.ts 的 OUT>]
//     --redo 12.5:15[,30:32]   只重渲碰得到这几段时间的，别的一律照旧用（改了什么自己清楚、只想快点看到那一处时用）
//     --keep-done              渲过的都照旧用，不核对改没改过
//     --vram-reserve 1.5       显存留几 GB 不用（NVIDIA）：放不下就先等着
//     --gain -3                声音增减多少 dB；--af <滤镜> 音频滤镜（默认 src/config.ts 的 AUDIO_FILTER）；--song <目录> 换一首歌
//     --enc x264|nvenc|amf|qsv|auto   编码器（默认 x264；显卡的先试编一小段，用不了自动退回）
//     --no-lock                不排队：默认别的渲染占着渲染锁时等着（common.ts）
//     其余参数原样交给 render.ts video：--samples auto --max-samples 108 --shutter 0.2 --crf 16 --scale 2 …
// 时间是歌曲秒。
//
// 续渲：渲好的段留在 out/<名>.seg/，中断了再跑同一条命令接着来。每段记着自己是用哪些源码、素材、调色、参数渲的（fingerprint.ts），对不上的
// 自动重渲，并说是哪个文件改了；对得上的跳过。
//
// 一起跑几段：Windows 用 Vulkan 时瓶颈在显卡，1080p 开一个浏览器显卡只用四成，三四个用到八成（约三倍的速度），再多只快 5%、每个还要占
// 1.5 GB 显存，所以默认 4。4K 时每个浏览器卡在自己 GPU 进程的 Canvas2D 上，两个和三个一样快（每个约 2.3 GB），默认 2。
//
// 停掉它（Ctrl+C、结束进程，或只停掉启动它的那层终端）会把每一段的 render.ts、ffmpeg、浏览器、Vite 一起收走；--no-watch 终端没了也接着渲。
// 以前残留的：bun scripts/kill-render.ts。
import path from 'node:path';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { trimServe } from './client';
import { AAC, APP, checkArgs, config, findFfmpeg, killTree, lockRender, orExit, ROOT, watchShells } from './common';
import { encodeArgs, parseEnc, pickEncoder } from './encoder';
import { changedSince, stampOf, type Manifest } from './fingerprint';
import { makeDir } from './job';

const argv = process.argv.slice(2);
// 自己的参数，其余的交给每一段的 render.ts
const OWN = ['workers', 'chunk', 'from', 'to', 'fps', 'gain', 'vram-reserve'], OWN_WORDS = ['out', 'af', 'redo', 'enc'], OWN_FLAGS = ['no-watch', 'keep-done'];
const [extra] = orExit(() => checkArgs(argv, [...OWN, 'scale', 'min-samples', 'max-samples', 'tol', 'shutter', 'crf'], [...OWN_WORDS, 'song', 'only', 'query', 'samples', 'preset', 'x264', 'channel', 'angle', 'url'], [...OWN_FLAGS, 'no-lock', 'software', 'headed']));
if (extra !== undefined) { console.error(`多出来一个「${extra}」：时间段写 --from、--to，只重渲一段写 --redo 起:止`); process.exit(2); }
const opt = (k: string, d = '') => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1]! : d; }, flag = (k: string) => argv.includes(`--${k}`);
/** --redo 起:止,起:止 */
const REDO = orExit(() => opt('redo').split(',').filter(Boolean).map((x) => {
  const [a, b, ...more] = x.split(':').map(Number);
  if (more.length || !Number.isFinite(a) || !Number.isFinite(b) || b! < a!) throw new Error(`--redo 写成 起:止（歌曲秒），几段用逗号隔开，写的是「${x}」`);
  return [a!, b!] as const;
}));
const ENC = orExit(() => parseEnc(opt('enc', 'x264')));

// 每一段的 render.ts、最后拼接的 ffmpeg：不管怎么结束都连子进程一起收掉
const kids = new Set<number>();
let cleaned = false, unlock = () => {};
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const pid of kids) killTree(pid);
  unlock();
}
function abort(why: string, code = 1) {
  console.error(`\n${why}，停掉导出（再跑同一条命令接着渲）`);
  cleanup();
  process.exit(code);
}
process.on('exit', cleanup);
process.on('SIGINT', () => abort('按了 Ctrl+C', 130));
process.on('SIGTERM', () => abort('收到结束信号', 143));
process.on('SIGHUP', () => abort('终端窗口关了', 129)); // （Windows 关掉控制台窗口也是它）
if (!flag('no-watch')) watchShells(() => abort('启动这次导出的终端没了'));

const pass: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const k = argv[i]!.replace(/^--/, '');
  if (OWN.includes(k) || OWN_WORDS.includes(k)) { i++; continue; }
  if (OWN_FLAGS.includes(k)) continue; // （每一段都盯着这个进程）
  pass.push(argv[i]!);
}
const FPS = +opt('fps', '60'), SONG = opt('song'), scale = Math.max(1, Math.round(+opt('scale', '1')));
const DUR: number = JSON.parse(readFileSync(path.join(ROOT, SONG || 'data', 'audio.json'), 'utf-8')).duration;
const from = +opt('from', String(config.VIDEO_START)), to = +opt('to', String(Math.min(DUR, config.VIDEO_END ?? Infinity)));
const out = path.resolve(opt('out') || path.join(ROOT, config.OUT)), workers = +opt('workers', scale >= 2 ? '2' : '4'), chunk = +opt('chunk', '8');
if (!(to > from)) { console.error(`--from ${from} --to ${to}：结束要比开始晚`); process.exit(2); }
const segDir = makeDir(path.join(path.dirname(out), `${path.basename(out, '.mp4')}.seg`));
const encoder = await pickEncoder(findFfmpeg(), ENC, [config.W * scale, config.H * scale], (m) => console.log(m));

// ---- 切段，看哪些要渲
interface Chunk { k: number; a: number; b: number; file: string }
/** 渲好的一段旁边的 .done。 */
interface Done { params: string; said: string; used: Manifest }
// 按整帧切：[n0, n1)
const n0 = Math.round(from * FPS), nEnd = Math.round(to * FPS), step = Math.max(1, Math.round(chunk * FPS));
const chunks: Chunk[] = [];
for (let n = n0, k = 0; n < nEnd; n += step, k++) {
  const b = Math.min(nEnd, n + step);
  chunks.push({ k, a: n, b, file: path.join(segDir, `c${String(k).padStart(3, '0')}_${n}-${b}.mp4`) });
}
const span = (c: Chunk) => `${(c.a / FPS).toFixed(2)}–${(c.b / FPS).toFixed(2)} s`;
/** 影响画面和编码的参数（先后不论）；帧率、起止在文件名里或者每段都一样，也写上。 */
const PARAMS = [...pass.join(' ').split(/ ?--/).filter((x) => x && x !== 'no-lock').sort(), `fps ${FPS}`, encodeArgs(encoder, { crf: opt('crf', '16'), preset: opt('preset') || undefined, x264: opt('x264', 'aq-mode=3'), quick: false, fps: FPS }).join(' ')].join(' | ');
const stamps = new Map<string, string>();
const stamp = (f: string) => { let s = stamps.get(f); if (s === undefined) stamps.set(f, (s = stampOf(f))); return s; };
/** 这一段还不能直接用的原因；null = 渲好了，和现在的代码也对得上。 */
function whyNot(c: Chunk): string | null {
  if (!existsSync(`${c.file}.done`) || !existsSync(c.file) || statSync(c.file).size === 0) return '还没渲';
  if (flag('keep-done')) return null;
  let d: Partial<Done>;
  try { d = JSON.parse(readFileSync(`${c.file}.done`, 'utf-8')) as Partial<Done>; } catch { d = {}; }
  if (!d.used) return '旧版脚本渲的，没记用了哪些文件';
  if (d.params !== PARAMS) return '渲染参数和上次不一样';
  const diff = changedSince(d.used, stamp);
  return diff.length ? `改过 ${diff.slice(0, 3).join('、')}${diff.length > 3 ? ` 等 ${diff.length} 个文件` : ''}` : null;
}
function plan(): Chunk[] {
  const why = new Map(chunks.map((c) => [c, whyNot(c)])), hit = (c: Chunk) => REDO.some(([a, b]) => c.b / FPS > a && c.a / FPS < Math.max(b, a + 1 / FPS));
  const groups = new Map<string, Chunk[]>();
  for (const [c, w] of why) if (w && w !== '还没渲') groups.set(w, [...(groups.get(w) ?? []), c]);
  const say = (head: string, tail: string) => { for (const [w, cs] of groups) console.log(`${head}：${cs.length} 段（${cs.slice(0, 4).map(span).join('、')}${cs.length > 4 ? '……' : ''}），${w}${tail}`); };
  if (!REDO.length) { say('重渲', groups.size ? '。只想重渲其中一处：--redo 起:止；确定不影响画面：--keep-done' : ''); return chunks.filter((c) => why.get(c)); }
  if (!chunks.some(hit)) throw new Error(`--redo ${opt('redo')} 不在这次导出的 ${from}–${to} 秒里`);
  for (const [w, cs] of groups) { const left = cs.filter((c) => !hit(c)); if (left.length) groups.set(w, left); else groups.delete(w); }
  say('注意，这几段和现在的代码对不上，照 --redo 的意思没有动', '。要一起重渲就去掉 --redo');
  return chunks.filter((c) => hit(c) || why.get(c) === '还没渲');
}
const todo = orExit(plan);
console.log(`${chunks.length} 段，每段 ${step} 帧，要渲 ${todo.length} 段，一起渲 ${workers} 段 -> ${segDir}`);
// （先作废再渲：渲到一半停了，下次不会把新旧拼在一起）
for (const c of todo) rmSync(`${c.file}.done`, { force: true });

// ---- 显存（NVIDIA，nvidia-smi）：放得下一个浏览器、还余 --vram-reserve GB，才开下一个；还是快满了，就停掉最新的那段，稍后重来。
// 显存吃满时 Windows 会重置显卡驱动，整个桌面卡死（4K 开三个浏览器时出过）。每个浏览器 1080p 约 1.5 GB、4K 约 2.5 GB，边跑边按实际的修正
function vram(): { used: number; total: number } | null {
  try {
    const r = Bun.spawnSync(['nvidia-smi', '--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits']);
    const [u, t] = r.stdout.toString().split('\n')[0]!.split(',').map(Number);
    return r.exitCode === 0 && u! >= 0 && t! > 0 ? { used: u!, total: t! } : null;
  } catch { return null; /* 没有 nvidia-smi：不是 N 卡，不看显存 */ }
}
// 占锁：每一段的 render.ts 看到这个进程占着，就直接用；再请开着的常驻预览把载过的场景放掉
if (todo.length && !flag('no-lock')) unlock = await lockRender(`${path.basename(ROOT)} render-par ${path.basename(out)}`);
if (todo.length) await trimServe();
const RESERVE = +opt('vram-reserve', '1.5') * 1024, VRAM0 = vram();
let perBrowser = (scale >= 2 ? 2.5 : 1.5) * 1024;
const live: { pid: number; at: number; evicted?: boolean }[] = [];
if (VRAM0) setInterval(() => {
  const v = vram();
  if (!v || !live.length) return;
  perBrowser = Math.max(perBrowser, (v.used - VRAM0.used) / live.length);
  if (v.total - v.used < 512 && live.length > 1) {
    const newest = live.reduce((a, b) => (b.at > a.at ? b : a));
    if (!newest.evicted && newest.pid) { newest.evicted = true; console.log(`显存快满了（${v.used}/${v.total} MB）：停掉最新的那段，稍后重来`); killTree(newest.pid); }
  }
}, 2000).unref();
/** 等到显存放得下再多一个浏览器，占上位子（查和占是一步：几段是同时开始的）。 */
async function slot() {
  for (;;) {
    const v = VRAM0 && live.length ? vram() : null;
    // （刚开的浏览器还没占满：正在跑的每个都按占满算）
    const fits = !v || Math.max(v.used, VRAM0!.used + live.length * perBrowser) + perBrowser + RESERVE <= v.total;
    if (fits) { const me: (typeof live)[number] = { pid: 0, at: performance.now() }; live.push(me); return me; }
    await Bun.sleep(2000); // 显存没有通知，隔一会儿看一眼
  }
}

// ---- 渲
const t0 = performance.now(), minutes = () => ((performance.now() - t0) / 60000).toFixed(1);
let next = 0, finished = chunks.length - todo.length, failed = 0;
async function run(c: Chunk, attempt = 1): Promise<void> {
  const me = await slot(), manifest = `${c.file}.used.json`;
  // （用这个 bun 本身，中间没有 cmd.exe；--parent：这个进程没了，那一段也停）
  const args = [process.execPath, 'scripts/render.ts', 'video', '--from', String(c.a / FPS), '--to', String(c.b / FPS), '--fps', String(FPS), '--noaudio', '--out', c.file, '--manifest', manifest, '--enc', encoder, '--parent', String(process.pid), ...pass];
  const p = Bun.spawn(args, { cwd: APP, stdout: 'pipe', stderr: 'pipe', env: process.env });
  kids.add(p.pid);
  me.pid = p.pid;
  const [so, se] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  live.splice(live.indexOf(me), 1);
  kids.delete(p.pid);
  if (me.evicted) return run(c, attempt);
  const frames = /\((\d+) frames in/.exec(so)?.[1], tail = (n: number) => (se || so).trim().split('\n').slice(-n).join('\n');
  if (p.exitCode === 0 && frames && +frames === c.b - c.a && existsSync(c.file)) {
    const done: Done = { params: PARAMS, said: so.split('\n').filter((l) => /sub-frames|wrote/.test(l)).join('\n'), used: JSON.parse(readFileSync(manifest, 'utf-8')) as Manifest };
    writeFileSync(`${c.file}.done`, JSON.stringify(done, null, 1), 'utf-8');
    rmSync(manifest, { force: true });
    finished++;
    console.log(`第 ${c.k} 段（${span(c)}）好了  [${finished}/${chunks.length}，${minutes()} 分钟]  ${/sub-frames[^\n]*/.exec(so)?.[0] ?? ''}`);
    if (/SCENE ERRORS|render error/.test(se)) console.log(`! 第 ${c.k} 段里有场景出错，画面是暗红底：\n${tail(8)}`);
  } else if (attempt < 2) {
    console.log(`第 ${c.k} 段（${span(c)}）没渲成（退出码 ${p.exitCode}），再试一次：\n${tail(8)}`);
    return run(c, attempt + 1);
  } else {
    failed++;
    console.log(`第 ${c.k} 段（${span(c)}）两次都没渲成：\n${tail(12)}`);
  }
}
await Promise.all(Array.from({ length: Math.min(workers, todo.length) }, async () => { while (next < todo.length) await run(todo[next++]!); }));
unlock();
if (failed) { console.log(`${failed} 段没渲成（原因在上面）；改好以后再跑同一条命令，只渲缺的`); process.exit(1); }

// ---- 原样拼起来，配上同一段歌
const list = path.join(segDir, 'list.txt');
writeFileSync(list, chunks.map((c) => `file '${c.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
const dur = ((nEnd - n0) / FPS).toFixed(4), gain = +opt('gain', '0'); // （正式版压真峰值：--gain -4.5 这样）
// 滤镜：--af，没写用 src/config.ts 的 AUDIO_FILTER（比如压一压太响的母带），再没有就原样；歌放完以后补静音
const audio = [flag('af') ? opt('af') : config.AUDIO_FILTER ?? '', gain && `volume=${gain}dB`, 'apad', `atrim=0:${dur}`].filter(Boolean).join(',');
const ff = Bun.spawn([findFfmpeg(), '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
  '-ss', String(n0 / FPS), '-t', dur, '-i', SONG ? path.join(ROOT, SONG, 'song.wav') : path.join(ROOT, config.AUDIO), '-filter_complex', `[1:a]${audio}[a]`,
  '-map', '0:v', '-map', '[a]', '-c:v', 'copy', ...AAC, '-movflags', '+faststart', out], { stdout: 'inherit', stderr: 'inherit' });
kids.add(ff.pid);
await ff.exited;
kids.delete(ff.pid);
if (ff.exitCode === 0) console.log(`wrote ${out}（${minutes()} 分钟）`);
else { console.error(`拼接没做成（ffmpeg 退出码 ${ff.exitCode}，原因在上面）；各段都在 ${segDir}`); process.exitCode = 1; }
