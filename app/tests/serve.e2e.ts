#!/usr/bin/env bun
// 常驻预览和热更新的整套自测，真的开浏览器跑一遍（不在 bun test 里）。动了 scripts/serve.ts、shot.ts、src/hot.ts、engine.ts 的载入部分、
// vite.config.ts 的 hotScenes 就跑：
//   cd app && bun tests/serve.e2e.ts                               用显卡
//   cd app && bun tests/serve.e2e.ts --angle swiftshader --software  不碰显卡，慢一些
// 要用引擎自带的时间线（条目 demo-a、demo-b）。过程中会临时改 src/ 里的 timeline.ts、grade.json、tracks.json，建几个临时场景文件，结束时都还原。
import { chromium } from 'playwright-core';
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import { APP, ROOT, frameNames, killTree, type ServeInfo } from '../scripts/common';

const args = process.argv.slice(2), src = (f: string) => path.join(APP, 'src', f), OUT = path.join(ROOT, 'out/serve-e2e');
const SCENE = src('scenes/_e2e.ts'), PART = src('scenes/_e2e_part.ts'), CHILD = src('scenes/_e2e_child.ts'), FRESH = src('scenes/_e2e_fresh.ts'), TL = src('timeline.ts'), GRADE = src('grade.json'), TRACKS = src('tracks.json');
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
const write = (f: string, text: string) => writeFileSync(f, text, 'utf8');
write(PART, 'export const GREEN = 0;\n'); write(SCENE, scene(0.2));
write(CHILD, "import Base from './_e2e';\nexport default class extends Base {}\n");

const SWAP = 'swap=demo-a:_e2e,demo-b:_e2e_child';
const srv = Bun.spawn([process.execPath, 'scripts/render.ts', 'serve', '--query', SWAP, '--idle', '10', ...args], { cwd: APP, stdout: 'inherit', stderr: 'inherit' });
const tidy = () => { killTree(srv.pid); for (const [f, b] of keep) if (!readFileSync(f).equals(b)) writeFileSync(f, b); for (const f of [SCENE, PART, CHILD, FRESH]) rmSync(f, { force: true }); };
process.on('exit', tidy);
process.on('SIGINT', () => process.exit(130));

let bad = 0;
const check = (what: string, ok: boolean, got?: unknown) => { console.log(`${ok ? '  对' : '✗ 错'}  ${what}${ok || got === undefined ? '' : `：得到 ${JSON.stringify(got)}`}`); if (!ok) bad++; };
const SERVE = path.join(ROOT, 'out/.serve.json');
for (let i = 0; i < 1200 && !existsSync(SERVE); i++) { if (srv.exitCode !== null) throw new Error('常驻预览没开起来'); await Bun.sleep(100); }
const info = JSON.parse(readFileSync(SERVE, 'utf8')) as ServeInfo;
const status = async () => await (await fetch(`http://127.0.0.1:${info.port}/status`, { headers: { 'x-token': info.token } })).json() as { loads: number; timeline: { id: string; end: number }[] };

/** 用 shot.ts 拍这几个时刻：退出码、说了什么、耗时。 */
async function shot(times: string) {
  const t0 = performance.now(), p = Bun.spawn([process.execPath, 'scripts/shot.ts', times, '--query', SWAP, '--out', OUT], { cwd: APP, stdout: 'pipe', stderr: 'pipe' });
  const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code: p.exitCode, text: o + e, ms: Math.round(performance.now() - t0) };
}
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
  write(TL, keep.get(TL)!.toString('utf8').replace("E('demo-a', 'demo', 0, b3)", "E('demo-a', 'demo', 0, b3 - 1)").replace("E('demo-b', 'demo', b3,", "E('demo-b', 'demo', b3 - 1,")); r = await shot('0.5');
  check('改 timeline.ts：换上新的时间线', Math.abs((await status()).timeline[0]!.end - (end - 1)) < 1e-6 && isColor(corner(0.5), [0.6, 0.3, 0]), await status());
  write(FRESH, scene(0.7)); write(TL, readFileSync(TL, 'utf8').replace("E('demo-3d', 'demo3d',", "E('demo-3d', '_e2e_fresh',")); r = await shot('12');
  check('新建场景文件、写进时间线：直接能用', isColor(corner(12), [0.7, 0.3, 0]), corner(12));
  write(FRESH, scene(0.3)); r = await shot('12');
  check('再改这个新场景：也换上了', isColor(corner(12), [0.3, 0.3, 0]), corner(12));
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
  check('改引擎文件：整页重来一次，照样出图', r.code === 0 && (await status()).loads === 2 && isColor(corner(0.5), [0.1, 0.3, 0]), [r.text, await status()]);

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

  const stop = Bun.spawn([process.execPath, 'scripts/shot.ts', '--stop'], { cwd: APP, stdout: 'ignore' }); await stop.exited;
  const gone = await Promise.race([srv.exited, Bun.sleep(20000).then(() => null)]);
  check('--stop 关掉服务，状态文件也收走', gone === 0 && !existsSync(SERVE), gone);
} finally { console.log(bad ? `${bad} 处不对` : '都对'); }
process.exit(bad ? 1 : 0);
