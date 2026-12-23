#!/usr/bin/env bun
// 听歌确认页的自测：真的开浏览器，照人的办法放歌、改节拍、拖段落、挪歌词，再确认（不在 bun test 里）。动了 tools/filmkit/ 就跑：
//   cd app && bun tests/listen.e2e.ts
// 在系统的临时文件夹里现做一首 24 秒、120 拍的歌和它的分析结果，跑完删掉。改了速度或强拍要重跑分析的那条路要装齐分析用的库，这里不测。
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { APP, killTree } from '../scripts/common';

const DIR = mkdtempSync(path.join(tmpdir(), '听歌!')), FILM = path.resolve(APP, '../tools/film.py'), PORT = 5380 + Math.floor(Math.random() * 40), PY = process.platform === 'win32' ? ['py', '-3'] : ['python3'];
const start = (...a: string[]) => Bun.spawn([...PY, FILM, ...a, '--port', String(PORT)], { cwd: DIR, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PYTHONUTF8: '1' } });
const read = (f: string) => JSON.parse(readFileSync(path.join(DIR, 'data', f), 'utf8'));
let bad = 0, server: Bun.Subprocess | null = null;
const check = (what: string, ok: boolean, got?: unknown) => { console.log(`${ok ? '  对' : '✗ 错'}  ${what}${ok || got === undefined ? '' : `：得到 ${JSON.stringify(got)}`}`); if (!ok) bad++; };
process.on('exit', () => { if (server) killTree(server.pid); });

/** 每拍一下底鼓的歌。第一个强拍在 0.75 秒，前面有一拍弱起。 */
const SEC = 24, RATE = 22050, beats = Array.from({ length: 47 }, (_, i) => 0.25 + i * 0.5), downbeats = beats.filter((_, i) => i % 4 === 1);
function song(file: string) {
  const n = SEC * RATE, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (const t of beats) for (let i = 0; i < 2600; i++) b.writeInt16LE(Math.round(20000 * Math.exp(-i / 500) * Math.sin((i / RATE) * 2 * Math.PI * 70)), 44 + (Math.round(t * RATE) + i) * 2);
  mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, b);
}
const flat = (v: number) => Array(SEC * 100).fill(v), hit = (type: string, ts: number[]) => ts.map((t) => ({ t, type, s: 0.8 }));

try {
  song(path.join(DIR, 'audio/song.wav')); song(path.join(DIR, 'audio/stems4/drums.wav')); mkdirSync(path.join(DIR, 'data'));
  const put = (f: string, x: unknown) => writeFileSync(path.join(DIR, 'data', f), JSON.stringify(x));
  put('audio.json', { duration: SEC, bpm: 120, beat_period: 0.5, time_signature: 4, beats, tempo: beats.map(() => 120), downbeats, fps: 100, rms: flat(0.6), low: flat(0.5), drums: flat(0.7), bass: flat(0.3), vocal: flat(0.4), other: flat(0.2), onsets: { kick: beats.map((t) => [t, 1]), snare: [], hat: [], vocal: [[5, 1]] }, sections: [{ name: '前奏', start: 0, end: 8.75 }, { name: '高潮', start: 8.75, end: SEC }], sections_auto: true });
  put('events.json', { events: [...hit('kick', beats), ...hit('hat', beats.map((t) => t + 0.25)), ...hit('crash', [8.75]), { t: 6.75, type: 'riser', s: 1, end: 8.75 }].sort((a, b) => a.t - b.t) });
  put('lyrics.json', { lines: [4.75, 8.75, 12.75].map((t) => ({ start: t, end: t + 3, words: [0, 1, 2].map((k) => ({ w: '词', start: t + k, end: t + k + 0.8 })) })) });
  server = start('page');
  const up = async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/api/who`)).ok; } catch { return false; } };
  for (let i = 0; i < 100 && !(await up()); i++) await Bun.sleep(100);                     // 等服务起来：隔一会儿问一次
  const agent = start('listen');                                                           // Agent 那头：等人确认才结束
  const browser = await chromium.launch({ channel: 'msedge', args: ['--autoplay-policy=no-user-gesture-required'] }), errors: string[] = [], p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.on('pageerror', (e) => errors.push(String(e.stack))); await p.goto(`http://127.0.0.1:${PORT}/listen.html?mute&test`);
  await p.waitForFunction('window.L && !document.querySelector("#ok").disabled', null, { timeout: 15000 });
  const key = (k: string) => p.keyboard.press(k), wait = (ms: number) => p.waitForTimeout(ms), see = <T>(f: string): Promise<T> => p.evaluate(f) as Promise<T>, until = (f: string, ms = 5000) => p.waitForFunction(f, null, { timeout: ms }).then(() => true, () => false);
  const near = (a: number, b: number, d: number) => Math.abs(a - b) < d, ok = () => see<string>('document.querySelector("#ok").textContent');
  const drag = async (x: number, y: number, dx: number) => { await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx / 2, y, { steps: 4 }); await p.mouse.move(x + dx, y, { steps: 4 }); await p.mouse.up(); await wait(60); };

  check('识别到的每一类声音各占一行，没有的不占', (await see<string[]>('L.roll.lanes.map((l) => l.key)')).join() === 'wave,kick,hat,crash,riser,bass,vocal,other,words', await see('L.roll.lanes.map((l) => l.key)'));
  check('核对用的数字：偏差、强拍上的底鼓', /偏差\s*0 毫秒.*12 \/ 12/s.test(await p.locator('#facts').innerText()), await p.locator('#facts').innerText());
  check('没有改动：按钮是“确认无误”', (await ok()) === '确认无误', await ok());
  await key('Space'); await until('L.now() > 0.5');
  check('空格：播放，节拍声排上了', (await see<number>('L.now()')) > 0.4 && (await see<number>('L.ticks()')) >= 1, await see('[L.now(), L.ticks()]'));
  const t0 = await see<number>('L.now()'); await key('2'); await until('L.src === "drums" && L.playing');
  check('单独听鼓：从同一刻接着放', near(await see('L.now()'), t0, 1.2) && (await see<boolean>('L.playing')), await see('[L.src, L.now()]'));
  await key('1'); await key('Space');
  await p.click('#half'); check('减半', near(await see('L.bpm()'), 60, 0.01) && near(await see('L.first()'), 0.75, 0.01), await see('[L.bpm(), L.first()]'));
  await p.click('#twice'); check('加倍', near(await see('L.bpm()'), 120, 0.01) && near(await see('L.first()'), 0.75, 0.01), await see('[L.bpm(), L.first()]'));
  await p.click('#late'); check('强拍推后一拍', near(await see('L.first()'), 1.25, 0.01), await see('L.first()'));
  check('改过：按钮变成“应用更正并确认”', (await ok()) === '应用更正并确认', await ok());
  await see('(() => { for (let i = 0; i < 10; i++) L.tap(2.75 + i * 0.5 + 0.05 + (i % 3 - 1) * 0.02); L.done(); })()');
  check('敲十下校准：手慢 50 毫秒也能找回强拍', near(await see('L.bpm()'), 120, 0.1) && near(await see('L.first()'), 0.75, 0.02), await see('[L.bpm(), L.first()]'));
  for (let i = 0; i < 4; i++) await key('Control+z');
  check('Ctrl + Z：逐步撤回原样', (await ok()) === '确认无误' && near(await see('L.first()'), 0.75, 0.001), await ok());
  const grip = (await p.locator('.grip').boundingBox())!, track = (await p.locator('#track').boundingBox())!;
  await drag(grip.x + 8, grip.y + 10, (4 / SEC) * track.width);
  check('拖动段落边界：落在小节线上', (await see<number>('L.parts[1].bar')) === 6, await see('L.parts'));
  await p.locator('#rows input').nth(1).fill('副歌'); await key('Enter'); check('改段落名称', (await see<string>('L.parts[1].name')) === '副歌');
  await see('L.seek(4.8)'); await key('s'); await p.keyboard.type('主歌'); await key('Enter');
  check('S：在播放位置分段，直接输入名称', (await see<string>('L.parts.map((x) => x.bar + x.name).join()')) === '0前奏,2主歌,6副歌', await see('L.parts'));
  await see('L.seek(5)'); await wait(120);
  const at = await see<{ x: number; y: number; s: number }>('(() => { const r = document.querySelector("#roll").getBoundingClientRect(), l = L.roll.lanes.at(-1), v = L.roll.view; return { x: r.x + v.x0 + 0.5 * v.pps, y: r.y + l.y + l.h / 2, s: v.pps }; })()');
  await drag(at.x, at.y, at.s * 0.2);
  check('按住一行歌词拖动：推后 0.2 秒', near(await see('L.moves.get(0)'), 0.2, 0.02), await see('[...L.moves]'));
  await drag(at.x, at.y - 200, -at.s); check('拖动别处：画面跟着走一秒', near(await see('L.now()'), 6, 0.06), await see('L.now()'));
  await key('Enter');
  check('回车：确认', await until('document.querySelector("#ok").textContent === "已确认"', 8000), await ok());
  const a = read('audio.json'), c = read('song_config.json'), l = read('lyrics.json');
  check('段落写进分析结果和 song_config.json', a.sections.map((s: { name: string; start: number }) => s.name + s.start).join() === '前奏0,主歌4.75,副歌12.75' && !a.sections_auto && JSON.stringify(c.section_bars) === '[["前奏",null,2],["主歌",2,6],["副歌",6,null]]' && !c.bpm_hint, [a.sections, c]);
  check('歌词挪了时间，原来的留着', near(l.lines[0].words[1].start, 5.95, 0.03) && l.lines[1].start === 8.75 && read('lyrics.before.json').lines[0].start === 4.75, l.lines[0]);
  const code = await Promise.race([agent.exited, Bun.sleep(8000).then(() => 'timeout')]), said = await new Response(agent.stdout).text();
  check('Agent 那头自己接着走，并知道改了什么', code === 0 && /对方改了段落、1 行歌词的时间/.test(said) && /主歌 0:04/.test(said), [code, said.slice(-260)]);
  check('再开一次 listen：说明已确认过', /已经确认过/.test(await new Response(start('listen').stdout).text()));
  check('页面没有报错', !errors.length, errors);
  await browser.close();
  if (existsSync(path.join(DIR, 'film/film.json'))) check('只听歌不会建 film.json', false);
} finally { if (server) killTree(server.pid); server = null; await Bun.sleep(300); rmSync(DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }   // 等 Windows 放开文件
console.log(bad ? `${bad} 处不对` : '都对'); process.exit(bad ? 1 : 0);
