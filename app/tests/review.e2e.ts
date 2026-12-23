#!/usr/bin/env bun
// 审片页的整套自测：真的开浏览器，照人的办法用键盘和鼠标操作一遍（不在 bun test 里）。动了 tools/filmkit/、tools/film.py 就跑：
//   cd app && bun tests/review.e2e.ts
// 在系统的临时文件夹里建一个项目，片子用 ffmpeg 现做，不碰引擎和别的项目，跑完删掉。
import { chromium } from 'playwright-core';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { APP, findFfmpeg, killTree } from '../scripts/common';

const DIR = mkdtempSync(path.join(tmpdir(), '审片!')), FILM = path.resolve(APP, '../tools/film.py'), PORT = 5330 + Math.floor(Math.random() * 40), ff = findFfmpeg();
const PY = process.platform === 'win32' ? ['py', '-3'] : ['python3'];
const run = (cmd: string[]) => { const r = Bun.spawnSync(cmd, { cwd: DIR, env: { ...process.env, PYTHONUTF8: '1' } }); if (r.exitCode) throw new Error(`${cmd.join(' ')}\n${r.stdout}${r.stderr}`); return r.stdout.toString(); };
const film = (...a: string[]) => run([...PY, FILM, ...a]);
/** 12 秒的片子，每秒背景换个亮度；moved 那几段里方块挪了地方。 */
const clip = (name: string, moved: [number, number][] = []) => {
  const on = moved.map(([a, b]) => `between(t,${a},${b})`).join('+') || '0', box = (x: number, when: string) => `drawbox=x=${x}:y=120:w=70:h=70:color=white:t=fill:enable='${when}'`;
  run([ff, '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x203040:s=640x360:r=30:d=12,${box(120, `not(${on})`)},${box(460, on)}`, '-c:v', 'libx264', '-crf', '20', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', name]);
};
const state = () => JSON.parse(readFileSync(path.join(DIR, 'film/film.json'), 'utf8'));
let bad = 0, server: Bun.Subprocess | null = null;
const check = (what: string, ok: boolean, got?: unknown) => { console.log(`${ok ? '  对' : '✗ 错'}  ${what}${ok || got === undefined ? '' : `：得到 ${JSON.stringify(got)}`}`); if (!ok) bad++; };
const serve = async () => { server = Bun.spawn([...PY, FILM, 'page', '--port', String(PORT)], { cwd: DIR, stdout: 'ignore', stderr: 'ignore', env: { ...process.env, PYTHONUTF8: '1' } }); for (let i = 0; i < 400; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/api/rev`)).ok) return; } catch { /* 还没起来 */ } await Bun.sleep(100); } throw new Error('审片页没开起来'); };
const tidy = () => { if (server) killTree(server.pid); server = null; };
process.on('exit', tidy);

try {
  clip('a.mp4'); clip('b.mp4', [[1, 2], [7, 8]]);
  film('init', '--range', '0,12', '--every', '3'); film('add', 'a.mp4', '--note', '第一版');
  await serve();
  const browser = await chromium.launch({ channel: 'msedge', args: ['--autoplay-policy=no-user-gesture-required'] }), errors: string[] = [];
  const open = async (o: object = {}) => { const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, ...o }); p.on('pageerror', (e) => errors.push(String(e.stack))); await p.goto(`http://127.0.0.1:${PORT}/?mute&test`); await p.waitForFunction(() => (window as any).player?.main?.readyState >= 2); return p; };
  const p = await open(), key = (k: string) => p.keyboard.press(k), wait = (ms: number) => p.waitForTimeout(ms);
  const see = <T>(f: string): Promise<T> => p.evaluate(f) as Promise<T>;
  const until = (f: string, ms = 5000) => p.waitForFunction(f, null, { timeout: ms }).then(() => true, () => false);

  await key('Space'); await wait(500);
  check('空格：播放', await see('player.playing'));
  await key('Enter');
  check('回车：画面停住，光标在文字框里', await see('!player.playing && document.activeElement.id === "text"'));
  await p.keyboard.type('字太小');
  await see(`document.querySelector('#text').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))`);
  check('输入法选字的回车不当成保存', await see('data.S.comments.length === 0 && !!ui.form'));
  await key('Enter');
  check('再按回车：存下，接着播放', await see('data.S.comments[0]?.text === "字太小" && player.playing && document.activeElement === document.body'));
  await p.click('#tags button:nth-child(3)');
  check('播放中点标签：记一条，画面不停', await see('data.S.comments.length === 2 && data.S.comments[1].tags[0] === "过慢" && player.playing'));
  await key('Space'); await see('player.seek(4)'); await wait(250);
  const f = (await p.locator('#marks').boundingBox())!;
  await p.mouse.move(f.x + f.width * 0.2, f.y + f.height * 0.3); await p.mouse.down(); await p.mouse.move(f.x + f.width * 0.5, f.y + f.height * 0.6, { steps: 5 }); await p.mouse.up();
  await p.keyboard.type('这里'); await key('Enter'); await wait(500);
  const boxed = state().comments[2];
  check('在画面上拖动：框选的位置写进意见', boxed?.box.every((x: number, i: number) => Math.abs(x - [0.2, 0.3, 0.3, 0.3][i]!) < 0.02) && Math.abs(boxed.t - 4) < 0.1, boxed);
  await see('player.seek(4.5)'); await wait(200); await key('a');
  check('有意见未了结的段落不能认可，并说明原因', await see('!data.S.picks.s02?.locked && /未了结/.test(document.querySelector("#toast").textContent)'));
  await see('(player.pause(), player.seek(7))'); await wait(250); await key('a'); await wait(400);
  check('A：认可本段，前往下一处', await see('data.S.picks.s03?.locked === true && Math.abs(player.now() - 9) < 1'), await see('[data.S.picks, player.now()]'));
  await key('Control+z');
  check('Ctrl + Z：撤销认可', await see('!data.S.picks.s03.locked'));
  await key('Control+Shift+z'); await key('Control+z'); await key('Control+z');
  check('连着撤销：框选的那条也撤掉', await see('data.S.comments.length === 2'));
  await key('Control+y'); await key('Control+y');
  check('重做两步', await see('data.S.comments.length === 3 && data.S.picks.s03.locked'));

  // ---- 水滴：展开要快，收回不留东西
  await see('player.pause()');
  const time = (): Promise<number[]> => p.evaluate(async () => {
    document.querySelector<HTMLElement>('#rate')!.click();
    const t0 = performance.now(), at: [number, number][] = [], el = document.querySelector<HTMLElement>('.liquid .drop')!;
    while (performance.now() - t0 < 700) { await new Promise(requestAnimationFrame); at.push([performance.now() - t0, new DOMMatrix(getComputedStyle(el).transform).f]); }
    const end = at.at(-1)![1], late = (px: number) => at.findLast(([, y]) => Math.abs(y - end) > px)?.[0] ?? 0;
    return [at.find(([, y]) => Math.abs(y - end) < 4)![0], late(0.6)];
  });
  // 量三次取最快的：电脑正忙时会掉帧，那不是动画本身慢
  const runs = [await time()];
  for (let i = 0; i < 2; i++) { await key('Escape'); await wait(320); runs.push(await time()); }
  const took = [Math.min(...runs.map((x) => x[0]!)), Math.min(...runs.map((x) => x[1]!))];
  check(`水滴 ${took[0]!.toFixed(0)} 毫秒到位、${took[1]!.toFixed(0)} 毫秒停稳（要求 200、400 以内）`, took[0]! < 200 && took[1]! < 400, took);
  await key('Escape'); await wait(320);
  check('Esc 收回：不留东西，按钮还在', await see('!document.querySelector(".liquid") && getComputedStyle(document.querySelector("#rate")).visibility === "visible"'));
  await see('document.querySelector("#rate").click()'); await see('document.querySelector("#vol").click()'); await wait(60);
  check('没展开完就点别的：上一组让开，新的照常出来', await see('document.querySelectorAll(".liquid:not(.leaving)").length === 1 && !!document.querySelector(".liquid .slide")'));
  await key('Escape'); await wait(320);
  const quiet = await open({ reducedMotion: 'reduce' });
  check('系统开了“减弱动态效果”：直接出现，不做变形', await quiet.evaluate(() => { document.querySelector<HTMLElement>('#rate')!.click(); const y = () => document.querySelector('.liquid .drop')!.getBoundingClientRect().y, a = y(); return new Promise<boolean>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(Math.abs(y() - a) < 1 && a < innerHeight - 150)))); }));
  await quiet.close();

  // ---- 服务断了
  tidy(); await wait(300); await see('player.seek(1)'); await wait(200);
  await key('Enter'); await p.keyboard.type('断线时写的'); await key('Enter');
  check('服务断了：说出来', await until('/中断/.test(document.querySelector("#link").textContent)'));
  await serve();
  check('恢复以后自动补存', await until('!data.offline', 8000) && await (async () => { for (let i = 0; i < 40; i++) { if (state().comments.some((c: { text: string }) => c.text === '断线时写的')) return true; await wait(100); } return false; })());

  // ---- 提交、新版、验收
  await key('Control+Enter'); await wait(350);
  check('Ctrl + 回车：从按钮里分出整片意见和两个选择', await see('document.querySelectorAll(".liquid .big:not(.base)").length === 2 && !!document.querySelector(".liquid .field")'));
  await key('Enter'); await until('ui.submitted');
  let s = state();
  check('回车提交：意见送出，没说话的段落一并认可', s.rounds.length === 1 && s.comments.every((c: { state: string }) => c.state === 'open') && s.picks.s04.locked, [s.rounds, s.picks]);
  film('add', 'b.mp4', '--note', '第二版'); film('fix', 'v2', 'c1=字号加大一倍');
  check('新版来了：页面自己更新', await until('data.S.versions.length === 2 && /已收到 v2/.test(document.querySelector("#toast").textContent)', 8000));
  await key('n'); await until('ui.focus?.kind === "check" && player.main.v.id === "v2" && player.playing');
  const first: string = await see('data.S.comments.filter((c) => c.state === "done").sort((a, b) => a.t - b.t)[0].id');
  check('N：换成新版，从最早的一条意见开始，在那里循环播放', await see('ui.focus.id') === first && await see('!!player.loop'), await see('[ui.focus, player.main?.v.id]'));
  for (let i = 0; i < 4 && await see('ui.focus?.id !== "c1"'); i++) { await key('n'); await wait(500); }
  check('验收时看得到处理说明', await until('/字号加大一倍/.test(document.querySelector("#check").textContent)', 3000));
  await until('player.other?.v.id === "v1"', 3000); await p.keyboard.down('b'); await wait(80);
  check('按住 B：看到提意见时的那一版', await see('document.querySelector("#frame").classList.contains("peek") && getComputedStyle(document.querySelector("video.other")).opacity === "1"'));
  await p.keyboard.up('b'); await key('a'); await wait(300);
  check('A：通过，前往下一处', await see('data.S.comments.find((c) => c.id === "c1").state === "ok" && ui.focus?.id !== "c1"'));
  await see('(ui.focus = null, player.loop = null, player.seek(1))'); await key('n'); await until('ui.focus?.kind === "check"');
  const id: string = await see('ui.focus.id'); await key('Enter'); await p.keyboard.type('还是不对'); await key('Enter'); await wait(500);
  s = state();
  const back = s.comments.find((c: { id: string }) => c.id === id);
  check('验收不通过：同一条意见接着提，带着上次的说明', back.state === 'draft' && back.again?.[0].text === '还是不对' && back.v === 'v2', back);
  check('页面全程没有报错', !errors.length, errors);
  await browser.close();
} finally { tidy(); await Bun.sleep(400); rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
console.log(bad ? `${bad} 处不对` : '都对');
process.exit(bad ? 1 : 0);
