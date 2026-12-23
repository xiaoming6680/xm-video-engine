// 动态文字示例（?textanim）：10 秒一循环，五个镜头各两秒，切点都落在小节头上（测试曲 120 拍）。规律和写法见 docs/文字动法.md。
//   0–2   主词散开归位 scatter，中文短句换位滑入 cross；离场各掉各的 drop
//   2–4   主词比画面早三帧砸下来 slam，中文 scatter（先是暗红，再跳成白）；离场拉长飞散 stretch
//   4–6   亮底：step、type 带整行滑回来（slide）、转 90° 的词，中文各闪各的 flick；离场倒着删 untype
//   6–8   巨型字上走一块镜片框 lens：框外实心、框里空心；小词轮流亮 swap
//   8–10  收：小字、大留白，停留时偶尔跳一个字母 idle；离场烧掉 burn
// 一个词混几种字体（engine/glyphs.ts 的 mix），旁边的小件在 engine/marks.ts，比主词晚一点、一件一件到。
// 背景是一块程序生成的绸面，五个镜头是同一块绸子的不同位置和不同的光。
import type * as THREE from 'three';
import { Scene, type Cue, type Frame } from '../../engine/scene';
import { FSPass, H, Layer2D, W } from '../../engine/gl';
import { F } from '../../engine/type';
import { prog, shutterT } from '../../engine/util';
import { linear } from '../../engine/color';
import { K, kf } from '../../engine/anim';
import { TextBlock, type TextStyle } from '../../engine/textanim';
import { burn, cross, drop, flick, idle, lens, life, scatter, slam, step, stretch, swap, type, untype } from '../../engine/textmoves';
import { GOTHIC, mix } from '../../engine/glyphs';
import { barcode, brackets, crossBox, frame, label, leader, meter, pulseLine, readout } from '../../engine/marks';

const LOOP = 10, SHOT = 2;
const BONE = '#f7f3eb', INK = '#17181b', RED = '#ff4b2e', WINE = '#8f1712';

/** 绸面：两层互相推着走的波当高度，按法线打光。view = 中心、放大、转角。 */
const SILK = /* glsl */ `
uniform float t, gain;
uniform vec4 view;
uniform vec3 deep, body, glow, rim, sun;
float swell(vec2 p) {
  vec2 q = p + 0.42 * vec2(snoise(p * 0.55 + vec2(0.0, t * 0.05)), snoise(p * 0.55 + vec2(5.2, -t * 0.04)));
  return 0.7 * sin(q.x * 2.2 + 1.7 * snoise(q * 0.42 + 3.1) + t * 0.22) + 0.16 * sin(q.x * 4.6 - q.y * 1.1 + 2.3 * snoise(q * 0.6 - 7.0));
}
void main() {
  vec2 p = rot2(view.w) * ((vUv - 0.5) * vec2(${(W / H).toFixed(4)}, 1.0)) / view.z + view.xy;
  const float e = 0.004;
  float h = swell(p);
  vec2 g = vec2(swell(p + vec2(e, 0.0)) - h, swell(p + vec2(0.0, e)) - h) / e;
  vec3 n = normalize(vec3(-g * 0.55, 1.0)), L = normalize(sun);
  float shine = pow(max(dot(n, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 38.0), edge = pow(1.0 - n.z, 2.2);
  vec3 c = mix(deep, body, smoothstep(0.3, 1.0, dot(n, L) * 0.5 + 0.5)) + glow * shine * gain;
  c += rim * edge * smoothstep(-0.2, 0.9, 0.2 - dot(n.xy, L.xy));
  fragColor = vec4(c * (0.55 + 0.45 * smoothstep(-0.9, 0.5, h)), 1.0);
}`;

interface Silk { view: [x: number, y: number, zoom: number, turn: number]; push: number; deep: string; body: string; glow: string; rim: string; sun: [number, number, number]; gain: number }
const SILKS: Silk[] = [
  { view: [-3, 2, 0.55, 1.2], push: 0.05, deep: '#030405', body: '#0d1417', glow: '#4a585c', rim: '#6b1f0e', sun: [0.2, 0.9, 0.3], gain: 0.4 },
  { view: [3.1, 1.2, 1.1, -0.35], push: 0.09, deep: '#120204', body: '#8c1410', glow: '#ff8a5c', rim: '#e0301a', sun: [0.7, 0.5, 0.5], gain: 0.55 },
  { view: [6, -2, 0.8, 0.9], push: 0.05, deep: '#8d8578', body: '#e9e3d6', glow: '#ffffff', rim: '#c9bda8', sun: [-0.5, 0.8, 0.7], gain: 0.35 },
  { view: [1.4, 4, 2.4, 0.2], push: 0.12, deep: '#040507', body: '#15181d', glow: '#8f9aa3', rim: '#a81e10', sun: [0.8, 0.3, 0.35], gain: 0.5 },
  { view: [-1.2, 5.4, 1.2, 0.5], push: 0.03, deep: '#020303', body: '#11171a', glow: '#3f4b50', rim: '#4a130a', sun: [-0.4, 0.8, 0.35], gain: 0.35 },
];

const en = (text: string, codes: string, size: number, o: Partial<TextStyle> = {}) => new TextBlock(text, { family: F.tight(400), size, fonts: mix(codes), ...o });
const zh = (text: string, codes: string, size: number, o: Partial<TextStyle> = {}) => new TextBlock(text, { family: 'NotoSerifSC-400', size, fonts: mix(codes), tracking: size * 0.07, ...o });
type Ctx = CanvasRenderingContext2D;
/** 转着写：在 (x, y) 转 deg 度，里面的坐标从 (0, 0) 起。 */
function turned(c: Ctx, x: number, y: number, deg: number, draw: () => void) { c.save(); c.translate(x, y); c.rotate((deg * Math.PI) / 180); draw(); c.restore(); }

export default class DemoTextAnim extends Scene {
  silk = new FSPass(SILK, Object.fromEntries(['t', 'gain', 'view', 'deep', 'body', 'glow', 'rim', 'sun'].map((k) => [k, { value: 0 as unknown }])));
  layer = new Layer2D();
  resonance = en('Resonance', '33w4g2443', 172, { width: 1200 });
  stillHere = zh('余波仍在回响', 'cckcCh', 54, { align: 'right' });
  signal = en('Signal', '3ig4w4', 330, { width: 1500 });
  late = zh('迟到的信号', 'kcchc', 66);
  between = en('in between', '2443g3w34', 118, { width: 760 });
  every = en('every', '4g43', 96);
  silence = en('silence', '4i3wg42', 226, { width: 1010 });
  counts = en('counts', '3', 96);
  pause = zh('每一次停顿都算数', 'cckcCcc', 50, { align: 'right' });
  pressure = en('pressure', '55gw3435', 560, { width: 2260, align: 'center' });
  look = en('look closer', '3', 40);
  beats = zh('落在两拍之间', 'cckchC', 58, { align: 'right' });
  after = en('afterimage', '43pg2i3w42', 92, { width: 660 });
  quiet = zh('然后安静下来', 'cccckc', 40);

  render(f: Frame, out: THREE.WebGLRenderTarget) {
    const { renderer, comp } = this.ctx, t = shutterT(f.t, 0) % LOOP, k = Math.floor(t / SHOT), u = t - k * SHOT;
    this.light(k, f.t % LOOP - k * SHOT, f.t);
    this.silk.render(renderer, out);
    const c = this.layer.ctx;
    this.layer.clear();
    this.write(c, t, f.a.kick);
    comp.draw(renderer, this.layer.upload(), out);
    // 切点后几帧画面从暗处亮起来，收尾时整个沉下去；字在自己的层上，但一起过泛光和颗粒
    return { bloom: 0.26, bloomThreshold: 0.8, bloomRadius: 0.5, ca: 0.7 + 3 * Math.exp(-u / 0.07), grain: 0.05, vignette: k === 2 ? 0.12 : 0.34, fade: k === 4 ? prog(t, 9.75, 9.9) : 0 };
  }

  /** 第 k 个镜头的绸面和光：一直慢慢往里推，切进来时先暗后亮。 */
  private light(k: number, u: number, t: number) {
    const s = SILKS[k]!, U = this.silk.u, dim = 0.35 + 0.65 * prog(u, 0, 0.13);
    U.t!.value = t % LOOP;
    U.view!.value = [s.view[0], s.view[1], s.view[2] * (1 + s.push * (u / SHOT)), s.view[3]];
    U.gain!.value = s.gain;
    U.sun!.value = s.sun;
    for (const q of ['deep', 'body', 'glow', 'rim'] as const) U[q]!.value = linear(s[q]).map((v) => v * dim);
  }

  /** 全部的字：每个镜头的字可以比画面早到、晚走。 */
  write(c: Ctx, t: number, kick: number) {
    if (t < 2.1) this.shot1(c, t, kick);
    if (t >= 1.9 && t < 4.1) this.shot2(c, t);
    if (t >= 3.9 && t < 6.1) this.shot3(c, t);
    if (t >= 5.9 && t < 8.1) this.shot4(c, t, kick);
    if (t >= 7.9) this.shot5(c, t);
  }

  private shot1(c: Ctx, t: number, kick: number) {
    const fill = BONE;
    this.resonance.draw(c, 120, 700, t, [...scatter({ at: 0.08, dur: 0.62, amp: 1.15 }), ...idle({ from: 0.9, every: 0.7, till: 1.7 }), ...drop({ at: 1.72 })], { fill });
    this.stillHere.draw(c, 1320, 520, t, [...cross({ at: 0.16 }), ...drop({ at: 1.77 })], { fill });
    if (t >= 1.93) return;
    label(c, 'the room keeps the note', 124, 768, t, { at: 0.5, size: 20, color: fill });
    brackets(c, 1580, 340, 104, 104, t, { at: 0.34, pulse: kick, color: fill });
    leader(c, 1518, 402, 1352, 498, t, { at: 0.44, dash: 5, color: fill });
    meter(c, 1642, 742, 118, 96, t, { at: 0.58, color: fill });
    readout(c, 'DECAY', (k) => (0.8 + 0.01 * ((k * 7) % 9)).toFixed(2), 1642, 872, t, { at: 0.7, size: 16, color: fill });
    barcode(c, 1838, 120, 24, 260, t, { at: 0.26, color: fill, alpha: 0.7 });
    this.caption(c, t, 0, 'scatter   cross   idle   drop', fill);
  }

  private shot2(c: Ctx, t: number) {
    const fill = BONE;
    // 主词比画面早三帧闯进来
    this.signal.draw(c, 210, 790, t, [...slam({ at: 1.95, amp: 0.9 }), ...stretch({ at: 3.77 })], { fill });
    this.late.draw(c, 1210, 372, t, [...scatter({ at: 2.02, ink: ['#3a0705', 0.12] }), ...stretch({ at: 3.79, amp: 0.7 })], { fill });
    if (t >= 3.95 || t < 2) return;
    frame(c, 212, 214, 196, 196, t, { at: 2.2, scan: true, tint: 0.1, color: fill });
    label(c, '02', 176, 408, t, { at: 2.32, size: 20, color: fill });
    crossBox(c, 470, 236, 44, t, { at: 2.36, color: fill });
    pulseLine(c, 1210, 448, 420, 70, t, { at: 2.42, speed: 1.1, color: fill });
    label(c, 'still a signal', 1210, 300, t, { at: 2.3, size: 20, color: fill });
    leader(c, 408, 410, 520, 500, t, { at: 2.5, from: 'middle', color: fill });
    this.caption(c, t, 2, 'slam   scatter   stretch', fill);
  }

  private shot3(c: Ctx, t: number) {
    const fill = INK;
    turned(c, 392, 902, -90, () => this.between.draw(c, 0, 0, t, [...scatter({ at: 4, dur: 0.55 }), ...untype({ at: 5.5 })], { fill }));
    this.every.draw(c, 640, 372, t, [...type({ at: 3.95, slide: [90, 0] }), ...untype({ at: 5.58 })], { fill });
    this.silence.draw(c, 632, 600, t, [...step({ at: 4.02, dur: 0.72 }), ...idle({ from: 4.85, till: 5.5, every: 0.6 }), ...untype({ at: 5.6 })], { fill });
    this.counts.draw(c, 640, 722, t, [...type({ at: 4.5, slide: [-90, 0] }), ...untype({ at: 5.62 })], { fill });
    this.pause.draw(c, 1642, 858, t, [...flick({ at: 4.34, dur: 0.6, tint: RED }), ...untype({ at: 5.55 })], { fill });
    if (t >= 5.9) return;
    frame(c, 1470, 236, 172, 172, t, { at: 4.36, dash: 7, color: fill });
    label(c, '03', 1470, 222, t, { at: 4.42, size: 20, color: fill });
    leader(c, 1470, 408, 1330, 470, t, { at: 4.5, color: fill });
    barcode(c, 640, 910, 330, 26, t, { at: 4.6, horizontal: true, color: fill, alpha: 0.8 });
    brackets(c, 1040, 700, 64, 64, t, { at: 4.7, color: fill });
    this.caption(c, t, 4, 'step   type   flick   untype', fill);
  }

  private shot4(c: Ctx, t: number, kick: number) {
    const x = kf(t, [[6, 250, K.go], [6.6, 660, K.land], [7.0, 672, K.go], [7.5, 1180, K.land]]), box = { x, y: 350, w: 440, h: 472 };
    const word = (paint: object) => this.pressure.draw(c, 960, 780, t, life({ in: 'pop', at: 5.95, slide: [150, 0], dur: 0.7, out: 'cut', till: 7.97 }), paint);
    if (t >= 6.12) lens(c, box, () => word({ fill: BONE }), () => word({ fill: RED, hollow: 3 })); else word({ fill: BONE });
    if (t < 6 || t >= 7.97) return;
    frame(c, box.x, box.y, box.w, box.h, t, { at: 6.12, scan: true, tint: 0.07, lw: 2.2, color: BONE });
    this.look.draw(c, box.x + 2, box.y - 18, t, swap({ at: 6.3, face: GOTHIC }), { fill: BONE });
    this.beats.draw(c, 1760, 936, t, cross({ at: 6.36, amp: 1.1 }), { fill: BONE });
    readout(c, 'X', () => x.toFixed(0), box.x + 2, box.y + box.h + 34, t, { at: 6.4, size: 18, color: BONE });
    brackets(c, 1690, 226, 88, 88, t, { at: 6.44, pulse: kick, color: BONE });
    barcode(c, 118, 120, 24, 180, t, { at: 6.5, color: BONE, alpha: 0.7 });
    this.caption(c, t, 6, 'lens   swap   cross', BONE);
  }

  private shot5(c: Ctx, t: number) {
    this.after.draw(c, 250, 600, t, [...flick({ at: 8.12, dur: 0.75, tint: RED }), ...idle({ from: 8.95, till: 9.45, every: 0.25 }), ...burn({ at: 9.5, dur: 0.24, colors: [RED, WINE] })], { fill: BONE });
    this.quiet.draw(c, 254, 690, t, [...cross({ at: 8.5, amp: 0.8 }), ...burn({ at: 9.54, dur: 0.22, colors: [RED, WINE] })], { fill: BONE });
    if (t >= 9.6) return;
    leader(c, 940, 572, 1210, 572, t, { at: 8.62, color: BONE, alpha: 0.6 });
    crossBox(c, 1236, 572, 26, t, { at: 8.8, color: BONE, alpha: 0.7 });
    this.caption(c, t, 8, 'flick   idle   burn', BONE);
  }

  /** 左下角写这个镜头用了哪几种动法。 */
  private caption(c: Ctx, t: number, cut: number, names: string, color: string) { label(c, names, 124, 1004, t, { at: cut + 0.6, size: 19, color, alpha: 0.6 }); }

  override cues(): Cue[] {
    return [{ t: 2, name: 'Signal 砸下来' }, { t: 4, name: '切到亮底' }, { t: 6, name: '巨型字进场' }, { t: 8, name: '收' }];
  }
}
