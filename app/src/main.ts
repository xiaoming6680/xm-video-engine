// Entry: preview player (default) or export mode (?export=1, driven by scripts/render.ts; with &lazy=1 a scene loads when
// a frame first needs it: everything but the films; with &watch=1 what gets drawn is noted for the checks, see
// engine/framewatch.ts). Edits reach a running page (the preview, render.ts serve) through src/hot.ts.
import { Engine, SONG_DIR, type AdaptiveSampling } from './engine/engine';
import { FrameStream } from './engine/framestream';
import { frameFormat, frameQueue, type PixelQueue } from './engine/readback';
import type { Sweep, SweepOptions } from './engine/sweep';
import type { ToneLimits } from './engine/tone';
import { PW, PH, SCALE } from './engine/gl';
import { swapped } from './candidates';
import { HotReload, keepPosition, takePosition } from './hot';
import { makeTimeline } from './timeline';
import { VIDEO_START, AUDIO, W, H } from './config';
import { allTracks, loadTracks } from './engine/tracks';
import { loadGrade, strayGrades } from './engine/grade';

const params = new URLSearchParams(location.search);
const EXPORT = params.has('export');
const ONLY = params.get('only'); // comma-separated scene ids to load (faster stills)
// ?span=a,b (render.ts video --from a --to b): load only the scenes that overlap song seconds a..b. Every scene's
// canvases and render targets are made in its init, so a chunk of a parallel export would otherwise hold the whole
// film's (at 4K ~1 GB of VRAM per browser, and the VRAM caps how many browsers run at once)
const SPAN = params.get('span')?.split(',').map(Number);
const resume = EXPORT ? null : takePosition(); // 改了引擎文件整页刷新的，回到刷新前的位置
const FROM = resume?.t ?? (params.get('t') ? parseFloat(params.get('t')!) : VIDEO_START);

const canvas = document.getElementById('c') as HTMLCanvasElement;
// physical size: W x H (src/config.ts) times ?scale= (the page CSS keeps showing it at W x H)
canvas.width = PW;
canvas.height = PH;
canvas.style.aspectRatio = `${W} / ${H}`;

const engine = new Engine(canvas, swapped(makeTimeline));

// 热更新：导出（render.ts 自己起的服务器）时关着，预览和 render.ts serve 开着
let player: { refresh(): void; position(): [t: number, playing: boolean] } | null = null;
const hot = import.meta.hot
  ? new HotReload(import.meta.hot, engine, () => player?.refresh(), () => {
    if (player) keepPosition(...player.position());
    else if (resume) keepPosition(resume.t, resume.playing); // 上次刷新以后还没起来就又要刷新
    else if (window.__pdoom) window.__pdoom.ready = false;
  })
  : null;
if (import.meta.hot) import.meta.hot.accept('./timeline', (m) => hot?.timeline(m && swapped(m.makeTimeline)));

declare global {
  interface Window { __pdoom: any }
}

let TIMELINE: typeof engine.timeline = [];
let watch: typeof import('./engine/framewatch') | null = null;

async function boot() {
  // 检查用的页面：从场景载入开始，画了什么字、缺哪个字、报了什么警告都记下来
  if (params.has('watch')) { watch = await import('./engine/framewatch'); watch.installWatch(engine.renderer); }
  const onlySet = ONLY ? new Set(ONLY.split(',')) : null;
  // (a 0.5 s margin: a frame's sub-frames reach half a shutter around it)
  const inSpan = SPAN?.length === 2 ? (e: { start: number; end: number }) => e.end > SPAN[0]! - 0.5 && e.start < SPAN[1]! + 0.5 : null;
  // dragged keyframes (src/tracks.json, engine/tracks.ts) and per-entry grades (src/grade.json, engine/grade.ts): the
  // preview and every export read the same files
  await Promise.all([loadTracks(), loadGrade()]);
  // the export modes that visit every scene load them all; stills and the preview load the ones they show
  await engine.init(onlySet || inSpan ? (e) => (!onlySet || onlySet.has(e.id)) && (!inSpan || inSpan(e)) : undefined, !EXPORT || params.has('lazy'));
  TIMELINE = engine.timeline;
  // （只载入一部分条目时，没载入的那些对不上是正常的）
  if (!onlySet && !inSpan) for (const k of strayGrades(TIMELINE.filter((e) => e.load))) console.warn(`src/grade.json 里的「${k}」对不上任何条目：切点挪过、改了名，或者写错了，这条调色没有用上`);
  if (EXPORT) setupExport();
  else setupPlayer();
}

// ------------------------------------------------------------------ export API
function setupExport() {
  document.body.classList.add('export');
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  // (three.js lets the browser restore a lost context, so by the time render.ts asks it may be back: remember the loss)
  let lostAt: number | null = null;
  const pipes: Record<string, Promise<FrameStream>> = {};
  let queue: PixelQueue | null = null, sweep: Sweep | null = null, seen: { r: ReturnType<typeof allTracks>[number]; songT: number; scene: string }[] = [];
  const NOT_SEEN = '\0';
  /** 最后渲的那一帧，排队读回来。 */
  const read = () => { queue ??= frameQueue(engine.renderer, PW, PH); queue.start(engine['finalRT'].texture); return queue; };
  canvas.addEventListener('webglcontextlost', () => { lostAt ??= Number(window.__pdoom?.at); });
  window.__pdoom = {
    engine,
    get duration() { return engine.duration; },
    /** Scenes that failed to load, so far. */
    get errors() { return engine.errors; },
    /** What went wrong while the last frame was drawn (a scene that failed to load or to render): [{ id, message }]. */
    get failures() { return engine.failures; },
    /** 热更新处理到第几号、没换上去的改动（render.ts serve 出图前等它）。 */
    get synced() { return hot?.synced ?? -1; },
    get problems() { return Object.fromEntries(hot?.problems ?? []); },
    /** Output size in px (W x H times scale), and how stream() and send() lay a frame out (engine/readback.ts). */
    scale: SCALE,
    width: PW,
    height: PH,
    format: frameFormat(PW),
    // 只算有画面的条目：效果条（effects）和只画字的字层（words）的起点都不是切点，也不单独量明暗
    get timeline() { return TIMELINE.filter((e) => e.load && !(e as { words?: boolean }).words).map(({ id, start, end }) => ({ id, start, end })); },
    /**
     * null while the WebGL context is fine; once the browser took it away (VRAM ran out, a driver reset), the song time
     * being rendered then (NaN if unknown), also when it has come back since. GPU calls on a lost context do nothing
     * and a pixel read rejects with nothing, so render.ts asks this after every run. `at`: the song time being rendered.
     */
    contextLost() { return lostAt ?? (engine.renderer.getContext().isContextLost() ? window.__pdoom.at : null); },
    at: NaN,
    /** Every scene's registered cues plus the timeline cuts (render.ts cues → tools/qa/cuecheck.py). Loads every scene first. */
    async cues() { while (await engine.loadNext(0)) { /* 一个一个载，载完为止 */ } return engine.cues(); },
    /** 从 from 到 to 每隔 step 秒渲一帧，到 `budget` 毫秒先回来，返回下一次从哪接着：长的一遍分几次，外面看得出还在跑。 */
    async pass(from: number, to: number, step: number, budget = 1000) {
      const t0 = performance.now();
      let i = 0;
      for (let t = from; t < to; t = from + ++i * step) {
        if (performance.now() - t0 > budget) return t;
        await this.still(t);
      }
      return to;
    },
    /**
     * The scenes' draggable keyframe tracks (kfe) as graph images with beats and cuts, plus a report per track
     * (render.ts curves): curvesStart(), render the range (pass()), then curves() draws the tracks used in it.
     * （页面一直开着：以前看过的别的时间段、改了名的旧轨道也还登记着，所以先清掉它们的时刻，画完还没有时刻的就不是这一段的）
     */
    curvesStart() { seen = allTracks().map((r) => ({ r, songT: r.songT, scene: r.scene })); for (const { r } of seen) r.songT = NaN; },
    async curves() {
      const old = seen.filter(({ r }) => Number.isNaN(r.songT));
      for (const o of old) { o.r.songT = o.songT; o.r.scene = NOT_SEEN; }
      try {
        const { curveSheets } = await import('./editor/curvesheet');
        return (await curveSheets({ timeline: TIMELINE, beats: engine.audio.beats, downbeats: engine.audio.downbeats })).filter((s) => s.scene !== NOT_SEEN);
      } finally { for (const o of old) o.r.scene = o.scene; }
    },
    /** Tracked elements' screen positions for a run of frames (render.ts track → tools/qa/trackcheck.py). */
    async track(from: number, to: number, fps: number) {
      const frames: { t: number; p: Record<string, unknown> }[] = [];
      for (let i = 0; ; i++) { const t = from + i / fps; if (t >= to - 1e-9) break; await engine.ensure(t); frames.push({ t, p: engine.track(t) }); }
      return { fps, frames, beats: engine.audio.beats, downbeats: engine.audio.downbeats };
    },
    /**
     * Render a single frame at t (seeks as needed). Returns the sub-frame count, or a promise of it when a scene had
     * to be loaded (lazy) or had to load something first (Scene.prepare): await it; page.evaluate does.
     */
    still(t: number, samples: number | AdaptiveSampling = 1, shutter = 0.5): number | Promise<number> {
      window.__pdoom.at = t;
      const load = engine.ensure(t);
      if (load) return load.then(() => this.still(t, samples, shutter));
      const go = () => engine.render(t, 1 / 60, true, samples, shutter);
      const ready = engine.prepare(t, 1 / 60, samples, shutter);
      return ready ? ready.then(go) : go();
    },
    /** 这几个时刻各渲一帧，合在一起量明暗（engine/tone.ts；render.ts tone）。 */
    async tone(times: number[]) {
      const { toneOf } = await import('./engine/tone'), frames: Uint8Array[] = [];
      for (const t of times) { await this.still(t); frames.push(await engine.readPixelsAsync()); }
      return toneOf(frames, PW, PH);
    },
    /** 快扫一段（engine/sweep.ts）：开始、扫几个时刻、说出哪里有问题。要带 ?watch。 */
    async sweepStart(o: SweepOptions) {
      const { Sweep: S } = await import('./engine/sweep');
      sweep?.dispose();
      sweep = new S(engine, (t) => this.still(t), o);
    },
    /** 量速度的时候别记检查信息，免得算进去。 */
    pauseWatch(p: boolean) { watch?.pauseWatch(p); },
    sweepRun(times: number[], budget?: number) { return sweep!.run(times, budget); },
    sweepReport(lim?: ToneLimits) { const r = sweep!.report(lim); sweep!.dispose(); sweep = null; return r; },
    /**
     * Render [from, to) at fps and stream the raw frames (`format`) over a WebSocket (engine/framestream.ts, `lanes`
     * connections: frame n is on n % lanes). Returns when all frames were handed on, with a histogram of sub-frames per
     * frame. Reading back overlaps with rendering the next frames (engine/readback.ts). The receiver answers each frame
     * it has handed on with a message and at most `inflight` frames are unanswered: backpressure from the encoder, so a
     * slow encode (4K) cannot pile frames up in the receiver's memory.
     */
    async stream(opts: { from: number; to: number; fps: number; ws: string; lanes?: number; samples?: number | AdaptiveSampling; shutter?: number; inflight?: number }) {
      const pipe = await FrameStream.open(opts.ws, opts.lanes);
      const dt = 1 / opts.fps;
      const n0 = Math.round(opts.from * opts.fps), n1 = Math.round(opts.to * opts.fps);
      const ship = async (q: PixelQueue) => { const buf = pipe.buffer(q.bytes); await q.take(buf); await pipe.send(buf, opts.inflight ?? 4); };
      // warm-up: render one frame before the range so the first frame is sequential for stateful scenes
      const S = opts.samples ?? 1, SH = opts.shutter ?? 0.5;
      // (adaptive sampling only runs stateless scenes: one sample is enough for the warm-up)
      if (n0 > 0) {
        const S0 = typeof S === 'number' ? S : 1;
        await engine.prepare((n0 - 1) * dt, dt, S0, SH);
        engine.render((n0 - 1) * dt, dt, false, S0, SH);
      }
      const used: Record<number, number> = {}; // sub-frames per frame -> frames
      let last = performance.now();
      for (let n = n0; n < n1; n++) {
        window.__pdoom.at = n * dt;
        // what this frame needs (Scene.prepare: plates are loaded frame by frame), then start on the next frame's
        // while this one renders and reads back
        await engine.prepare(n * dt, dt, S, SH);
        if (n + 1 < n1) void engine.prepare((n + 1) * dt, dt, S, SH);
        const k = engine.render(n * dt, dt, false, S, SH);
        used[k] = (used[k] ?? 0) + 1;
        const q = read(), now = performance.now();
        // 一帧要画很久的，少排一帧：排多了不会更快，桌面反而会卡
        const ahead = now - last > 60 ? 1 : 2;
        last = now;
        while (q.pending > ahead) await ship(q);
      }
      while (queue?.pending) await ship(queue);
      await pipe.close();
      return used;
    },
    /** Send the last rendered frame's pixels to a WebSocket; resolves once they have arrived (scripts/frames.ts). */
    async send(url: string) {
      const pipe = await (pipes[url] ??= FrameStream.open(url)), q = read(), buf = pipe.buffer(q.bytes);
      await q.take(buf);
      await pipe.send(buf);
      await pipe.flush();
    },
  };
  window.__pdoom.ready = true;
}

// ------------------------------------------------------------------ preview player
function setupPlayer() {
  const audio = new Audio(SONG_DIR ? `${SONG_DIR.replace(/\/$/, '')}/song.wav` : AUDIO);
  audio.preload = 'auto';
  const ui = document.getElementById('ui')!;
  const scrub = document.getElementById('scrub') as HTMLInputElement;
  const info = document.getElementById('info')!;
  const marks = document.getElementById('marks')!;
  const errs = document.getElementById('errs')!;
  scrub.step = '0.001';
  /** 时间轴上的条目和错误面板：开始时、热更新换掉东西以后重画。 */
  const refresh = () => {
    scrub.max = String(engine.duration);
    marks.replaceChildren(...TIMELINE.map((e) => {
      const m = document.createElement('div');
      m.className = 'mark';
      m.style.left = `${(e.start / engine.duration) * 100}%`;
      m.style.width = `${((e.end - e.start) / engine.duration) * 100}%`;
      m.title = `${e.id} ${e.start.toFixed(2)}–${e.end.toFixed(2)}`;
      m.textContent = e.id;
      m.onclick = () => seek(e.start);
      return m;
    }));
    void fill();
  };
  /** 先载眼前的场景，其余的在后面一个一个补上，从接下来要放到的开始。 */
  const fill = async () => {
    showErrors();
    if (filling) return;
    filling = true;
    await engine.ensure(t);
    while (await engine.loadNext(t)) showErrors();
    filling = false;
    showErrors();
  };
  const showErrors = () => {
    const list = [...engine.errors, ...[...(hot?.problems ?? [])].map(([f, m]) => `${f}：${m}`)];
    errs.textContent = list.join('\n\n');
    errs.style.display = list.length ? 'block' : 'none';
  };

  let t = FROM, filling = false;
  let curves: { toggle(): void; frame(): void } | null = null;
  let playing = false;
  let loop: [number, number] | null = null;
  let lastAudioT = 0, lastPerf = 0;
  const seek = (x: number) => { t = Math.max(0, Math.min(engine.duration - 0.001, x)); audio.currentTime = t; };
  player = { refresh, position: () => [t, playing] };

  const toggle = () => {
    playing = !playing;
    // （刷新以后浏览器可能不许自动出声：那就停在原来的位置，等人按空格）
    if (playing) { audio.currentTime = t; audio.play().catch(() => { playing = false; }); } else audio.pause();
  };
  seek(t);
  refresh();
  if (resume?.playing) toggle();
  canvas.onclick = toggle;
  scrub.oninput = () => seek(parseFloat(scrub.value));
  window.addEventListener('keydown', (ev) => {
    if (ev.key === ' ') { ev.preventDefault(); toggle(); }
    if (ev.key === 'ArrowRight') seek(t + (ev.shiftKey ? 5 : 1));
    if (ev.key === 'ArrowLeft') seek(t - (ev.shiftKey ? 5 : 1));
    if (ev.key === '.') seek(t + 1 / 60);
    if (ev.key === ',') seek(t - 1 / 60);
    if (ev.key === 'l') {
      const e = TIMELINE.find((x) => t >= x.start && t < x.end);
      loop = loop ? null : e ? [e.start, e.end] : null;
    }
    if (ev.key === 'h') ui.classList.toggle('hidden');
    // G: the curve editor (src/editor/curves.ts), loaded on first use
    if (ev.key === 'g' || ev.key === 'G') {
      if (!curves) void import('./editor/curves').then(({ createCurveEditor }) => {
        curves ??= createCurveEditor({ time: () => t, seek, timeline: TIMELINE, beats: engine.audio.beats, downbeats: engine.audio.downbeats });
        curves.toggle();
      });
      else curves.toggle();
    }
    if (ev.key === ']') { const e = TIMELINE.find((x) => x.start > t + 0.01); if (e) seek(e.start); }
    if (ev.key === '[') { const es = TIMELINE.filter((x) => x.start < t - 0.3); const e = es[es.length - 1]; if (e) seek(e.start); }
  });

  let frames = 0, fpsT = performance.now(), fps = 0;
  let lastError = '';
  const tick = () => {
    if (playing) {
      // smooth the coarse audio clock with performance.now()
      const now = performance.now();
      if (audio.currentTime !== lastAudioT) { lastAudioT = audio.currentTime; lastPerf = now; }
      t = lastAudioT + (audio.paused ? 0 : (now - lastPerf) / 1000);
      if (loop && t >= loop[1]) seek(loop[0]);
      if (audio.ended) playing = false;
    }
    // scenes that load per frame (Scene.prepare) start loading now and show what they have until it arrives
    let failed = '';
    try {
      void engine.ensure(t);
      void engine.prepare(t, 1 / 60);
      engine.render(t, 1 / 60);
      curves?.frame();
    } catch (err) {
      // a typo in a scene must not freeze the preview: report it once, keep the clock running so a fix (HMR) shows up
      failed = String((err as Error)?.message ?? err);
      if (failed !== lastError) console.error(err);
    }
    lastError = failed;
    scrub.value = String(t);
    frames++;
    const now = performance.now();
    if (now - fpsT > 500) { fps = (frames * 1000) / (now - fpsT); frames = 0; fpsT = now; }
    const e = TIMELINE.find((x) => t >= x.start && t < x.end);
    const l = engine.lyrics.lineAt(t);
    info.textContent = `song ${t.toFixed(2)}s  video ${(t - VIDEO_START).toFixed(2)}s  bar ${engine.audio.barAt(t).toFixed(2)}  ${engine.audio.bpmAt(t).toFixed(1)} BPM  [${e?.id ?? '—'}]  ${fps.toFixed(0)}fps   ${l ? `line ${l.i} (${[...l.text].length} chars)` : ''}${loop ? '  LOOP' : ''}${engine.waiting ? `  还有 ${engine.waiting} 个场景在载入` : ''}${failed ? `   ERROR: ${failed}` : ''}`;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

boot().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('beforeend', `<pre style="color:#f55;position:fixed;top:0;left:0">${String(e?.stack ?? e)}</pre>`);
  window.__pdoom = { error: String(e?.stack ?? e) };
});
