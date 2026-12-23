// 成像：画面和字分两路叠好，最后过同一支镜头、同一卷胶片。单张底图、单个图层都好看，放在一起却像贴上去的，差的就是这一步。
//
// 引擎一帧里先把画面叠好（运动模糊的各个瞬间在线性光里平均），再把字单独叠好，成像一帧只做一次：
//
//   画面 ─ 效果（post.picture：进场、离场、尘、雾……）─ 虚化 ─ 色散 ─ 泛光 ─ 曝光 ─ 去色 ─ 高光收拢 ─ 反差和黑位 ─ 冷暖 ─┐
//   字   ─ 虚化 ─ 光晕 ─ 色散 ──────────────────────────────────────────────────────────────────────────────────────────┴─ 颗粒、暗角、HUD（post.ts）
//
// 字是另一路，所以画面糊掉、散成网点、去成灰的时候字照样利落；要字跟着一起坏，写在字自己的图层上，或者用 words.blur、words.over。
//
// 场景 render() 里返回 { look: { … }, picture: [效果……] } 就生效，时间线条目的 post 里写也行；镜头表（shot.ts）按情境（moods.ts）自动给。
// 每一项不写都是 0（不动）：look: {} 和不写 look 出来的画面一样。
import * as THREE from 'three';
import { linear } from './color';
import { FSPass, H, PH, PW, W, makeRT } from './gl';
import { Pyramid, type GlowLevel } from './pyramid';

export interface WordsLook {
  /** 字外面那圈光：1 = 标准（五层，近的紧、远的宽而淡，白字的光越远越冷）。 */
  halo?: number;
  /** 光晕染成什么颜色；不写用字自己的颜色。 */
  haloColor?: string;
  /** 字虚掉多少（px，1080p）。在线性光里虚，笔画变粗、中间还是白的，不会变淡。 */
  blur?: number;
  /** 字的色散：画面四角处红、蓝各错开几 px。 */
  prism?: number;
  /** 印进画面几成（0–1，叠加混合）：底下黑的地方看不见，中灰处最浓，过曝的地方又没了。 */
  over?: number;
  /** 整层还剩几成。 */
  opacity?: number;
}

export interface Look {
  /** 曝光倍数，默认 1。 */
  exposure?: number;
  /** 整幅虚焦（px，1080p）。 */
  soft?: number;
  /** 泛光：1 = 标准。只有亮处发光，暗部不会被抬灰。 */
  bloom?: number;
  bloomColor?: string;
  /** 镜头边缘的彩虹边：四角处错开几 px（红在外、蓝在内，中间连续过渡）。 */
  prism?: number;
  /** 去掉多少颜色 0–1；keep：去色时红色留多少。 */
  gray?: number;
  keep?: number;
  /** 高光收拢 0–1：过亮的地方慢慢收到白，不会一刀切平。 */
  roll?: number;
  /** 反差 0–1（S 形）；black：最黑的地方抬高多少（0.02–0.03 像胶片，再多就灰）。 */
  contrast?: number;
  black?: number;
  /** 暗部整个减掉多少 0–1：抬到一半就只剩高光。 */
  crush?: number;
  /** 胶片的冷暖 0–1：暗部带一点蓝，中间调偏暖。 */
  film?: number;
  /** 整幅乘什么颜色。 */
  tint?: string;
  words?: WordsLook;
}

const PIC: (GlowLevel | null)[] = [null, null, { weight: 0.5, floor: 0.42 }, { weight: 0.5, floor: 0.34 }, { weight: 0.5, floor: 0.26 }, { weight: 0.4, floor: 0.2 }];
const HALO: GlowLevel[] = [{ weight: 0.155, near: 0.15, cool: 0.4 }, { weight: 0.155, near: 0.45, cool: 0.4 }, { weight: 0.2, near: 0.15, cool: 1 }, { weight: 0.33, near: 0.5, cool: 1 }, { weight: 0.165, near: 1.2, cool: 1 }];

const FRAG = /* glsl */ `
  uniform sampler2D pic, glow, words, halo; uniform vec2 res; uniform bool hasWords;
  uniform float exposure, soft, bloom, prism, gray, keep, roll, contrast, black, crush, film, wHalo, wBlur, wPrism, wOver, wOpacity;
  uniform vec3 bloomColor, tint, haloColor; uniform bool haloOwn;
  const float GOLD = 2.39996;
  vec4 disc(sampler2D s, vec2 uv, float r) {                          // 高斯虚化，半径 r（逻辑 px）
    if (r < 0.35) return texture(s, uv);
    vec4 v = vec4(0.0); float w = 0.0;
    for (int i = 0; i < 48; i++) { float a = float(i) * GOLD, q = sqrt((float(i) + 0.5) / 48.0) * 2.1, g = exp(-0.5 * q * q); v += g * texture(s, uv + q * r * vec2(cos(a), sin(a)) / res); w += g; }
    return v / w;
  }
  vec3 picture(vec2 uv) {
    if (prism < 0.05) return disc(pic, uv, soft).rgb;
    // 色散和虚焦在同一次采样里做：沿半径按颜色错开，同时在圆盘上抹开
    vec2 d = uv - 0.5, v = d * 2.0 * length(d) * 1.41421 * prism / res; vec3 a = vec3(0.0), w = vec3(0.0);
    for (int i = 0; i < 40; i++) {
      float s = (float(i) + 0.5) / 20.0 - 1.0, q = sqrt(fract(float(i) * 0.7548777 + 0.5)) * 2.1, h = float(i) * GOLD;
      vec3 k = exp(-0.5 * q * q) * max(1.0 - abs(vec3(s) - vec3(-0.55, 0.0, 0.55)) / 0.75, 0.0);
      a += k * texture(pic, uv + v * s + q * soft * vec2(cos(h), sin(h)) / res).rgb; w += k;
    }
    return a / w;
  }
  vec4 word(vec2 uv) {                                               // 显示空间、预乘
    vec4 c = disc(words, uv, wBlur * 0.8);
    if (wBlur > 0.3) { c *= mix(1.0, 2.4, smoothstep(0.0, 1.6, wBlur)); c /= max(1.0, c.a); }   // 虚开以后笔画变粗，不变淡
    return c.a > 1e-4 ? vec4(toSRGB(clamp(c.rgb / c.a, 0.0, 1.0)) * c.a, c.a) : vec4(0.0);
  }
  vec3 shoulderOf(vec3 x) { x *= 1.05; return x * (1.0 + x / 12.0) / (1.0 + x * 0.5); }
  // 胶片的冷暖：按亮度查一条红绿蓝的倍数，量自一支成片里去色的帧
  vec3 stock(float y) {
    const float X[9] = float[9](0.0, 0.055, 0.11, 0.185, 0.30, 0.46, 0.65, 0.83, 1.0);
    const vec3 T[9] = vec3[9](vec3(0.990, 0.984, 1.100), vec3(0.990, 0.984, 1.100), vec3(0.974, 0.993, 1.106), vec3(0.961, 0.998, 1.112), vec3(0.990, 0.995, 1.050), vec3(1.028, 0.990, 0.975), vec3(1.028, 0.992, 0.964), vec3(1.015, 0.996, 0.978), vec3(1.004, 0.999, 0.996));
    int i = 0; for (int k = 1; k < 8; k++) if (y >= X[k]) i = k;
    return mix(T[i], T[i + 1], clamp((y - X[i]) / (X[i + 1] - X[i]), 0.0, 1.0));
  }
  void main() {
    vec3 c = max(picture(vUv), 0.0);
    c += texture(glow, vUv).rgb * bloom * bloomColor;
    c *= exposure;
    if (gray > 0.0) { float red = smoothstep(0.25, 0.6, c.r - max(c.g, c.b) * 1.35) * smoothstep(0.1, 0.35, c.r); c = mix(c, vec3(luma(c)), gray * (1.0 - keep * red * (1.0 - smoothstep(0.8, 0.95, gray)))); }
    c = mix(c, shoulderOf(c), roll);
    c = toSRGB(clamp(c, 0.0, 1.0));                                   // 往下都在显示空间：看见的亮度是多少就按多少算
    c = mix(c, c * c * (3.0 - 2.0 * c), contrast);
    if (crush > 0.0) { float hi = max(c.r, max(c.g, c.b)); c = mix(clamp((c - crush) / (1.0 - crush), 0.0, 1.0), c * clamp((hi - crush) / (1.0 - crush), 0.0, 1.0) / max(hi, 1e-3), 0.7); }   // 基本保持原来的色相一起暗
    c *= tint;
    if (film > 0.0) c *= mix(vec3(1.0), stock(luma(c)), film);
    c = black + c * (1.0 - black);
    if (hasWords) {
      vec2 d = vUv - 0.5, f = d * 2.0 * length(d) * 1.41421 * wPrism * (1.0 + 0.5 * smoothstep(0.0, 3.0, wBlur)) / res;
      vec4 h = word(vUv);
      if (wPrism > 0.05) { vec4 l = word(vUv - f), g = word(vUv + f); h = vec4(l.r, h.g, g.b, max(h.a, max(l.a, g.a) * 0.6)); }
      vec3 g = texture(halo, vUv).rgb * wHalo;
      if (!haloOwn) g = haloColor * max(g.r, max(g.g, g.b));
      h *= wOpacity; g *= wOpacity;
      if (wOver > 0.0) {                                             // 叠加混合，印进画面
        vec3 s = clamp(h.rgb / max(h.a, 4e-3), 0.0, 1.0), o = mix(2.0 * c * s, 1.0 - 2.0 * (1.0 - c) * (1.0 - s), step(0.5, c));
        c = mix(c, o, h.a * wOver * mix(0.3, 0.8, smoothstep(0.06, 0.45, luma(c)))); h *= 1.0 - wOver; g *= 1.0 - wOver;
      }
      float white = smoothstep(0.62, 0.88, min(h.r, min(h.g, h.b)) / max(max(h.r, max(h.g, h.b)), 0.01));
      c = c * (1.0 - h.a) + h.rgb;
      c += (1.0 - clamp(c, 0.0, 1.0)) * (1.0 - exp(-g)) * mix(1.0 - h.a, 1.0, white);
    }
    fragColor = vec4(toLinear(clamp(c, 0.0, 1.0)), 1.0);
  }`;

const ONE: [number, number, number] = [1, 1, 1];

export class Develop {
  private pic: Pyramid | null = null;
  private word: Pyramid | null = null;
  private out = makeRT(W, H, { depthBuffer: false });
  private blank = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  private pass = new FSPass(FRAG, {
    pic: { value: null }, glow: { value: null }, words: { value: null }, halo: { value: null }, res: { value: new THREE.Vector2(W, H) }, hasWords: { value: false }, haloOwn: { value: true },
    bloomColor: { value: new THREE.Vector3() }, tint: { value: new THREE.Vector3() }, haloColor: { value: new THREE.Vector3() },
    ...Object.fromEntries(['exposure', 'soft', 'bloom', 'prism', 'gray', 'keep', 'roll', 'contrast', 'black', 'crush', 'film', 'wHalo', 'wBlur', 'wPrism', 'wOver', 'wOpacity'].map((k) => [k, { value: 0 }])),
  });

  constructor() { this.blank.needsUpdate = true; }

  /** 画面（和字）过一遍成像，返回线性的结果；下一次调用会覆盖它。 */
  run(r: THREE.WebGLRenderer, picture: THREE.Texture, words: THREE.Texture | null, look: Look): THREE.Texture {
    const u = this.pass.u, w = look.words ?? {}, set = (k: string, v: number) => { u[k]!.value = v; }, col = (k: string, c?: string) => (u[k]!.value as THREE.Vector3).set(...(c ? linear(c) : ONE));
    const bloom = look.bloom ?? 0, halo = words ? w.halo ?? 0 : 0;
    u.pic!.value = picture; u.words!.value = words ?? this.blank; u.hasWords!.value = !!words;
    u.glow!.value = u.halo!.value = this.blank;
    if (bloom > 0) { this.pic ??= new Pyramid(6); this.pic.shrink(r, picture, [PW, PH]); u.glow!.value = this.pic.glow(r, PIC); }
    if (halo > 0) { this.word ??= new Pyramid(5); this.word.shrink(r, words!, [PW, PH], true); u.halo!.value = this.word.glow(r, HALO); }
    set('exposure', look.exposure ?? 1); set('soft', look.soft ?? 0); set('bloom', bloom); set('prism', look.prism ?? 0);
    set('gray', look.gray ?? 0); set('keep', look.keep ?? 0); set('roll', look.roll ?? 0); set('contrast', look.contrast ?? 0);
    set('black', look.black ?? 0); set('crush', look.crush ?? 0); set('film', look.film ?? 0);
    set('wHalo', halo); set('wBlur', w.blur ?? 0); set('wPrism', w.prism ?? 0); set('wOver', w.over ?? 0); set('wOpacity', w.opacity ?? 1);
    col('bloomColor', look.bloomColor); col('tint', look.tint); col('haloColor', w.haloColor); u.haloOwn!.value = !w.haloColor;
    this.pass.render(r, this.out);
    return this.out.texture;
  }

  dispose() { this.pic?.dispose(); this.word?.dispose(); this.out.dispose(); this.pass.mat.dispose(); this.blank.dispose(); }
}

/** 两份 look 合成一份：后面的盖住前面的，words 里也一项一项地盖。 */
export function mixLook(a: Look | null | undefined, b: Look | null | undefined): Look {
  return { ...a, ...b, words: { ...a?.words, ...b?.words } };
}
