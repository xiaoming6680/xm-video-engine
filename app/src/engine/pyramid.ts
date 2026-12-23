// 多级缩小图（1/2、1/4、1/8 …）和它们加回来的光：泛光、字外面那圈光、取环境色都从这里出。
//
// 不用显卡自带的 mipmap：1080 这类不是 2 的整数次幂的尺寸，各家驱动缩出来的不一样，浏览器里的偏粗，同一圈光会差出好几级亮度。
// 这里每一级都用 13 点采样缩小（Jimenez 2014），再用 9 点的帐篷核放大回来，没有方块印，换显卡、换浏览器都一个样。
import * as THREE from 'three';
import { FSPass, H, W, makeRT } from './gl';

const DOWN = /* glsl */ `
  uniform sampler2D src; uniform vec2 texel; uniform bool toDisplay;
  // toDisplay：线性、预乘的图（字层）先换成显示空间再缩，光晕才和看见的亮度走
  vec4 s(vec2 o) { vec4 c = texture(src, vUv + o * texel);
    if (toDisplay) c.rgb = c.a > 1e-4 ? toSRGB(clamp(c.rgb / c.a, 0.0, 1.0)) * c.a : vec3(0.0);
    return min(c, vec4(40.0)); }
  void main() {
    vec4 a = s(vec2(-2, -2)), b = s(vec2(0, -2)), c = s(vec2(2, -2)), d = s(vec2(-1, -1)), e = s(vec2(1, -1));
    vec4 f = s(vec2(-2, 0)), g = s(vec2(0)), h = s(vec2(2, 0)), i = s(vec2(-1, 1)), j = s(vec2(1, 1));
    vec4 k = s(vec2(-2, 2)), l = s(vec2(0, 2)), m = s(vec2(2, 2));
    fragColor = (d + e + i + j) * 0.125 + (a + c + k + m) * 0.03125 + (b + f + h + l) * 0.0625 + g * 0.125;
  }`;
const UP = /* glsl */ `
  uniform sampler2D level, wider, widest; uniform vec2 texel; uniform float weight, floor_, near, cool; uniform bool more;
  void main() {
    vec3 c = max(texture(level, vUv).rgb - floor_, 0.0) * weight;
    // 特别大的字、大片的亮：近处的光收弱，不然边上糊成一团
    if (near < 1.0) { vec3 w = texture(widest, vUv).rgb; c *= mix(1.0, near, smoothstep(0.10, 0.34, max(w.r, max(w.g, w.b)))); }
    // 白光越远越冷，有颜色的光还是自己的颜色
    if (cool > 0.0) { float hi = max(c.r, max(c.g, c.b)); c *= mix(vec3(1.0), vec3(1.0 - 0.12 * cool, 1.0, 1.0 + 0.13 * cool), smoothstep(0.55, 0.85, min(c.r, min(c.g, c.b)) / max(hi, 1e-4))); }
    if (more) {
      vec2 o = texel;
      c += (texture(wider, vUv - o).rgb + texture(wider, vUv + o).rgb + texture(wider, vUv + vec2(o.x, -o.y)).rgb + texture(wider, vUv + vec2(-o.x, o.y)).rgb
        + 2.0 * (texture(wider, vUv + vec2(o.x, 0.0)).rgb + texture(wider, vUv - vec2(o.x, 0.0)).rgb + texture(wider, vUv + vec2(0.0, o.y)).rgb + texture(wider, vUv - vec2(0.0, o.y)).rgb)
        + 4.0 * texture(wider, vUv).rgb) / 16.0;
    }
    fragColor = vec4(c, 1.0);
  }`;

/** 一级光：多亮；亮过多少才算（0 = 全算）；碰上大片亮的时候收到几成；离得远偏冷多少（0–1）。 */
export interface GlowLevel { weight: number; floor?: number; near?: number; cool?: number }

export class Pyramid {
  /** levels[0] 是 1/2，levels[1] 是 1/4 …，都按逻辑尺寸（输出 4K 时光的大小不变）。 */
  readonly levels: THREE.WebGLRenderTarget[] = [];
  private ups: THREE.WebGLRenderTarget[] = [];
  private pre: THREE.WebGLRenderTarget | null = null;
  private down = new FSPass(DOWN, { src: { value: null }, texel: { value: new THREE.Vector2() }, toDisplay: { value: false } });
  private up = new FSPass(UP, { level: { value: null }, wider: { value: null }, widest: { value: null }, texel: { value: new THREE.Vector2() }, weight: { value: 0 }, floor_: { value: 0 }, near: { value: 1 }, cool: { value: 0 }, more: { value: false } });

  constructor(readonly count = 6) {
    for (let i = 1; i <= count; i++) {
      const w = Math.max(2, W >> i), h = Math.max(2, H >> i);
      this.levels.push(makeRT(w, h, { depthBuffer: false, pxScale: 1 }));
      this.ups.push(makeRT(w, h, { depthBuffer: false, pxScale: 1 }));
    }
  }

  /** 一级一级缩小。`size` 是 tex 的物理尺寸；toDisplay 见 DOWN。 */
  shrink(r: THREE.WebGLRenderer, tex: THREE.Texture, size: readonly [number, number], toDisplay = false) {
    let src = tex, [w, h] = size, disp = toDisplay;
    const pass = (dst: THREE.WebGLRenderTarget) => {
      const u = this.down.u;
      u.src!.value = src; (u.texel!.value as THREE.Vector2).set(1 / w, 1 / h); u.toDisplay!.value = disp;
      this.down.render(r, dst);
      src = dst.texture; w = dst.width; h = dst.height; disp = false;
    };
    if (w > W * 1.5) pass((this.pre ??= makeRT(W, H, { depthBuffer: false, pxScale: 1 }))); // 输出放大时先缩回逻辑尺寸
    for (const l of this.levels) pass(l);
  }

  /** 各级按权重加回来，从最大的光圈到最小的；返回 1/2 尺寸的一张。glow[0] 对应 levels[0]，后面没写的级不算。 */
  glow(r: THREE.WebGLRenderer, glow: readonly (GlowLevel | null)[]): THREE.Texture {
    const last = Math.min(this.count, glow.length) - 1, u = this.up.u;
    for (let i = last; i >= 0; i--) {
      const g = glow[i], wider = this.levels[Math.min(i + 1, this.count - 1)]!;
      u.level!.value = this.levels[i]!.texture;
      u.widest!.value = this.levels[last]!.texture;
      u.weight!.value = g?.weight ?? 0; u.floor_!.value = g?.floor ?? 0; u.near!.value = g?.near ?? 1; u.cool!.value = g?.cool ?? 0;
      u.more!.value = i < last;
      if (i < last) { u.wider!.value = this.ups[i + 1]!.texture; (u.texel!.value as THREE.Vector2).set(1 / wider.width, 1 / wider.height); }
      this.up.render(r, this.ups[i]!);
    }
    return this.ups[0]!.texture;
  }

  dispose() { for (const t of [...this.levels, ...this.ups]) t.dispose(); this.pre?.dispose(); this.down.mat.dispose(); this.up.mat.dispose(); }
}
