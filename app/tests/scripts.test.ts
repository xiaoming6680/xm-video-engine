// 渲染脚本共用的部分：时刻列表、文件名、命令行检查、收帧编 PNG。
import { expect, test } from 'bun:test';
import { inflateSync } from 'node:zlib';
import { checkArgs, frameNames, parseSamples, parseTimes } from '../scripts/common';
import { brief, encodePng } from '../scripts/frames';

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

test('brief：错误只留第一行和出错的位置', () => {
  expect(brief('scene a render error: Error: 坏了\n    at render (http://127.0.0.1:5642/src/scenes/a.ts?t=12:7:38)\n    at b (http://x/src/engine/engine.ts:1:1)')).toBe('scene a render error: Error: 坏了（src/scenes/a.ts 的 render）');
  expect(brief('没有栈')).toBe('没有栈');
});
