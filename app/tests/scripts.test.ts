// 渲染脚本共用的部分：时刻列表、文件名、命令行检查、收帧编 PNG。
import { expect, test } from 'bun:test';
import { inflateSync } from 'node:zlib';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { APP, checkArgs, frameNames, parseSamples, parseTimes, ROOT } from '../scripts/common';
import { encodeArgs, parseEnc, pickEncoder } from '../scripts/encoder';
import { changedSince, fileOf, gradeOf, stampOf, tracksOf } from '../scripts/fingerprint';
import { brief, encodePng } from '../scripts/frames';
import { describePage, pageQuery, samePage } from '../scripts/pagequery';
import { frameAt, outText, sweepFrames } from '../scripts/review';

test('parseTimes：时刻和 起:止:步长 混着写，两头都算', () => {
  expect(parseTimes('12.5,13')).toEqual([12.5, 13]);
  expect(parseTimes('14:14.3:0.1, 20')).toEqual([14, 14.1, 14.2, 14.3, 20]);
  expect(parseTimes('3:5')).toEqual([3, 4, 5]);
  expect(parseTimes('2:2')).toEqual([2]);
  for (const bad of ['', 'a', '5:3', '1:2:0', '1:2:3:4', '-1', '1:2:-1']) expect(() => parseTimes(bad)).toThrow();
});

test('frameNames：两位小数，和 Python 的 f"{t:07.2f}" 一样；取样太密才写到三位，不会撞名', () => {
  const py: [number, string][] = [[12.5, '0012.50'], [0, '0000.00'], [0.333, '0000.33'], [0.125, '0000.12'], [0.375, '0000.38'], [2.625, '0002.62'], [1.145, '0001.15'], [1.005, '0001.00'], [123.4567, '0123.46']];
  for (const [t, s] of py) expect(frameNames([t])).toEqual([`f_${s}.png`]);
  expect(frameNames([1, 1.004, 2, 2])).toEqual(['f_0001.000.png', 'f_0001.004.png', 'f_0002.00.png', 'f_0002.00.png']);
  const times = parseTimes('1:2:0.005');
  expect(new Set(frameNames(times)).size).toBe(times.length);
});

test('checkArgs：写错的参数报错，不悄悄忽略', () => {
  const run = (...a: string[]) => checkArgs(a, ['from'], ['out'], ['fresh']);
  expect(run('12.5', '--out', 'x', '--fresh')).toEqual(['12.5']);
  expect(() => run('--time', '12')).toThrow('--time');
  expect(() => run('--out')).toThrow('--out');
  expect(() => run('--out', '--fresh')).toThrow('--out');
  expect(run('--from', '-1')).toEqual([]); // 负数是值，不是参数
  expect(() => run('--from', 'abc')).toThrow('abc');
  expect(parseSamples('12')).toBe(12);
  expect(parseSamples('auto')).toEqual({ min: 4, max: 324, tol: 3 });
  for (const bad of ['0', '-4', '1.5', 'x']) expect(() => parseSamples(bad)).toThrow();
});

test('encodePng：行序翻过来，去掉透明度，每个数都不变', () => {
  const w = 7, h = 5, px = new Uint8Array(w * h * 4).map((_, i) => (i * 37 + (i >> 3)) & 255);
  const png = encodePng(px, w, h), v = new DataView(png.buffer, png.byteOffset);
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks = new Map<string, Uint8Array>();
  for (let i = 8; i < png.length;) {
    const n = v.getUint32(i), type = new TextDecoder().decode(png.subarray(i + 4, i + 8));
    expect(v.getUint32(i + 8 + n)).toBe(Bun.hash.crc32(png.subarray(i + 4, i + 8 + n)));
    chunks.set(type, png.subarray(i + 8, i + 8 + n)); i += 12 + n;
  }
  expect([...chunks.keys()]).toEqual(['IHDR', 'IDAT', 'IEND']);
  expect([...chunks.get('IHDR')!]).toEqual([0, 0, 0, w, 0, 0, 0, h, 8, 2, 0, 0, 0]);
  const rows = inflateSync(chunks.get('IDAT')!); // （zlib 会验头和 Adler-32）
  expect(rows.length).toBe((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    expect(rows[y * (w * 3 + 1) + 1 + x * 3 + c]).toBe(px[((h - 1 - y) * w + x) * 4 + c]!);
  }
});

test('encodePng：从上到下的 rgb24 和从下到上的 rgba 编出来一样', () => {
  const w = 8, h = 5, rgb = new Uint8Array(w * h * 3).map((_, i) => (i * 53 + (i >> 4)) & 255), rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) rgba[((h - 1 - y) * w + x) * 4 + c] = rgb[(y * w + x) * 3 + c]!;
  expect(encodePng(rgb, w, h, 'rgb24')).toEqual(encodePng(rgba, w, h));
});

test('页面参数：写法不同、意思一样的算同一页', () => {
  const q = (...a: string[]) => pageQuery((k) => { const i = a.indexOf(`--${k}`); return i >= 0 ? a[i + 1] : undefined; });
  expect(q('--out', 'x')).toEqual({});
  expect(samePage(q('--scale', '1'), q())).toBe(true);
  expect(samePage(q('--song', 'refs\\a\\'), q('--song', 'refs/a'))).toBe(true);
  expect(samePage(q('--query', 'grade=off'), q())).toBe(false);
  expect(samePage(q('--only', 'a'), q('--only', 'b'))).toBe(false);
  expect(describePage(q('--query', 'swap=a:b', '--scale', '2'))).toBe('--scale 2 --query swap=a:b');
});

test('编码参数：每秒一个关键帧，显卡的都带 8 位 4:2:0', async () => {
  expect(encodeArgs('x264', { crf: '16', x264: 'aq-mode=3', quick: false, fps: 60 })).toEqual(['-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-g', '60', '-pix_fmt', 'yuv420p', '-tune', 'grain', '-x264-params', 'aq-mode=3']);
  expect(encodeArgs('x264', { crf: '23', x264: 'aq-mode=3', quick: true, fps: 23.976 })).toEqual(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-g', '24', '-pix_fmt', 'yuv420p', '-x264-params', 'aq-mode=3']);
  for (const e of ['nvenc', 'amf', 'qsv'] as const) expect(encodeArgs(e, { crf: '18', x264: '', quick: false, fps: 60 }).join(' ')).toMatch(/18.*-g 60 -pix_fmt (yuv420p|nv12)$/);
  expect(() => parseEnc('h265')).toThrow('h265');
  // 用不了的（这里拿一个看不懂这些参数、必定失败的程序当 ffmpeg）退回 x264，并说清楚
  const said: string[] = [], broken = process.platform === 'win32' ? 'where.exe' : 'false';
  expect(await pickEncoder(broken, 'auto', [64, 64], (m) => said.push(m))).toBe('x264');
  expect(said.join()).toContain('改用 libx264');
}, 30000);

test('fileOf：页面要的地址对回本机的文件', () => {
  const at = (p: string) => fileOf(`http://127.0.0.1:5300${p}`);
  expect(at('/src/scenes/demo.ts?t=123')).toBe(path.join(APP, 'src/scenes/demo.ts'));
  expect(at('/data/audio.json')).toBe(path.join(ROOT, 'data/audio.json'));
  expect(at(encodeURI('/assets/图 1.png'))).toBe(path.join(ROOT, 'assets/图 1.png'));
  expect(at('/')).toBe(path.join(APP, 'index.html'));
  for (const p of ['/node_modules/.vite/deps/three.js?v=1', '/@vite/client', '/__grade', '/__tracks']) expect(at(p)).toBeNull();
  expect(fileOf('blob:http://127.0.0.1/1')).toBeNull();
});

test('续渲的指纹：改了用到的文件认得出来；调色和轨道只看这一段的条目', () => {
  const dir = path.join(ROOT, 'out', `测试指纹 ${process.pid}`), f = (n: string) => path.join(dir, n), es = [{ id: 'verse', start: 12.5, end: 20 }];
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(f('a.ts'), '1'); writeFileSync(f('b.png'), 'xx');
    const rel = (n: string) => path.relative(ROOT, f(n)).replaceAll('\\', '/');
    const m = { files: { [rel('a.ts')]: stampOf(f('a.ts')), [rel('b.png')]: stampOf(f('b.png')), [rel('c.ts')]: '没有' }, entries: es, grade: gradeOf(es), tracks: tracksOf(es) };
    expect(changedSince(m)).toEqual([]);
    writeFileSync(f('a.ts'), '2');
    expect(changedSince(m)).toEqual([rel('a.ts')]);
    const grade = (o: object) => { writeFileSync(f('g.json'), JSON.stringify(o)); return gradeOf(es, f('g.json')); }, none = grade({});
    expect(grade({ open: { curve: 1 }, '30.000': { curve: 1 } })).toBe(none);
    expect(grade({ verse: { curve: 1 } })).not.toBe(none);
    expect(grade({ '12.500': { curve: 1 } })).not.toBe(none);
    const tracks = (o: object) => { writeFileSync(f('t.json'), JSON.stringify({ version: 1, tracks: o })); return tracksOf(es, f('t.json')); };
    expect(tracks({ 'open/x': [[0, 1]] })).toBe(tracks({}));
    expect(tracks({ 'verse/x': [[0, 1]] })).not.toBe(tracks({}));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('frameAt、sweepFrames：切点前后一帧不落，平时隔着取，太长就更稀但成对', () => {
  for (const t of [0, 6, 1.9333333, 12.3456, 100 / 3]) { const n = frameAt(t); expect(n * (1 / 60)).toBeGreaterThanOrEqual(t); if (n) expect((n - 1) * (1 / 60)).toBeLessThan(t); }
  const near = sweepFrames([{ from: 5, to: 7 }], [6], 240).times.map((t) => Math.round(t * 60));
  for (let n = 356; n < 364; n++) expect(near).toContain(n);
  expect(near).not.toContain(301);
  const long = sweepFrames([{ from: 0, to: 60 }], [], 240);
  expect(long.step).toBeCloseTo(0.25);
  expect(long.times.slice(0, 4).map((t) => Math.round(t * 60))).toEqual([0, 1, 15, 16]);
});

test('出框的说明只报第几个字和位置', () => {
  const o = { from: 1, to: 2, frames: 30, id: 'open', kind: 'off' as const, total: 8, first: 3, last: 5, n: 3, side: '右边', px: 42, box: [1800, 510, 1962, 604] as [number, number, number, number] };
  expect(outText(o)).toBe('出框  1.00–2.00 s [open]：第 3–5 个字（这张图层共 8 个）从右边出去 42 像素，位置 (1800, 510)–(1962, 604)');
  expect(outText({ ...o, name: 'logo', total: 0, n: 0 })).toContain('主体「logo」');
});

test('brief：错误只留第一行和出错的位置', () => {
  expect(brief('scene a render error: Error: 坏了\n    at render (http://127.0.0.1:5642/src/scenes/a.ts?t=12:7:38)\n    at b (http://x/src/engine/engine.ts:1:1)')).toBe('scene a render error: Error: 坏了（src/scenes/a.ts 的 render）');
  expect(brief('没有栈')).toBe('没有栈');
});
