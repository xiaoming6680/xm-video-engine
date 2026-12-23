// 弹簧。参数和 SwiftUI 的 spring(response:dampingFraction:) 一个意思：response 越小越快（秒），damping 小于 1 会过冲一点。
// 用解析解一步步走，帧率高低都一样；目标随时能换，速度接着来，不用等上一段动完。
export class Spring {
  v = 0;
  constructor(x, response = 0.26, damping = 0.78) { this.x = this.to = x; this.response = response; this.damping = damping; }
  step(dt) {
    const w = (2 * Math.PI) / this.response, z = Math.min(1, this.damping), y = this.x - this.to, e = Math.exp(-z * w * dt);
    if (z < 1) {
      const d = w * Math.sqrt(1 - z * z), b = (this.v + z * w * y) / d, c = Math.cos(d * dt), s = Math.sin(d * dt);
      this.x = this.to + e * (y * c + b * s);
      this.v = e * ((b * d - z * w * y) * c - (y * d + z * w * b) * s);
    } else {
      const b = this.v + w * y;
      this.x = this.to + (y + b * dt) * e;
      this.v = (this.v - w * b * dt) * e;
    }
    return this.x;
  }
  get still() { return Math.abs(this.x - this.to) < 0.15 && Math.abs(this.v) < 4; }
  settle() { this.x = this.to; this.v = 0; }
}
/** 减弱动态效果：系统里开了就不做变形，直接出现。 */
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
