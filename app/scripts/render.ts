#!/usr/bin/env bun
// 出图、检查、导出都从这里走：在无头 Edge 里开这个项目的页面（?export=1），一帧帧渲。时间都是「歌曲秒」；视频是歌的 VIDEO_START–VIDEO_END
// （src/config.ts）。看图和检查的命令交给常驻预览跑（没开就自动在后台开一个，client.ts），导出自己开一次性的页面。
//
// 看图
//   look:     bun scripts/look.ts 12.5     或 --from 10 --to 15     改完一处看一轮：切点逐帧、段内均匀几张拼成一张图，加上报错、出框、缺字、
//             发灰、整屏纯色、超限闪光的文字结论（= render.ts look --t 12.5）。[--around 2] 时刻前后看几秒，[--safe 22] 离边几像素算贴边，
//             [--max 240] 最多扫几帧，[--out 图.png]
//   shot:     bun scripts/shot.ts 12.5,13,14:15:0.1 [--out 目录]     几个时刻的原尺寸静帧（文件名 f_0012.50.png）
//   stills:   同 shot，但每次从零启动，不碰开着的常驻预览：render.ts stills --t 12.5,13
//   sheet:    render.ts sheet --from 105 --to 120 [--n 12] [--cols 4] [--out file.png]，或 --times a,b,c，或 --cuts（每个切点前后四格）
//   serve:    render.ts serve [--idle 30] [--port N]     自己开常驻预览：打印的地址在浏览器里打开就是带播放的预览。--idle 分钟没人用自己关
//             （0 = 不关），占着显存，不用了就关（shot.ts --stop）
// 检查（都可以加 --from、--to 只查一段）
//   framing:  [--step 0.25] [--safe 22] [--out ../out/qa/framing.json]     字和登记过的主体有没有出画面、被图层边裁掉、贴着边；有就退出码 1
//   glyphs:   [--step 0.1]     用的字体里没有的字（Canvas2D 会悄悄换成系统字体，轮廓字空白）；有就退出码 1
//   tone:     [--n 5] [--black 0.06] [--white 0.8] [--out ../out/qa/tone.json]     每个条目的明暗，标出发灰的：暗部浮起来、明暗挤在一起，颜色又淡。
//             夜景、剪影、过曝、浅色底不算；写了 --black / --white 就只照这两条线卡（最暗的 1%、最亮的 1%）。--query grade=off 看没调过的
//   curves:   [--step 0.05] [--out ../out/qa/curves]     可拖的关键帧轨道（kfe）画成图：值、速度、拍点、切点，每段是快出慢停还是对称缓动
//   cues:     [--out ../out/qa/cues.json]     场景登记的卡点和切点，给 tools/qa/cuecheck.py
//   track:    [--fps 30] [--out ../out/qa/track.json]     主要元素每帧在哪（Scene.track），给 tools/qa/trackcheck.py
//   scan:     [--step 0.1]     渲一遍不存图，打出场景用 console.warn 报的问题
//   info:     时间线和每行歌词的序号、时间、字数（不打歌词原文）
//   perf:     [--samples 1] [--shutter 0.5]     每帧耗时；每 60 帧的纹理数，一直涨就是显存泄漏
//   gpu:      用的是哪块显卡
// 导出（占渲染锁排队，--no-lock 不排）
//   video:    [--fps 60] [--crf 16] [--samples 1] [--shutter 0.5] [--preset slow] [--out ../out/film.mp4] [--noaudio] [--af 音频滤镜]
//             给人看的都用 60 帧。--samples N：每帧平均快门里的 N 个子帧（运动模糊、抗锯齿）；auto 逐帧自己定 4–324 个
//             （--min-samples、--max-samples、--tol，见 Engine.render）。整片用 render-par.ts，几段一起渲
//             --enc x264|nvenc|amf|qsv|auto     编码器，默认 x264；显卡的先试编一小段，用不了自动退回 x264（encoder.ts）
//             --manifest file.json     把这一段用到的源码、素材和它们的指纹写下来（render-par.ts 续渲时靠它认旧段）
//   beatcheck: [--out ../out/check/beatcheck.mp4]     分析确认片：小节、拍、段落、声音事件、歌词行号（docs/音乐分析.md）。30 帧，快编码
//   animatic:  [--out ../out/animatic/animatic.mp4]     整条时间线，角标带小节、条目、段落，看结构用。30 帧，快编码
// 都能加的
//   --scale 2       按 src/config.ts 的 W × H 的几倍渲（2 = 4K）        --query k=v     页面的网址参数（candidates.ts 的 swap=…、post=…）
//   --only a,b      只留这几个条目                                      --song 目录     换一首歌（<目录>/song.wav、audio.json……）
//   --no-serve      不用常驻预览，从零启动一次                          --fresh         换了素材、歌的数据、字体以后用：页面先整页重新载入
//   --channel、--angle、--headed、--software、--url     浏览器、图形后端、显示窗口、允许软件渲染、用已经开着的服务器：写了就从零启动
// 停掉它（Ctrl+C、结束进程，或只停掉启动它的那层终端）会把自己起的 Vite、ffmpeg、浏览器一起收走；--parent <pid> 改成盯着那个进程，
// --no-watch 不盯。以前残留的：bun scripts/kill-render.ts。ffmpeg 找法见 common.ts，成片是 BT.709 并打了标签。
import { existsSync } from 'node:fs';
import path from 'node:path';
import { INSPECT, runOnServe } from './client';
import { checkArgs, config, orExit, parseSamples, parseTimes, ROOT } from './common';
import { parseEnc } from './encoder';
import type { Job } from './job';
import { pageQuery, songDir } from './pagequery';

const FILMS = ['video', 'beatcheck', 'animatic'], MODES = [...INSPECT, 'serve', ...FILMS];
const argv = process.argv.slice(2), mode = argv[0] ?? '';
if (!MODES.includes(mode)) { console.error(`第一个参数写要做什么：${MODES.join('、')}（用法见文件开头）`); process.exit(2); }
const [, extra] = orExit(() => checkArgs(argv, ['from', 'to', 'n', 'cols', 'step', 'fps', 'scale', 'min-samples', 'max-samples', 'tol', 'shutter', 'crf', 'black', 'white', 'around', 'safe', 'max', 'parent', 'idle', 'port'],
  ['t', 'times', 'out', 'only', 'query', 'song', 'samples', 'preset', 'x264', 'enc', 'af', 'manifest', 'channel', 'angle', 'url'], ['cuts', 'noaudio', 'headed', 'software', 'no-watch', 'no-lock', 'no-serve', 'fresh']));
if (extra !== undefined) { console.error(`多出来一个「${extra}」：时刻写在 --t 后面，时间段写 --from、--to`); process.exit(2); }
const opt = ((k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; }) as Job['opt'];
const flag = (k: string) => argv.includes(`--${k}`);
// 写错的先报，别等浏览器开起来
const SAMPLES = orExit(() => parseSamples(opt('samples', '1'), { min: +opt('min-samples', '4'), max: +opt('max-samples', '324'), tol: +opt('tol', '3') }));
const ENC = orExit(() => parseEnc(opt('enc', 'x264')));
orExit(() => { for (const k of ['t', 'times']) if (opt(k)) parseTimes(opt(k, '')); });
const query = pageQuery(opt), SONG = songDir(query);
const songFile = SONG ? path.join(ROOT, SONG, 'song.wav') : path.join(ROOT, config.AUDIO);
if (SONG && !existsSync(songFile)) { console.error(`--song ${SONG}：找不到 ${songFile}。写的是项目根目录下的文件夹，里面要有 song.wav 和 audio.json`); process.exit(2); }

// 看图、检查：交给常驻预览（stills 说好了从零启动；这几个参数定的是浏览器本身，开着的那个改不了）
if ((INSPECT as readonly string[]).includes(mode) && mode !== 'stills' && !flag('no-serve') && !['url', 'channel', 'angle', 'headed', 'software', 'port'].some(flag)) {
  const code = await runOnServe(mode, argv.slice(1), query, flag('fresh'));
  if (code !== null) process.exit(code);
}

const { runOnce } = await import('./once');
await runOnce({ mode, films: FILMS.includes(mode), opt, flag, query, samples: SAMPLES, enc: ENC, songFile });
