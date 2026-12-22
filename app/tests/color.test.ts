// 颜色解析和换算（engine/color.ts）：bun test tests/color.test.ts
import { expect, test } from 'bun:test';
import { css, fade, linear, mixColor, parseColor, srgb, toLinear, toSrgb } from '../src/engine/color';
import { HEX, LIN, rgba } from '../src/engine/palette';

const near = (a: readonly number[] | null, b: readonly number[], eps = 1e-6) => {
  expect(a).not.toBeNull();
  expect(a!.length).toBe(b.length);
  a!.forEach((x, i) => expect(Math.abs(x - b[i]!)).toBeLessThan(eps));
};

test('parseColor：十六进制的四种长度，# 可以不写', () => {
  near(parseColor('#ff0000'), [1, 0, 0, 1]);
  near(parseColor('#0f0'), [0, 1, 0, 1]);
  near(parseColor(' 0000FF '), [0, 0, 1, 1]);
  near(parseColor('#11223380'), [17 / 255, 34 / 255, 51 / 255, 128 / 255]);
  near(parseColor('#f008'), [1, 0, 0, 136 / 255]);
});

test('parseColor：rgb() 的几种写法、hsl()、颜色名、transparent', () => {
  near(parseColor('rgb(255, 0, 51)'), [1, 0, 0.2, 1]);
  near(parseColor('rgba(255,0,51,0.25)'), [1, 0, 0.2, 0.25]);
  near(parseColor('rgb(100% 0% 20% / 50%)'), [1, 0, 0.2, 0.5]);
  near(parseColor('hsl(120, 100%, 50%)'), [0, 1, 0, 1], 1e-5);
  near(parseColor('Orange'), [1, 165 / 255, 0, 1], 1e-5);
  near(parseColor('transparent'), [0, 0, 0, 0]);
  for (const bad of ['', 'nope', '#12', '#12345', 'constructor', 'rgb(1,2)']) expect(parseColor(bad)).toBeNull();
});

test('认不出的颜色：srgb / linear 报错说清楚是哪个，fade 原样交给 Canvas', () => {
  expect(() => srgb('nope')).toThrow('nope');
  expect(() => linear('#12')).toThrow('#12');
  expect(fade('color-mix(in srgb, red, blue)', 0.5)).toBe('color-mix(in srgb, red, blue)');
});

test('显示值和线性值互换；fade、css 写回 CSS', () => {
  for (const v of [0, 0.002, 0.2, 0.5, 1]) expect(Math.abs(toSrgb(toLinear(v)) - v)).toBeLessThan(1e-9);
  near(linear('#808080'), [0.2158605, 0.2158605, 0.2158605]);
  expect(fade('#e4001c', 0.3)).toBe('rgba(228,0,28,0.3)');
  expect(fade('rgba(1,2,3,0.9)', 0.5)).toBe('rgba(1,2,3,0.5)');
  expect(css(linear('#e4001c'))).toBe('rgb(228,0,28)');
  expect(css([...linear('#e4001c'), 0.5])).toBe('rgba(228,0,28,0.5)');
  expect(css([2, -1, 0])).toBe('rgb(255,0,0)');
});

test('mixColor 在线性光里混：红和蓝的中间比直接平均亮', () => {
  expect(mixColor('#ff0000', '#0000ff', 0)).toBe('rgb(255,0,0)');
  expect(mixColor('#ff0000', '#0000ff', 1)).toBe('rgb(0,0,255)');
  expect(mixColor('#ff0000', '#0000ff', 0.5)).toBe('rgb(188,0,188)');
});

test('返回的数组改了不影响下一次', () => {
  parseColor('#123456')![0] = 9;
  near(parseColor('#123456'), [0x12 / 255, 0x34 / 255, 0x56 / 255, 1]);
});

test('调色板：键名和任意颜色都行', () => {
  expect(rgba('ink', 0.5)).toBe(`rgba(${[1, 3, 5].map((i) => parseInt(HEX.ink.slice(i, i + 2), 16)).join(',')},0.5)`);
  expect(rgba('#ffffff')).toBe('rgba(255,255,255,1)');
  near(LIN.bone, linear(HEX.bone));
});
