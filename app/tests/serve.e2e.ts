#!/usr/bin/env bun
// 常驻预览、热更新、看图和检查命令的整套自测，真的开浏览器跑一遍（不在 bun test 里）。动了 scripts/ 里 render-par.ts 以外的、src/hot.ts、
// engine.ts 的载入部分、engine/framewatch.ts、engine/sweep.ts、vite.config.ts 的 hotScenes 就跑：
//   cd app && bun tests/serve.e2e.ts                               用显卡
//   cd app && bun tests/serve.e2e.ts --angle swiftshader --software  不碰显卡，慢一些
// 过程中会临时改 src/ 里的 timeline.ts（换成下面这份，不管项目自己的时间线是什么样）、grade.json、tracks.json，建几个临时场景文件，结束时都还原。
import { chromium } from 'playwright-core';
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import { APP, ROOT, frameNames, killTree, type ServeInfo } from '../scripts/common';

const args = process.argv.slice(2), src = (f: string) => path.join(APP, 'src', f), OUT = path.join(ROOT, 'out/serve-e2e');
const SCENE = src('scenes/_e2e.ts'), PART = src('scenes/_e2e_part.ts'), CHILD = src('scenes/_e2e_child.ts'), FRESH = src('scenes/_e2e_fresh.ts'), WATCH = src('scenes/_e2e_watch.ts'), TL = src('timeline.ts'), GRADE = src('grade.json'), TRACKS = src('tracks.json');
const keep = new Map([TL, GRADE, TRACKS].map((f) => [f, readFileSync(f)]));
/** 场景：整幅一个颜色（红从场景文件来，绿从部件来，蓝从可拖的轨道来）；歌曲第 1 到 2 秒故意报错。 */
const scene = (red: number) => `import { Scene, type Frame } from '../engine/scene';
import { clearRT } from '../engine/gl';
import { kfe } from '../engine/tracks';
import { GREEN } from './_e2e_part';
export default class extends Scene {
  render(f: Frame, out: import('three').WebGLRenderTarget) {
    if (f.t >= 1 && f.t < 2) throw new Error('故意的');
    clearRT(this.ctx.renderer, out, [${red}, GREEN, kfe(f.t, 'blue', [[0, 0]])]);
  }
}
`;
const timeline = `import type { TimelineEntry } from './engine/engine';
import type { SceneClass } from './engine/scene';
import type { Lyrics } from './engine/lyrics';
import type { AudioData } from './engine/audio';
const modules = import.meta.glob<{ default: SceneClass }>('./scenes/*.ts');
const E = (id: string, file: string, start: number, end: number): TimelineEntry => ({ id, load: () => modules['./scenes/' + file + '.ts']!(), start, end });
export function makeTimeline(_ly: Lyrics, au: AudioData): TimelineEntry[] {
  const b3 = au.timeOfBar(3), b5 = au.timeOfBar(5);
  return [E('demo-a', '_e2e', 0, b3), E('demo-b', '_e2e', b3, b5), E('demo-c', '_e2e', b5, au.duration)];
}
`;
/** 每一样毛病都有的场景：左边出去的字（载入时画好的画布）、图层裁掉的字、贴边的、缺的字、右边出去的主体；出血的、飞着的、透明的不该报。 */
const watched = `import * as THREE from 'three';
import { Scene, type Frame } from '../engine/scene';
import { Layer2D, clearRT, W, H } from '../engine/gl';
import { Comp } from '../engine/layers';
import { F, font } from '../engine/type';
import { bleed, watchBox } from '../engine/framewatch';
const text = (c: CanvasRenderingContext2D, s: string, x: number, y: number, px = 80) => { c.font = font(F.sans(700), px); c.fillStyle = '#fff'; c.fillText(s, x, y); };
export default class extends Scene {
  layer = new Layer2D(); pre = new Layer2D(600, 200); comp = new Comp(this.ctx, { bg: '#101018' });
  override init() {
    text(this.pre.ctx, 'outside', 10, 90); text(this.pre.ctx, 'ok', 400, 190); this.pre.upload();
    this.comp.layers = [
      { size: [200, 60], position: [960, 900], draw: (c) => text(c, 'cropped', 10, 70) },
      { size: [500, 120], position: (t) => [2400 - t * 600, 500], draw: (c) => text(c, 'flying', 10, 90) },
      { size: [500, 120], position: [960, 300], rotation: 20, effects: [{ type: 'blur', radius: 2 }], draw: (c) => text(c, 'inside', 10, 90) },
    ];
  }
  render(f: Frame, out: THREE.WebGLRenderTarget) {
    this.comp.render(f.t, out);
    this.layer.clear();
    const c = this.layer.ctx;
    text(c, 'near', 8, 600); text(c, '\u{2A6A5}', 300, 200);
    bleed(() => text(c, 'BLEED', 700, 1200, 300));
    c.save(); c.globalAlpha = 0; text(c, 'hidden', -50, 400); c.restore();
    watchBox('logo', [W - 60, H - 200, 120, 120]);
    this.ctx.comp.draw(this.ctx.renderer, this.layer.upload(), out);
    this.ctx.comp.draw(this.ctx.renderer, this.pre.texture, out, { transform: { position: [160, 800], size: [600, 200] } });
    if (f.t >= 2 && f.t < 2.2) throw new Error('故意的');
    if (f.t > 0.5 && f.t < 0.54) clearRT(this.ctx.renderer, out, [1, 0, 0]);
    if (f.t > 0.6 && f.t < 1.9 && Math.floor(f.t * 10) % 2) clearRT(this.ctx.renderer, out, [1, 1, 1]);
  }
}
`;
const write = (f: string, text: string) => writeFileSync(f, text, 'utf8');
write(PART, 'export const GREEN = 0;\n'); write(SCENE, scene(0.2)); write(TL, timeline);
write(CHILD, "import Base from './_e2e';\nexport default class extends Base {}\n");

const SWAP = 'swap=demo-a:_e2e,demo-b:_e2e_child';
const srv = Bun.spawn([process.execPath, 'scripts/render.ts', 'serve', '--query', SWAP, '--idle', '10', ...args], { cwd: APP, stdout: 'inherit', stderr: 'inherit', env: { ...process.env, RENDER_HANG_SECONDS: '8' } });
const tidy = () => { killTree(srv.pid); for (const [f, b] of keep) if (!readFileSync(f).equals(b)) writeFileSync(f, b); for (const f of [SCENE, PART, CHILD, FRESH, WATCH]) rmSync(f, { force: true }); };
process.on('exit', tidy);
process.on('SIGINT', () => process.exit(130));

let bad = 0;
const check = (what: string, ok: boolean, got?: unknown) => { console.log(`${ok ? '  对' : '✗ 错'}  ${what}${ok || got === undefined ? '' : `：得到 ${JSON.stringify(got)}`}`); if (!ok) bad++; };
const SERVE = path.join(ROOT, 'out/.serve.json');
for (let i = 0; i < 1200 && !existsSync(SERVE); i++) { if (srv.exitCode !== null) throw new Error('常驻预览没开起来'); await Bun.sleep(100); }
const info = JSON.parse(readFileSync(SERVE, 'utf8')) as ServeInfo;
const status = async () => await (await fetch(`http://127.0.0.1:${info.port}/status`, { headers: { 'x-token': info.token } })).json() as { loads: number; timeline: { id: string; end: number }[] };

/** 跑一条命令：退出码、说了什么、耗时。 */
async function cli(...cmd: string[]) {
  const t0 = performance.now(), p = Bun.spawn([process.execPath, ...cmd], { cwd: APP, stdout: 'pipe', stderr: 'pipe' });
  const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code: p.exitCode, text: o + e, ms: Math.round(performance.now() - t0) };
}
/** 用 shot.ts 拍这几个时刻。 */
const shot = (times: string, query = SWAP, ...more: string[]) => cli('scripts/shot.ts', times, '--query', query, '--out', OUT, ...more);
/** 图左上角的颜色（第一个像素不受 PNG 行滤波影响，解开压缩就是原值），显示值 0–255。 */
function corner(t: number): [number, number, number] {
  const b = readFileSync(path.join(OUT, frameNames([t])[0]!)), idat: Buffer[] = [];
  for (let i = 8; i < b.length;) { const n = b.readUInt32BE(i); if (b.toString('latin1', i + 4, i + 8) === 'IDAT') idat.push(b.subarray(i + 8, i + 8 + n)); i += 12 + n; }
  const px = inflateSync(Buffer.concat(idat)); return [px[1]!, px[2]!, px[3]!];
}
const srgb = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const isColor = (got: number[], linear: number[]) => got.every((v, i) => Math.abs(v - srgb(linear[i]!)) <= 2);

try {
  let r = await shot('0.5');
  check('出第一张图', r.code === 0 && isColor(corner(0.5), [0.2, 0, 0]), r.text);
  const again = await shot('0.5'), took = /1 张，([\d.]+) 秒/.exec(again.text)?.[1];
  check(`再拍一张：${took} 秒（连同启动 shot.ts 共 ${(again.ms / 1000).toFixed(1)} 秒）`, again.code === 0 && took !== undefined, again.text);

  const B = 6.5; // demo-b：建在同一个场景上的另一个场景
  write(SCENE, scene(0.6)); r = await shot(`0.5,${B}`);
  check('改场景：下一张就是新画面', isColor(corner(0.5), [0.6, 0, 0]), corner(0.5));
  check('建在它上面的场景也换了', isColor(corner(B), [0.6, 0, 0]), corner(B));
  write(PART, 'export const GREEN = 0.3;\n'); r = await shot('0.5');
  check('改场景用到的部件：下一张就是新画面', isColor(corner(0.5), [0.6, 0.3, 0]), corner(0.5));
  write(GRADE, JSON.stringify({ 'demo-a': { curve: [[0, 0.5], [0, 1], [0, 1]] } })); r = await shot('0.5');
  check('改 grade.json：下一张就调过色', Math.abs(corner(0.5)[0] - srgb(0.6) / 2) <= 2, corner(0.5));
  writeFileSync(GRADE, keep.get(GRADE)!);
  write(TRACKS, JSON.stringify({ version: 1, tracks: { 'demo-a/blue': [[0, 0.5]] } })); r = await shot('0.5');
  check('改 tracks.json：下一张就用新的关键帧', isColor(corner(0.5), [0.6, 0.3, 0.5]), corner(0.5));
  writeFileSync(TRACKS, keep.get(TRACKS)!);
  const end = (await status()).timeline[0]!.end;
  write(TL, timeline.replace('0, b3)', '0, b3 - 1)').replace("'_e2e', b3, b5", "'_e2e', b3 - 1, b5")); r = await shot('0.5');
  check('改 timeline.ts：换上新的时间线', Math.abs((await status()).timeline[0]!.end - (end - 1)) < 1e-6 && isColor(corner(0.5), [0.6, 0.3, 0]), await status());
  write(FRESH, scene(0.7)); write(TL, readFileSync(TL, 'utf8').replace("E('demo-c', '_e2e',", "E('demo-c', '_e2e_fresh',")); r = await shot('12');
  check('新建场景文件、写进时间线：直接能用', isColor(corner(12), [0.7, 0.3, 0]), corner(12));
  write(FRESH, scene(0.3)); r = await shot('12');
  check('再改这个新场景：也换上了', isColor(corner(12), [0.3, 0.3, 0]), corner(12));
  // 漏光强度写 0，画面应当原样；它要看底下的透明度，子帧平均以后透明度丢了就会一片黑
  write(TL, readFileSync(TL, 'utf8').replace('au.duration)]', "au.duration)].map((e) => (e.id === 'demo-c' ? { ...e, post: { picture: [{ type: 'lightLeak' as const, amount: 0 }] } } : e))"));
  for (const n of ['1', '4']) { r = await shot('12', SWAP, '--samples', n); check(`画面效果过一遍，${n} 个子帧：颜色不变`, isColor(corner(12), [0.3, 0.3, 0]), corner(12)); }
  check('以上都没有刷整页', (await status()).loads === 1, await status());

  r = await shot('0.5,1.5,0.8');
  check('一张出错，其余照出，说清是哪一刻哪个条目', r.code === 1 && existsSync(path.join(OUT, 'f_0000.80.png')) && /1\.5 s \[demo-a\].*故意的/.test(r.text), r.text);
  write(SCENE, `${scene(0.1)}\nconst x = ;\n`); r = await shot('0.5');
  check('写出语法错误：把原文报出来，图还是改之前的', r.code === 1 && /src\/scenes\/_e2e\.ts 没换上去/.test(r.text) && /const x = ;/.test(r.text) && isColor(corner(0.5), [0.6, 0.3, 0]), r.text);
  write(SCENE, `${scene(0.1)}\nthrow new Error('一载入就错');\n`); r = await shot('0.5');
  check('一载入就报错：同样报出来，图还是改之前的', r.code === 1 && /_e2e\.ts 没换上去/.test(r.text) && isColor(corner(0.5), [0.6, 0.3, 0]), r.text);
  write(SCENE, scene(0.1)); r = await shot('0.5');
  check('改好以后接着用，没有刷整页', r.code === 0 && isColor(corner(0.5), [0.1, 0.3, 0]) && (await status()).loads === 1, r.text);
  utimesSync(src('engine/hud.ts'), new Date(), new Date()); r = await shot('0.5');
  // 电脑忙时文件监听会把一次改动报两遍，多刷一次不影响出图
  check('改引擎文件：整页重来一次，照样出图', r.code === 0 && [2, 3].includes((await status()).loads) && isColor(corner(0.5), [0.1, 0.3, 0]), [r.text, await status()]);

  // ---- 人看的预览页：播放位置
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: args.includes('swiftshader') ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [] });
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  await page.goto(`${info.preview}?${SWAP}&t=0.25`);
  const at = async () => +(/song ([\d.]+)s/.exec(await page.locator('#info').textContent() ?? '')?.[1] ?? NaN);
  await page.waitForFunction(() => /song/.test(document.getElementById('info')?.textContent ?? ''), null, { timeout: 120000 });
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => /song 3\.25/.test(document.getElementById('info')!.textContent!), null, { timeout: 30000 });
  await page.evaluate(() => { (window as unknown as { mark: number }).mark = 1; });
  const marked = () => page.evaluate(() => (window as unknown as { mark?: number }).mark === 1);
  write(SCENE, scene(0.4)); await shot('0.5');
  await Bun.sleep(500); // 没有信号可等：要看的正是「什么都没发生」
  check('预览里改场景：不刷页面，播放位置不动', await marked() && await at() === 3.25, await at());
  utimesSync(src('engine/hud.ts'), new Date(), new Date());
  await page.waitForFunction(() => (window as unknown as { mark?: number }).mark !== 1 && /song/.test(document.getElementById('info')?.textContent ?? ''), null, { timeout: 120000 });
  check('预览里改引擎文件：刷新以后回到原来的位置', await at() === 3.25, await at());
  await browser.close();

  // ---- 看图和检查的命令：都在开着的页面里跑
  write(WATCH, watched);
  const W2 = 'swap=demo-a:_e2e_watch', look = await cli('scripts/look.ts', '1.5', '--query', W2, '--out', path.join(OUT, 'look.png'));
  check('look：另开一页，说得出报错、出框、被裁、贴边、缺字、纯色、闪光', look.code === 1 && ['另开一页', '出错  2.0', '第 1–7 个字（这张图层共 9 个）从左边出去', '主体「logo」从右边出去 60 像素', '超出自己的图层', '离左边只有', 'U+2A6A5', '整屏只有 #ff0000', '最多闪'].every((s) => look.text.includes(s)), look.text);
  check('look：出血的、正在飞的、看不见的字不报，也不打印画面里的字', !/BLEED|hidden|cropped|flying/.test(look.text) && !look.text.includes('从下边'), look.text);
  check('look：拼图和原尺寸都存下来了', existsSync(path.join(OUT, 'look.png')) && existsSync(path.join(OUT, 'f_1.50.png')));
  const [a, b] = await Promise.all([shot('0.5'), cli('scripts/render.ts', 'framing', '--to', '2', '--query', W2, '--out', path.join(OUT, 'framing.json'))]);
  check('两条命令一起来：排队，各拿各的页', a.code === 0 && isColor(corner(0.5), [0.4, 0.3, 0]) && b.code === 1 && /[1-9]\d* 处出框或被裁/.test(b.text), [a.text, b.text]);
  for (const [cmd, want, code] of [[['info'], 'demo-a', 0], [['cues'], '个卡点', 0], [['tone', '--n', '2'], '条目', 0], [['curves', '--to', '2'], 'demo-a：1 条轨道', 0], [['track', '--to', '1'], '30 帧', 0], [['sheet', '--from', '0', '--to', '4', '--n', '4'], '格里的场景出错了', 0], [['scan', '--to', '1'], '条警告', 0], [['glyphs', '--to', '1'], '0 个缺字', 0], [['perf', '--from', '0', '--to', '0.5'], '帧  平均', 0]] as [string[], string, number][]) {
    const x = await cli('scripts/render.ts', ...cmd, '--query', SWAP, ...(cmd[0] === 'info' || cmd[0] === 'perf' || cmd[0] === 'scan' || cmd[0] === 'glyphs' ? [] : ['--out', path.join(OUT, cmd[0] === 'curves' ? 'curves' : `${cmd[0]}.${cmd[0] === 'sheet' ? 'png' : 'json'}`)]));
    check(`render.ts ${cmd[0]}：${(x.ms / 1000).toFixed(1)} 秒`, x.code === code && new RegExp(want).test(x.text) && !/后台开一个|另开一页/.test(x.text), x.text);
  }
  write(WATCH, watched.replace("throw new Error('故意的');", 'for (;;) { /* 卡死 */ }'));
  const hung = await shot('2.1', W2), after = await shot('0.5');
  check('场景卡死：到时间说清楚是哪一刻，扔掉那一页，别的命令照常', hung.code === 1 && /渲 2\.1 秒：24 秒还没好/.test(hung.text) && after.code === 0, [hung.text, after.text]);
  write(WATCH, watched);
  check('卡死的场景改好以后，再跑会重新开一页', (await shot('1.5', W2)).code === 0);

  await cli('scripts/shot.ts', '--stop');
  const gone = await Promise.race([srv.exited, Bun.sleep(20000).then(() => null)]);
  check('--stop 关掉服务，状态文件也收走', gone === 0 && !existsSync(SERVE), gone);

  // ---- 没开着的时候
  if (!args.length) { // （自动开的只用显卡）
    const off = await cli('scripts/shot.ts', '0.5', '--query', SWAP, '--out', OUT, '--no-serve');
    check(`--no-serve：从零启动，${(off.ms / 1000).toFixed(1)} 秒，不留服务`, off.code === 0 && !existsSync(SERVE) && isColor(corner(0.5), [0.4, 0.3, 0]), off.text);
    const [x, y] = await Promise.all([shot('0.5'), cli('scripts/render.ts', 'info', '--query', SWAP)]);
    check(`没开着：两条命令一起来只开一个，${(x.ms / 1000).toFixed(1)} 秒`, x.code === 0 && y.code === 0 && [x, y].filter((r) => /在后台开一个/.test(r.text)).length === 1 && existsSync(SERVE), [x.text, y.text]);
    const z = await shot('0.5');
    check(`后面就快了：${(z.ms / 1000).toFixed(1)} 秒`, z.code === 0 && z.ms < x.ms && !/后台/.test(z.text), z.text);
    await cli('scripts/shot.ts', '--stop');
  }
} finally { console.log(bad ? `${bad} 处不对` : '都对'); }
process.exit(bad ? 1 : 0);
