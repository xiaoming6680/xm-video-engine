// 一行写一段字（engine/rows.ts）和排版的默认值：bun test tests/rows.test.ts
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { install, uninstall } from './textdom';
import { layoutText } from '../src/engine/textlayout';
import { faceStyle, isRow } from '../src/engine/rows';

beforeAll(() => install());
afterAll(uninstall);

test('样式里值是 undefined 的当没写', () => {
  const a = layoutText('ab', { family: 'InterTight@420', size: 100 }), b = layoutText('ab', { family: 'InterTight@420', size: 100, tracking: undefined, lineHeight: undefined, align: undefined, valign: undefined, width: undefined });
  expect(b.glyphs.map((g) => [g.x, g.y])).toEqual(a.glyphs.map((g) => [g.x, g.y]));
  expect(b.glyphs.every((g) => Number.isFinite(g.x) && Number.isFinite(g.y))).toBe(true);
  expect(b.glyphs[1]!.x).toBeGreaterThan(b.glyphs[0]!.x);
});

test('face：代号逐字挑字体，字体名原样用；中文、英文各有默认', () => {
  expect(faceStyle('33wg', 'Echo').fonts).toBeFunction();
  expect(faceStyle('cckC', '夜航').family).toBe('NotoSerifSC-400');
  expect(faceStyle('InterTight@700', 'Echo')).toEqual({ family: 'InterTight@700' });
  expect(faceStyle(undefined, '夜航').family).toBe('NotoSansSC-700');
});

test('isRow：字和图层分得开', () => {
  expect(isRow({ text: 'a', at: [0, 0] })).toBe(true); expect(isRow({ lyric: 3, at: [0, 0] })).toBe(true);
  expect(isRow({ name: 'x', draw: () => {} })).toBe(false); expect(isRow(null)).toBe(false);
});
