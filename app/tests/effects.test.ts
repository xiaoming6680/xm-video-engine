// 效果栈的纯函数测试（engine/effects.ts、engine/effects/）：曲线表、带点参数随留边平移、留边，和每种效果传给着色器的
// uniform 对不对得上（不需要显卡）：bun test tests/effects.test.ts
import { expect, test } from 'bun:test';
import * as THREE from 'three';
import { Fx, curveTable, effectPad, shiftEffect, type Effect } from '../src/engine/effects';
import { HEAD, setUniforms, uniformsOf, type EffectOf, type RunCtx, type Value } from '../src/engine/effects/core';

const near = (a: number, b: number, eps = 1e-4) => expect(Math.abs(a - b)).toBeLessThan(eps);

test('curves: no points is the identity, the ends default to [0, 0] and [1, 1]', () => {
  const id = curveTable(undefined);
  for (const i of [0, 64, 128, 200, 255]) near(id[i]!, i / 255);
  // a lifted black point given explicitly stays; the white end is added
  const lift = curveTable([[0, 0.2]]);
  near(lift[0]!, 0.2); near(lift[255]!, 1);
});

test('curves: passes through its points, monotone points give a monotone table without overshoot', () => {
  const pts = [[0.25, 0.1], [0.5, 0.5], [0.75, 0.9]] as const;
  const t = curveTable(pts, 1025);
  for (const [x, y] of pts) near(t[Math.round(x * 1024)]!, y, 1e-3);
  for (let i = 1; i < t.length; i++) expect(t[i]!).toBeGreaterThanOrEqual(t[i - 1]! - 1e-6);
  // a flat stretch stays flat (no bump between two equal values)
  const flat = curveTable([[0.3, 0.4], [0.7, 0.4]], 1001);
  for (let i = 300; i <= 700; i++) near(flat[i]!, 0.4, 1e-6);
  // out-of-range outputs clamp
  const hi = curveTable([[0.5, 1.4]]);
  expect(Math.max(...hi)).toBeLessThanOrEqual(1);
});

test('shiftEffect moves the points (centres, a flare source) and leaves offsets alone', () => {
  const tw = shiftEffect({ type: 'twirl', angle: 90, center: [10, 20] }, 5, 7) as Extract<Effect, { type: 'twirl' }>;
  expect(tw.center).toEqual([15, 27]);
  const fl = shiftEffect({ type: 'lensFlare', position: [1, 2], center: [3, 4] }, 10, 10) as Extract<Effect, { type: 'lensFlare' }>;
  expect(fl.position).toEqual([11, 12]); expect(fl.center).toEqual([13, 14]);
  // transform.position is an offset: only the anchor moves
  const tr = shiftEffect({ type: 'transform', position: [30, 0], anchor: [50, 50] }, 4, 4) as Extract<Effect, { type: 'transform' }>;
  expect(tr.position).toEqual([30, 0]); expect(tr.anchor).toEqual([54, 54]);
  // no centre given: the effect keeps using the content centre, nothing to move
  const bu = shiftEffect({ type: 'bulge', amount: 0.5 }, 9, 9);
  expect(bu).toEqual({ type: 'bulge', amount: 0.5 });
  const blur: Effect = { type: 'blur', radius: 3 };
  expect(shiftEffect(blur, 1, 1)).toBe(blur);
});

test('effectPad: glows and moves get room, light rays scale with the layer, colour effects need none', () => {
  expect(effectPad({ type: 'outerGlow', size: 20 })).toBe(30);
  expect(effectPad({ type: 'bend', amount: -40 })).toBe(40);
  near(effectPad({ type: 'displacementMap', map: null as never, amount: 10 }), 10 * Math.SQRT2);
  expect(effectPad({ type: 'meshWarp', grid: [[[0, 0], [3, 4]], [[0, 0], [0, 0]]] })).toBe(5);
  expect(effectPad({ type: 'lightRays', length: 0.5 })).toBe(0);
  near(effectPad({ type: 'lightRays', length: 0.5 }, [300, 400]), 250);
  expect(effectPad({ type: 'curves', rgb: [[0.5, 0.6]] })).toBe(0);
  expect(effectPad({ type: 'linearWipe', completion: 0.5 })).toBe(0);
});

// ---- 每种效果跑一遍，不真的画：记下画了哪几遍、给了哪些 uniform
const tex = new THREE.Texture();
/** 每种效果一组中间值；漏写一种，类型检查会报错。 */
const SAMPLE: { [K in Effect['type']]: EffectOf<K> } = {
  blur: { type: 'blur', radius: 4 }, directionalBlur: { type: 'directionalBlur', length: 30 }, radialBlur: { type: 'radialBlur', amount: 0.2 },
  gradientMap: { type: 'gradientMap', stops: ['#102040', '#ffd27a'] }, fill: { type: 'fill', color: '#ff2d6f' }, levels: { type: 'levels', inBlack: 0.1 },
  hueSat: { type: 'hueSat', hue: 90 }, invert: { type: 'invert' }, threshold: { type: 'threshold' }, posterize: { type: 'posterize', levels: 4 }, exposure: { type: 'exposure', stops: 1 }, overexpose: { type: 'overexpose' }, desaturate: { type: 'desaturate' },
  mosaic: { type: 'mosaic', size: 8 }, wash: { type: 'wash', color: '#f71d13' }, glow: { type: 'glow', deep: true, color: '#fff' }, halftone: { type: 'halftone', ink: '#000' }, noise: { type: 'noise' },
  transform: { type: 'transform', rotation: 10 }, offset: { type: 'offset', shift: [30, 0] }, tile: { type: 'tile', extend: 10 }, displace: { type: 'displace' }, wave: { type: 'wave' },
  blockGlitch: { type: 'blockGlitch' }, rgbSplit: { type: 'rgbSplit' }, radialSplit: { type: 'radialSplit', amount: 6 }, tear: { type: 'tear' }, dropShadow: { type: 'dropShadow', softness: 3 }, stroke: { type: 'stroke', color: '#fff' },
  reveal: { type: 'reveal', map: tex, t: 0.5, front: '#fff' }, bulge: { type: 'bulge', amount: 0.5 }, spherize: { type: 'spherize' }, twirl: { type: 'twirl', angle: 120 },
  ripple: { type: 'ripple' }, polar: { type: 'polar' }, bend: { type: 'bend', amount: 15 }, lensDistort: { type: 'lensDistort', amount: 0.4 },
  meshWarp: { type: 'meshWarp', grid: [[[0, 0], [0, 0]], [[0, 0], [15, -10]]] }, displacementMap: { type: 'displacementMap', map: tex },
  puppet: { type: 'puppet', pins: [{ at: [30, 30], to: [40, 30] }] }, shatter: { type: 'shatter', time: 0.15 },
  linearWipe: { type: 'linearWipe', completion: 0.5 }, radialWipe: { type: 'radialWipe', completion: 0.5 }, irisWipe: { type: 'irisWipe', completion: 0.5, sides: 5 },
  venetianBlinds: { type: 'venetianBlinds', completion: 0.5 }, blockDissolve: { type: 'blockDissolve', completion: 0.5 }, dotDissolve: { type: 'dotDissolve', completion: 0.5 }, gradientWipe: { type: 'gradientWipe', completion: 0.5, map: tex },
  pageTurn: { type: 'pageTurn', completion: 0.4, back: tex }, cardWipe: { type: 'cardWipe', completion: 0.5 }, curves: { type: 'curves', rgb: [[0.5, 0.6]] },
  colorBalance: { type: 'colorBalance', shadows: [0, 0, 0.4] }, brightnessContrast: { type: 'brightnessContrast', contrast: 0.4 }, leaveColor: { type: 'leaveColor', color: '#e4001c' },
  innerShadow: { type: 'innerShadow', softness: 3 }, innerGlow: { type: 'innerGlow' }, outerGlow: { type: 'outerGlow' }, bevel: { type: 'bevel' },
  gradientOverlay: { type: 'gradientOverlay', stops: ['#ff2d6f', '#2b6cff'] }, chromaKey: { type: 'chromaKey' }, lumaKey: { type: 'lumaKey' }, matteChoke: { type: 'matteChoke', amount: 3 },
  lightRays: { type: 'lightRays', threshold: 0.6, color: '#ffd27a' }, lensFlare: { type: 'lensFlare', position: [130, 40] }, lightLeak: { type: 'lightLeak' },
  custom: { type: 'custom', frag: 'vec4 effect(vec2 uv, vec2 p) { return samp(uv) * k + texture(tx, uv) * v.x; }', uniforms: { k: 2, v: [1, 2, 3], tx: tex } },
};
class SpyFx extends Fx {
  seen: { name: string; values: Record<string, Value>; frag?: string }[] = [];
  override draw(name: string, _c: RunCtx, _s: THREE.Texture, _d: THREE.WebGLRenderTarget, values: Record<string, Value> = {}, frag = Fx.glsl[name]) { this.seen.push({ name, values, frag }); }
  // 碎裂和操控点自己画网格，要显卡：换成直接给一张图
  override get shatter() { return { render: () => ({ texture: tex }) } as unknown as Fx['shatter']; }
  override get puppet() { return { render: () => ({ texture: tex }) } as unknown as Fx['puppet']; }
}
const SHARED = new Set(Object.keys(uniformsOf(HEAD)));

test('每种效果：着色器里声明的 uniform 都给了值，给的名字着色器里都有', () => {
  const ctx = { W: 320, H: 180, pxs: 1, edge: 0, inner: new THREE.Vector4(0, 0, 1, 1) } as RunCtx;
  for (const e of Object.values(SAMPLE) as Effect[]) {
    const fx = new SpyFx();
    fx.apply(e, ctx, tex, new THREE.WebGLRenderTarget(320, 180));
    expect(fx.seen.length).toBeGreaterThan(0);
    for (const p of fx.seen) {
      const u = uniformsOf(HEAD + p.frag);
      expect(p.frag, `${e.type}：没有着色器 ${p.name}`).toBeDefined();
      setUniforms(u, p.values); // 名字写错会抛
      const missing = Object.keys(u).filter((k) => !SHARED.has(k) && !(k in p.values));
      expect(missing, `${e.type}：着色器 ${p.name} 的这些 uniform 没给值`).toEqual([]);
    }
  }
});

test('uniformsOf 认得数组、精度限定和一行多个；setUniforms 不认识的名字报错', () => {
  const u = uniformsOf('uniform highp sampler2D a; uniform float k, w[3]; uniform vec3 cols[8]; uniform bool on;');
  expect(Object.keys(u)).toEqual(['a', 'k', 'w', 'cols', 'on']);
  expect(u.w!.value).toEqual([0, 0, 0]);
  expect(u.cols!.value.length).toBe(8);
  expect(() => setUniforms(u, { kk: 1 })).toThrow('kk');
});
