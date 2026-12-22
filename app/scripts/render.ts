#!/usr/bin/env bun
// Offline renderer. Drives the app in headless Edge/Chrome (?export=1) and either
//   stills:  bun scripts/render.ts stills --t 110.5,120,130:131:0.1 [--only id1,id2] [--out dir]
//            （时刻，或 起:止:步长；只载入这些时刻用到的场景；某一张出错不影响别的，最后列出来。反复看图用下面的 serve）
//   serve:   bun scripts/render.ts serve [--idle 30] [--port N]
//            常驻预览：Vite、浏览器、页面一直开着，只监听 127.0.0.1。出图用 bun scripts/shot.ts 12.5,13（一张不到一秒，改了文件自动换上）；
//            打印的地址在浏览器里打开就是带播放的预览。--idle 分钟没人用自己关（0 = 不关），占着显存，不用了就关
//   sheet:   bun scripts/render.ts sheet --from 105 --to 120 [--n 12] [--cols 4] [--only ids] [--out file.png]   (or --times a,b,c | --cuts)
//   perf:    bun scripts/render.ts perf --from 110 --to 115 [--only ids] [--samples 1] [--shutter 0.5]
//            (frame times, and the GPU texture count every 60 frames: a count that keeps climbing is a VRAM leak)
//   video:   bun scripts/render.ts video [--from 105] [--to 204.11] [--fps 60] [--crf 16] [--samples 1] [--shutter 0.5] [--out ../out/film.mp4] [--noaudio] [--af <ffmpeg audio filters>]
//            keep --fps 60 for every cut shown to people, drafts included (docs/README.md 少返工的做法); 30 fps is for beatcheck / animatic
//            --samples N averages N sub-frames per frame over shutter×(1/fps): motion blur + temporal AA;
//            --samples auto picks the count per frame (4, 12, 36, 108 or 324, see Engine.render)
//   beatcheck: bun scripts/render.ts beatcheck [--out ../out/check/beatcheck.mp4]   (the song over the analysis: bars,
//            beats, sections, sound events, lyric lines by number; docs/音乐分析.md. 30 fps, fast encode)
//   animatic:  bun scripts/render.ts animatic [--from] [--to] [--out ../out/animatic/animatic.mp4]   (the timeline with a
//            slate on every frame: bar "06/63", shot id, section, beats; step 3. 30 fps, 1 sample, fast encode)
//   info:    bun scripts/render.ts info   (the timeline and every lyric line: index, times, length — never the text)
//   scan:    bun scripts/render.ts scan [--from 0] [--to <end>] [--step 0.1]   (renders without saving; prints the scenes' warnings)
//   cues:    bun scripts/render.ts cues [--out ../out/qa/cues.json]   (scenes' cues + cuts, for tools/qa/cuecheck.py)
//   curves:  bun scripts/render.ts curves [--from a --to b] [--step 0.05] [--out ../out/qa/curves]
//            (the scenes' draggable keyframe tracks, kfe in engine/tracks.ts, as graph images per scene: value, speed,
//            beats, bars, cuts; prints each segment's shape — 快出慢停, 对称缓动 … — and how far each key is from a beat)
//   track:   bun scripts/render.ts track [--from a --to b] [--fps 30] [--out ../out/qa/track.json]
//            (every frame: where each scene's tracked elements are on screen, Scene.track; for tools/qa/trackcheck.py)
//   tone:    bun scripts/render.ts tone [--from a --to b] [--n 5] [--black 0.06] [--white 0.8] [--out ../out/qa/tone.json]
//            不用参考片也能查发灰：每个条目中段取 --n 帧量亮度分位，报出黑位抬高（最暗的 1% 高过 --black）和高光不到顶（最亮的 1%
//            低于 --white）的条目。纯黑边、细小的亮字不算。夜景、雾天本来就这样，只是挑出来给人看。--query grade=off 看没调过的
//   glyphs:  bun scripts/render.ts glyphs [--from 0] [--to <end>] [--step 0.1]   (every character drawn in a font that lacks
//            it — Canvas2D falls back to a system font, outlines come out blank; exit code 1 if any)
//   --song <dir> (all modes): the song from <dir>/song.wav + audio.json + events.json (+ lyrics.json) instead of the
//            project's audio/ and data/ — e.g. a reference film's music in refs/<name>/ (tools/grid_song.py makes one)
//   --scale N (all modes): render at N× the W x H layout of src/config.ts (--scale 2 = 4K for 1920x1080).
//   --query k=v (all modes): extra URL parameters for the app (e.g. style=wire for look tests).
//   --channel msedge (all modes): drive installed Edge (default here: msedge; there is no Chrome on this machine).
//   --angle vulkan (all modes): the browser's GL backend (default: vulkan on Windows, metal on macOS; see ANGLE below).
//   --no-lock (video, beatcheck, animatic): don't queue for the GPU. By default only one of these renders runs at a time, across
//            projects and Blender (the render lock, scripts/common.ts); the others wait and say who holds it.
// Times are SONG seconds; the video is the song from VIDEO_START to VIDEO_END (src/config.ts).
// ffmpeg: $FFMPEG, PATH, or the known installs (scripts/common.ts). Output is BT.709 and tagged as such.
// (a server for --url must serve THIS app; without --url a private no-HMR server is started for the run).
// The run takes what it started (vite, ffmpeg, the browser) down with it, also on Ctrl+C / SIGTERM, and stops when the
// shells it was started from are gone (a task stop that ends only the outer shell); --parent <pid> watches that process
// instead (render-par passes its own), --no-watch keeps running. Leftovers of older runs: bun scripts/kill-render.ts.
import { chromium, type Page } from 'playwright-core';
import { mkdirSync as mkdirSync0, existsSync } from 'node:fs';
import path from 'node:path';
import { checkArgs, config, findFfmpeg, findServe, frameNames, killTree, lockRender, orExit, parseSamples, parseTimes, watchParents, watchShells } from './common';
import { brief, ContextLost, grabber } from './frames';
import { serve } from './serve';
import { TONE_LIMITS, toneIssues, type Tone } from '../src/engine/tone';
// (Bun on Windows throws EEXIST for an existing directory with a non-ASCII path, even with recursive)
const mkdirSync = (p: string, o: { recursive: boolean }) => { if (!existsSync(p)) mkdirSync0(p, o); };

const argv = process.argv.slice(2);
const MODES = ['stills', 'serve', 'sheet', 'perf', 'video', 'beatcheck', 'animatic', 'info', 'scan', 'cues', 'curves', 'track', 'tone', 'glyphs', 'gpu'];
const mode = argv[0] ?? '';
if (!MODES.includes(mode)) { console.error(`第一个参数写要做什么：${MODES.join('、')}（用法见文件开头）`); process.exit(2); }
const [, extra] = orExit(() => checkArgs(argv, ['from', 'to', 'n', 'cols', 'step', 'fps', 'scale', 'min-samples', 'max-samples', 'tol', 'shutter', 'crf', 'black', 'white', 'parent', 'idle', 'port'],
  ['t', 'times', 'out', 'only', 'query', 'song', 'samples', 'preset', 'x264', 'af', 'channel', 'angle', 'url'], ['cuts', 'noaudio', 'headed', 'software', 'no-watch', 'no-lock']));
if (extra !== undefined) { console.error(`多出来一个「${extra}」：时刻写在 --t 后面，时间段写 --from、--to`); process.exit(2); }
const opt = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const flag = (k: string) => argv.includes(`--${k}`);
const APP = path.resolve(import.meta.dir, '..');
const SCALE = Math.max(1, Math.round(+opt('scale', '1')!));
// the logical frame (src/config.ts W x H)
const LW = config.W, LH = config.H;
const OW = LW * SCALE, OH = LH * SCALE; // output size
// --samples N (fixed) or --samples auto [--min-samples 4] [--max-samples 324] [--tol 3] (adaptive, see Engine.render)
const SAMPLES = orExit(() => parseSamples(opt('samples', '1')!, { min: +opt('min-samples', '4')!, max: +opt('max-samples', '324')!, tol: +opt('tol', '3')! }));
// --t / --times：先看懂再开浏览器
const TIMES = orExit(() => (mode === 'stills' ? parseTimes(opt('t') ?? '0') : opt('times') ? parseTimes(opt('times')!) : null));
const hist = (h: Record<string, number>) => Object.entries(h).sort((a, b) => +a[0] - +b[0]).map(([k, v]) => `${k}:${v}`).join(' ');
const ROOT = path.resolve(APP, '..');
const FFMPEG = findFfmpeg();
const VIDEO_START = config.VIDEO_START, VIDEO_END = config.VIDEO_END ?? Infinity;
// --song <dir>: another song's files (relative to the project root), see the header
const SONG = opt('song')?.replace(/\\/g, '/').replace(/\/$/, '');
const SONG_AUDIO = SONG ? path.join(ROOT, SONG, 'song.wav') : path.join(ROOT, config.AUDIO);
if (SONG && !existsSync(SONG_AUDIO)) throw new Error(`--song ${SONG}: ${SONG_AUDIO} not found`);

// the processes this run started (vite, ffmpeg): killed with their children however the run ends; the browser is
// Playwright's (closed on exit), and an abort takes this process's whole tree down with it
const kids = new Set<number>();
let cleaned = false, unlock = () => {};
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const pid of kids) killTree(pid);
  unlock();
}
function abort(why: string, code = 1) {
  console.error(`\n${why}: stopping the render`);
  cleanup();
  if (process.platform === 'win32') killTree(process.pid); // (the browser too; ends this process)
  process.exit(code);
}
process.on('exit', cleanup);
process.on('SIGINT', () => abort('SIGINT', 130));
process.on('SIGTERM', () => abort('SIGTERM', 143));
const orphaned = () => abort('the process that started this render is gone');
// (serve outlives the shell that started it: --idle or shot.ts --stop ends it)
if (opt('parent')) watchParents([+opt('parent')!], orphaned); else if (!flag('no-watch') && mode !== 'serve') watchShells(orphaned);

async function reachable(url: string) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); return r.ok; } catch { return false; }
}

/** `live`：开着热更新（serve）；导出时关着，渲到一半改文件不会让页面重新载入。 */
async function ensureServer(live: boolean): Promise<{ url: string; stop: () => void }> {
  // Only an explicit --url is reused: a server already on 5173 may belong to another project (several projects
  // share this engine), so by default every run starts its own server for this app.
  const url = opt('url');
  if (url) { if (await reachable(url)) return { url, stop: () => {} }; throw new Error(`--url ${url} is not reachable`); }
  // a port nobody answers on: with --strictPort a taken port makes our vite exit, and the run would then render
  // whichever project's server holds that port (it happened with other projects' renders running)
  let port = +(opt('port') ?? 0);
  for (let i = 0; i < 40 && !port; i++) { const p = 5300 + Math.floor(Math.random() * 500); if (!(await reachable(`http://127.0.0.1:${p}`))) port = p; }
  if (!port) throw new Error('no free port in 5300-5799 for the render server');
  // no live reload: a file saved mid-render must not reload the page
  // (bun x, not bunx: started straight from this bun, no cmd.exe shim in between; --strictPort marks a render server,
  // kill-render.ts goes by it)
  const env = { ...process.env, PDOOM_NO_HMR: live ? undefined : '1' };
  const proc = Bun.spawn([process.execPath, 'x', 'vite', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: APP, stdout: 'ignore', stderr: 'ignore', env });
  kids.add(proc.pid);
  const u = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100 && !(await reachable(u)); i++) {
    if (proc.exitCode !== null) throw new Error(`the render server (vite on ${port}) exited before answering: port taken? rerun`);
    await Bun.sleep(100);
  }
  if (proc.exitCode !== null) throw new Error(`the render server (vite on ${port}) is not ours: it exited, another server answers there; rerun`);
  // (bunx starts vite as a child: kill the whole tree, or every run leaves a vite behind — 118 had piled up and starved
  // the renders of memory)
  const stop = () => { killTree(proc.pid); proc.kill(); kids.delete(proc.pid); };
  return { url: u, stop };
}

// ANGLE backend (--angle <name>): Metal on macOS, Vulkan on Windows, the browser's default elsewhere.
// Windows: Direct3D 11 copies every Canvas2D layer into WebGL through the GPU process (~20 ms per 1920x1080 upload,
// one CPU core busy, the GPU mostly idle); Vulkan shares it: a 12-sub-frame frame of light painting 980 -> 50 ms.
// The two differ by a few levels in raymarched clouds and text edges: patch a film rendered before with its backend
// (--angle d3d11) so the spliced chunks match.
const ANGLE_NAME = opt('angle', process.platform === 'darwin' ? 'metal' : process.platform === 'win32' ? 'vulkan' : '');
const ANGLE = ANGLE_NAME ? [`--use-angle=${ANGLE_NAME}`] : [];

// stills, sheets and the resident page load a scene when a frame first needs it; the others visit every scene anyway
const LAZY = ['stills', 'sheet', 'serve', 'tone'].includes(mode);

async function openPage(url: string) {
  const browser = await chromium.launch({
    channel: opt('channel', 'msedge'),
    headless: !flag('headed'),
    args: [...ANGLE, '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  });
  const page = await browser.newPage({ viewport: { width: LW, height: LH }, deviceScaleFactor: 1 });
  const logs: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  const only = opt('only');
  // a video of a part of the song (each render-par chunk) loads only the scenes in it (main.ts ?span)
  const span = mode === 'video' && opt('from') && opt('to') ? `&span=${opt('from')},${opt('to')}` : '';
  const modeQ = (LAZY ? '&lazy=1' : '') + (mode === 'beatcheck' ? '&beatcheck=1' : mode === 'animatic' ? '&animatic=1' : mode === 'glyphs' ? '&glyphcheck=1' : '') + (SONG ? `&song=${encodeURIComponent(SONG)}` : '') + span;
  await page.goto(`${url}/?export=1${modeQ}${only ? `&only=${only}` : ''}${SCALE !== 1 ? `&scale=${SCALE}` : ''}${opt('query') ? `&${opt('query')}` : ''}`);
  await page.waitForFunction(() => (window as any).__pdoom?.ready || (window as any).__pdoom?.error, null, { timeout: 120000 });
  const err = await page.evaluate(() => (window as any).__pdoom.error);
  if (err) throw new Error(`app failed to boot:\n${err}\n${logs.join('\n')}`);
  // a backend the machine can't run falls back to software GL (SwiftShader): ~100x slower, stop instead
  const gpu: string = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl ? String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : 'no WebGL2';
  });
  if (/SwiftShader|llvmpipe|Basic Render|no WebGL2/i.test(gpu) && !flag('software')) throw new Error(`--angle ${ANGLE_NAME || '(default)'} runs on ${gpu}, not the GPU: try --angle d3d11 (or --software to render anyway)`);
  const size: [number, number] = await page.evaluate(() => [(window as any).__pdoom.width ?? 0, (window as any).__pdoom.height ?? 0]);
  if (size[0] !== OW || size[1] !== OH) throw new Error(`app renders ${size[0]}x${size[1]}, expected ${OW}x${OH} (--scale ${SCALE})`);
  return { browser, page, logs };
}

// A lost WebGL context (VRAM ran out: other renders on the same GPU, or a scene that keeps making targets) surfaces
// only as a bare `evaluate: undefined` from a pixel read, and modes that read nothing back finish with blank output.
// Asked after every run: the song time it was lost at (NaN if unknown), or null when it was not lost or the page can
// no longer answer.
async function contextLost(page: Page): Promise<{ at: number } | null> {
  const ask = page.evaluate(() => { const at = (window as any).__pdoom?.contextLost?.(); return at == null ? null : { at: Number(at) }; });
  // (a hung page must not hold up the error it is asked about: give it 5 s)
  try { return await Promise.race([ask, Bun.sleep(5000).then(() => null)]); } catch { return null; }
}

class ContextLostError extends Error {}
/** `cause`: the error the run failed with; none when the run finished (its output after the loss is blank). */
function contextLostError(at: number, cause?: unknown) {
  const where = Number.isFinite(at) ? `（渲染到歌曲第 ${at.toFixed(3)} 秒时）` : '';
  return new ContextLostError(
    `显卡的 WebGL 上下文已丢失${where}。常见原因是显存耗尽：其他渲染正在同时使用同一张显卡，或场景逐帧新建渲染目标、画布而未释放。`
    + '应排队渲染，同一时间只让一个渲染使用显卡；独占显卡后仍出现此错误，可用 render.ts perf 查看纹理数是否随帧数持续上涨。'
    + (cause === undefined ? '\n该模式不读回像素，因此没有报错；丢失之后输出的画面为空白。' : `\n原始错误：${cause instanceof Error ? cause.message : String(cause)}`),
  );
}

/** 一个个时刻出图；某一张出错不影响别的，最后一起报。 */
async function stills(page: Page, times: number[], outDir: string) {
  mkdirSync(outDir, { recursive: true });
  const files: string[] = [], wrong: string[] = [], names = frameNames(times), grab = grabber(page);
  try {
    for (const [i, t] of times.entries()) {
      try {
        const r = await grab.still(t, SAMPLES, +opt('shutter', '0.5')!), f = path.join(outDir, names[i]!);
        if (typeof SAMPLES !== 'number') console.log(`t=${t}: ${r.samples} sub-frames`);
        await Bun.write(f, r.png);
        files.push(f);
        for (const x of r.failures) wrong.push(`${t} s [${x.id}] ${brief(x.message)}`);
      } catch (e) {
        if (e instanceof ContextLost) throw e; // 后面的也出不来了
        wrong.push(`${t} s 没有出图：${(e as Error).message}`);
      }
    }
  } finally { grab.stop(); }
  console.log(files.join('\n'));
  if (wrong.length) { console.error(`出错的（场景出错时图里是暗红底）：\n${wrong.join('\n')}`); process.exitCode = 1; }
}

async function sheet(page: Page, times: number[], cols: number, out: string) {
  const dataUrl: string = await page.evaluate(async ({ times, cols }) => {
    const P = (window as any).__pdoom;
    // cells: the long side 320 px, the frame's aspect
    const W = P.width / P.scale, H = P.height / P.scale, k = 320 / Math.max(W, H);
    const cw = Math.round(W * k), ch = Math.round(H * k), pad = 4, lab = 18;
    const rows = Math.ceil(times.length / cols);
    const cv = document.createElement('canvas');
    cv.width = cols * (cw + pad) + pad; cv.height = rows * (ch + lab + pad) + pad;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#222'; c.fillRect(0, 0, cv.width, cv.height);
    const src = document.getElementById('c') as HTMLCanvasElement;
    // (await: a scene that loads per frame, Scene.prepare, has its frame only once still() resolves)
    for (const [i, t] of (times as number[]).entries()) {
      await P.still(t);
      const x = pad + (i % cols) * (cw + pad), y = pad + Math.floor(i / cols) * (ch + lab + pad);
      c.drawImage(src, x, y + lab, cw, ch);
      c.fillStyle = '#ddd'; c.font = '13px monospace'; c.fillText(`${t.toFixed(2)}s`, x + 2, y + 13);
    }
    return cv.toDataURL('image/png');
  }, { times, cols });
  mkdirSync(path.dirname(out), { recursive: true });
  await Bun.write(out, Buffer.from(dataUrl.split(',')[1]!, 'base64'));
}

/** 每个条目量几帧明暗，打印一张表，发灰的标出来。 */
async function tone(page: Page, from: number, to: number, out: string) {
  const lim = { black: +opt('black', String(TONE_LIMITS.black))!, white: +opt('white', String(TONE_LIMITS.white))! }, n = Math.max(1, Math.round(+opt('n', '5')!));
  const tl: { id: string; start: number; end: number }[] = await page.evaluate(() => (window as any).__pdoom.timeline);
  const rows: { id: string; start: number; end: number; times: number[]; tone: Tone | null; issues: string[] }[] = [];
  const pc = (v: number) => v.toFixed(2).padStart(6);
  console.log(`${'条目'.padEnd(14)}${'时间'.padEnd(16)}最暗1%   5%   中位   95%  最亮1%  色度`);
  for (const e of tl.filter((x) => x.end > from && x.start < to)) {
    // 中段取样：开头的闪、结尾的溶解不算这个镜头的样子
    const len = e.end - e.start, a = e.start + Math.min(0.4, 0.3 * len), b = e.end - Math.min(0.25, 0.2 * len);
    const times = Array.from({ length: n }, (_, i) => a + ((b - a) * (i + 0.5)) / n);
    const t: Tone | null = await page.evaluate((x) => (window as any).__pdoom.tone(x), times);
    const issues = t ? toneIssues(t, lim) : [];
    rows.push({ id: e.id, start: e.start, end: e.end, times, tone: t, issues });
    console.log(`${e.id.padEnd(16)}${`${e.start.toFixed(2)}–${e.end.toFixed(2)}`.padEnd(16)}${t ? [t.p1, t.p5, t.p50, t.p95, t.p99, t.chroma].map(pc).join(' ') : '  全黑，没有可量的'}`);
    for (const m of issues) console.log(`    ! ${m}`);
  }
  const gray = rows.filter((r) => r.issues.length);
  console.log(gray.length ? `${rows.length} 个条目里 ${gray.length} 个发灰：${gray.map((r) => r.id).join('、')}` : `${rows.length} 个条目都没有发灰`);
  mkdirSync(path.dirname(out), { recursive: true });
  await Bun.write(out, JSON.stringify({ limits: lim, entries: rows }, null, 1));
}

async function video(page: Page, from: number, to: number, fps: number, out: string) {
  mkdirSync(path.dirname(out), { recursive: true });
  // the review films (beatcheck, animatic) only have to be watchable: a fast encode
  const quick = mode === 'beatcheck' || mode === 'animatic';
  const crf = opt('crf', quick ? '23' : '16')!;
  const audio = SONG_AUDIO;
  const args = [FFMPEG, '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${OW}x${OH}`, '-r', String(fps), '-i', 'pipe:0'];
  if (!flag('noaudio')) args.push('-ss', String(from), '-t', String(to - from), '-i', audio);
  // Frames are sRGB (toSRGB in the final pass): convert with the BT.709 matrix and tag the stream, otherwise ffmpeg
  // converts with BT.601 while players and platforms decode untagged HD as BT.709 and every colour shifts
  // (upstream pdoom-video 6e7aa9f / bdbad53). setparams: the -color_* output flags don't reach the stream.
  args.push('-vf', 'vflip,scale=out_color_matrix=bt709,setparams=color_primaries=bt709:color_trc=bt709', '-c:v', 'libx264', '-preset', opt('preset', quick ? 'veryfast' : 'slow')!, '-crf', crf, '-pix_fmt', 'yuv420p', ...(quick ? [] : ['-tune', 'grain']), '-x264-params', opt('x264', 'aq-mode=3')!);
  // audio filters: --af, else src/config.ts AUDIO_FILTER, else none (a hot master: see the AUDIO_FILTER example)
  const af = opt('af', config.AUDIO_FILTER ?? '')!;
  if (!flag('noaudio')) args.push(...(af ? ['-af', af] : []), '-c:a', 'aac', '-b:a', '320k', '-shortest');
  args.push('-movflags', '+faststart', out);
  const ff = Bun.spawn(args, { stdin: 'pipe', stdout: 'inherit', stderr: 'inherit' });
  kids.add(ff.pid);
  let frames = 0;
  const total = Math.round(to * fps) - Math.round(from * fps);
  const t0 = performance.now();
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, srv) { return srv.upgrade(req) ? undefined : new Response('ws only', { status: 400 }); },
    websocket: {
      maxPayloadLength: Math.max(64 * 1024 * 1024, OW * OH * 4 + 1024),
      async message(ws, msg) {
        ff.stdin.write(msg as Uint8Array);
        await ff.stdin.flush();
        frames++;
        ws.send(String(frames)); // ack: the page keeps at most a few frames ahead of ffmpeg (bounded memory at 4K)
        if (frames % 60 === 0 || frames === total) {
          const el = (performance.now() - t0) / 1000;
          process.stdout.write(`\r${frames}/${total} frames  ${(frames / el).toFixed(1)} fps  eta ${((total - frames) / (frames / el)).toFixed(0)}s   `);
        }
      },
    },
  });
  const used: Record<string, number> = await page.evaluate((o) => (window as any).__pdoom.stream(o), { from, to, fps, ws: `ws://127.0.0.1:${server.port}`, samples: SAMPLES, shutter: +opt('shutter', '0.5')!, inflight: 4 });
  // wait for all frames to arrive
  while (frames < total) await Bun.sleep(20);
  ff.stdin.end();
  await ff.exited;
  kids.delete(ff.pid);
  server.stop();
  console.log(`\nwrote ${out} (${frames} frames in ${((performance.now() - t0) / 1000).toFixed(1)}s)`);
  console.log(`sub-frames per frame (count:frames): ${hist(used)}`);
}

if (mode === 'serve') {
  const on = await findServe();
  if (on) { console.log(`常驻预览已经开着：${on.preview}（出图用 bun scripts/shot.ts，关掉用 bun scripts/shot.ts --stop）`); process.exit(0); }
}
if (['video', 'beatcheck', 'animatic'].includes(mode) && !flag('no-lock')) unlock = await lockRender(`${path.basename(ROOT)} render.ts ${mode} ${opt('from', '')}–${opt('to', '')}`);
const { url, stop } = await ensureServer(mode === 'serve');
const { browser, page, logs } = await openPage(url);
/** 载不起来的场景（用到才载的那几种方式要跑完才知道）。 */
const sceneErrors = async () => {
  const list: string[] = await page.evaluate(() => (window as any).__pdoom.errors);
  if (list.length) console.error('SCENE ERRORS:\n' + list.join('\n'));
};
if (!LAZY) await sceneErrors();
try {
  if (mode === 'serve') {
    const query = Object.fromEntries(['scale', 'only', 'query', 'song'].flatMap((k) => (opt(k) === undefined ? [] : [[k, opt(k)!]])));
    await serve({ page, preview: `${url}/`, query, idleMin: +opt('idle', '30')! });
    logs.length = 0; // 开着的时候每次出图都报过了
  } else if (mode === 'gpu') {
    console.log(await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2')!;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    }));
  } else if (mode === 'stills') {
    await stills(page, TIMES!, opt('out', path.join(ROOT, 'out/stills'))!);
    for (let i = logs.length - 1; i >= 0; i--) if (/^\[error\] scene \S+ (failed|render error)/.test(logs[i]!)) logs.splice(i, 1); // 上面已经一条一条报过
  } else if (mode === 'sheet') {
    const from = +opt('from', String(VIDEO_START))!, to = +opt('to', String(VIDEO_START + 10))!, n = +opt('n', '12')!;
    let times = Array.from({ length: n }, (_, i) => from + ((to - from) * i) / Math.max(1, n - 1));
    if (TIMES) times = TIMES;
    if (flag('cuts')) {
      // 4 frames around every timeline boundary: 2 frames before, 2 after
      const tl: { id: string; start: number }[] = await page.evaluate(() => (window as any).__pdoom.timeline);
      times = tl.slice(1).flatMap((e) => [e.start - 0.1, e.start - 1 / 60, e.start + 1 / 60, e.start + 0.1]);
    }
    const out = opt('out', path.join(ROOT, `out/sheets/sheet_${from}-${to}.png`))!;
    await sheet(page, times, +opt('cols', '4')!, out);
    console.log(out);
  } else if (mode === 'perf') {
    const from = +opt('from', String(VIDEO_START))!, to = +opt('to', String(VIDEO_START + 5))!;
    const r = await page.evaluate(async ({ from, to, samples, shutter }) => {
      const P = (window as any).__pdoom;
      const ms: number[] = [];
      const buf = new Uint8Array(P.width * P.height * 4);
      await P.still(from);
      const used: Record<number, number> = {};
      // the GPU's texture count every 60 frames: one that keeps climbing is a leak (render targets or canvases kept per size)
      const tex: number[] = [P.engine.renderer.info.memory.textures];
      for (let t = from; t < to; t += 1 / 60) {
        const a = performance.now();
        P.at = t;
        await P.engine.prepare(t, 1 / 60, samples, shutter); // per-frame loads (Scene.prepare) count as frame time
        const k = P.engine.render(t, 1 / 60, false, samples, shutter);
        used[k] = (used[k] ?? 0) + 1;
        await P.engine.readPixelsAsync(buf);
        ms.push(performance.now() - a);
        if (ms.length % 60 === 0) tex.push(P.engine.renderer.info.memory.textures);
      }
      ms.sort((a, b) => a - b);
      return { n: ms.length, avg: ms.reduce((a, b) => a + b, 0) / ms.length, p50: ms[ms.length >> 1], p95: ms[Math.floor(ms.length * 0.95)], max: ms[ms.length - 1], used, tex };
    }, { from, to, samples: SAMPLES, shutter: +opt('shutter', '0.5')! });
    console.log(`frames ${r.n}  avg ${r.avg.toFixed(1)}ms  p50 ${r.p50.toFixed(1)}  p95 ${r.p95.toFixed(1)}  max ${r.max.toFixed(1)}  sub-frames ${hist(r.used)}`);
    console.log(`GPU textures every 60 frames: ${r.tex.join(' ')}`);
  } else if (mode === 'info') {
    const info: { tl: { id: string; start: number; end: number }[]; lines: { i: number; start: number; end: number; n: number; words: number }[] } = await page.evaluate(() => {
      const P = (window as any).__pdoom, E = P.engine;
      // (only the length of each line: lyric text stays out of logs and conversations)
      return { tl: P.timeline, lines: E.lyrics.lines.map((l: any) => ({ i: l.i, start: l.start, end: l.end, n: [...l.text].length, words: l.words.length })) };
    });
    for (const e of info.tl) {
      console.log(`${e.id.padEnd(11)} ${e.start.toFixed(2).padStart(7)} – ${e.end.toFixed(2).padStart(7)}`);
      for (const l of info.lines.filter((l) => l.start >= e.start - 0.05 && l.start < e.end - 0.05))
        console.log(`   line ${String(l.i).padStart(2)}  ${l.start.toFixed(2).padStart(7)} – ${l.end.toFixed(2).padStart(7)}  ${l.n} chars, ${l.words} words`);
    }
  } else if (mode === 'scan') {
    // render every --step s from --from to --to (single sample, nothing saved) for the scenes' own checks: anything a
    // scene reports with console.warn (e.g. a MODESTY camera-vs-skirt check) is printed in full
    const dur: number = await page.evaluate(() => (window as any).__pdoom.duration);
    const from = +opt('from', String(VIDEO_START))!, to = +opt('to', String(Math.min(dur, VIDEO_END)))!, step = +opt('step', '0.1')!;
    for (let t = from; t < to; t += step) await page.evaluate((x) => (window as any).__pdoom.still(x), t);
    const warn = logs.filter((l) => !/404|deprecated/.test(l));
    console.log(`scanned ${from}–${to} every ${step} s: ${warn.length} warnings`);
    for (const l of warn) console.log(l);
    logs.length = 0;
  } else if (mode === 'glyphs') {
    // like scan, with the app counting every character a listed font lacks (src/engine/glyphcheck.ts)
    const dur: number = await page.evaluate(() => (window as any).__pdoom.duration);
    const from = +opt('from', String(VIDEO_START))!, to = +opt('to', String(Math.min(dur, VIDEO_END)))!, step = +opt('step', '0.1')!;
    for (let t = from; t < to; t += step) await page.evaluate((x) => (window as any).__pdoom.still(x), t);
    const miss: { ch: string; code: string; how: string; fonts: string[]; scenes: string[]; first: number; n: number }[] = await page.evaluate(() => (window as any).__pdoom.glyphs());
    console.log(`checked ${from}–${to} every ${step} s (and every scene's init): ${miss.length} missing glyph(s)`);
    for (const m of miss) console.log(`  ${m.ch} ${m.code}  ${m.how}  ×${m.n}  first ${m.first.toFixed(2)}s  scenes: ${m.scenes.join(', ')}  fonts: ${m.fonts.join(' | ')}`);
    if (miss.length) process.exitCode = 1;
  } else if (mode === 'tone') {
    const dur: number = await page.evaluate(() => (window as any).__pdoom.duration);
    await tone(page, +opt('from', String(VIDEO_START))!, +opt('to', String(Math.min(dur, VIDEO_END)))!, path.resolve(opt('out', path.join(ROOT, 'out/qa/tone.json'))!));
  } else if (mode === 'cues') {
    const cues = await page.evaluate(() => (window as any).__pdoom.cues());
    const out = path.resolve(opt('out', path.join(ROOT, 'out/qa/cues.json'))!);
    mkdirSync(path.dirname(out), { recursive: true });
    await Bun.write(out, JSON.stringify({ cues }, null, 1));
    console.log(`${cues.length} cues -> ${out}`);
  } else if (mode === 'curves') {
    // the draggable keyframe tracks (kfe) as graphs with beats and cuts, so motion can be read without watching it
    const dur: number = await page.evaluate(() => (window as any).__pdoom.duration);
    const from = +opt('from', String(VIDEO_START))!, to = +opt('to', String(Math.min(dur, VIDEO_END)))!, step = +opt('step', '0.05')!;
    const sheets: { scene: string; png: string; tracks: any[] }[] = await page.evaluate(([a, b, s]) => (window as any).__pdoom.curves(a, b, s), [from, to, step] as const);
    const dir = path.resolve(opt('out', path.join(ROOT, 'out/qa/curves'))!);
    mkdirSync(dir, { recursive: true });
    for (const s of sheets) {
      const f = path.join(dir, `${s.scene.replace(/[^\w.-]+/g, '_')}.png`);
      await Bun.write(f, Buffer.from(s.png, 'base64'));
      console.log(`${s.scene}: ${s.tracks.length} track(s) -> ${f}`);
      for (const r of s.tracks) {
        const keys = r.keys.map((k: any) => `${k.song}s${k.beatMs === null ? '' : Math.abs(k.beatMs) <= 17 ? '(拍上)' : `(拍${k.beatMs > 0 ? '+' : ''}${k.beatMs}ms)`}`).join(' ');
        console.log(`  ${r.id}${r.overridden ? ' ●' : ''}  ${r.segments.map((x: any) => x.shape).join(' / ')}  峰速 ${r.peakSpeed}/s @${r.peakAt}s  关键帧 ${keys}${r.note ? `\n    ! ${r.note}` : ''}`);
      }
    }
    await Bun.write(path.join(dir, 'curves.json'), JSON.stringify({ from, to, sheets: sheets.map(({ scene, tracks }) => ({ scene, tracks })) }, null, 1));
    if (!sheets.length) console.log(`no draggable tracks in ${from}–${to}: scenes use kfe(t, 'name', keys) from engine/tracks.ts for them`);
  } else if (mode === 'track') {
    const dur: number = await page.evaluate(() => (window as any).__pdoom.duration);
    const from = +opt('from', String(VIDEO_START))!, to = +opt('to', String(Math.min(dur, VIDEO_END)))!, fps = +opt('fps', '30')!;
    const data = await page.evaluate(([a, b, f]) => (window as any).__pdoom.track(a, b, f), [from, to, fps] as const);
    const out = path.resolve(opt('out', path.join(ROOT, 'out/qa/track.json'))!);
    mkdirSync(path.dirname(out), { recursive: true });
    await Bun.write(out, JSON.stringify({ from, to, ...data }));
    const names = new Set<string>();
    for (const fr of data.frames) for (const k of Object.keys(fr.p)) names.add(k);
    console.log(`${data.frames.length} frames, ${names.size} tracked element(s) -> ${out}`);
  } else if (mode === 'video') {
    const dur: number = await page.evaluate(() => (window as any).__pdoom.duration);
    await video(page, +opt('from', String(VIDEO_START))!, +opt('to', String(Math.min(dur, VIDEO_END)))!, +opt('fps', '60')!, path.resolve(opt('out', path.join(ROOT, config.OUT))!));
  } else if (mode === 'beatcheck' || mode === 'animatic') {
    const dur: number = await page.evaluate(() => (window as any).__pdoom.duration);
    const def = mode === 'beatcheck' ? 'out/check/beatcheck.mp4' : 'out/animatic/animatic.mp4';
    await video(page, +opt('from', String(VIDEO_START))!, +opt('to', String(Math.min(dur, VIDEO_END)))!, +opt('fps', '30')!, path.resolve(opt('out', path.join(ROOT, def))!));
  }
  if (mode === 'sheet' || mode === 'tone') await sceneErrors();
  const lost = mode === 'serve' ? null : await contextLost(page);
  if (lost) throw contextLostError(lost.at);
  if (logs.length) console.error('BROWSER LOG:\n' + logs.slice(0, 40).join('\n'));
} catch (e) {
  if (e instanceof ContextLostError) throw e;
  const lost = await contextLost(page);
  throw lost ? contextLostError(lost.at, e) : e;
} finally {
  await browser.close();
  stop();
}
