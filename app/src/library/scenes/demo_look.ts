// 镜头光学示例（?look）：engine/look.ts 的进场、跳切闪、离场，和时间线条目的 rgbTime（换景时红绿蓝错开的重影）。
// 几个短镜头，在两幅画之间来回；角上的字说明这一刀用了什么。字在调整层上面：画面糊、灰、散掉的时候字不受影响，画面走了它还多亮一会儿。
// 时间线在 demos.ts，这里只管画：params.place 是哪幅画，params.at 是取景 [x, y, 放大倍数]，params.look 是 (t) => 效果列表，
// params.linger 是离场的秒数，params.soften 是从黑里亮起来的镜头（字虚头四帧），params.overlay 是把字印进画面。
import type * as THREE from 'three';
import { Scene, type Frame } from '../../engine/scene';
import { Comp } from '../../engine/layers';
import { linger, soften } from '../../engine/look';
import { F, font } from '../../engine/type';
import { H, W } from '../../engine/gl';
import { mulberry32 } from '../../engine/util';
import type { EffectList } from '../../engine/effects';

/** 夜里的街：冷色的楼和亮窗。 */
function street(c: CanvasRenderingContext2D) {
  const R = mulberry32(7), sky = c.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#050914'); sky.addColorStop(1, '#22304f'); c.fillStyle = sky; c.fillRect(0, 0, W, H);
  for (let i = 0; i < 16; i++) {
    const x = i * 128 - 30, h = 330 + R() * 420;
    c.fillStyle = i % 2 ? '#0d1526' : '#131d33'; c.fillRect(x, H - h, 122, h);
    for (let y = H - h + 24; y < H - 40; y += 34) for (let k = 0; k < 4; k++) if (R() < 0.34) { c.fillStyle = R() < 0.25 ? '#ffe9b0' : '#7fa8d8'; c.fillRect(x + 14 + k * 27, y, 15, 19); }
  }
}
/** 一盏暖灯照着的墙，前面站着个剪影。 */
function lamp(c: CanvasRenderingContext2D) {
  c.fillStyle = '#3a130f'; c.fillRect(0, 0, W, H);
  const g = c.createRadialGradient(W * 0.52, H * 0.34, 10, W * 0.52, H * 0.34, 900);
  g.addColorStop(0, '#fff3da'); g.addColorStop(0.07, '#ffc06a'); g.addColorStop(0.35, 'rgba(214,72,38,0.75)'); g.addColorStop(1, 'rgba(58,19,15,0)');
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  c.fillStyle = '#120605'; c.fillRect(W * 0.64, H * 0.46, 210, H); c.beginPath(); c.arc(W * 0.64 + 105, H * 0.42, 86, 0, 7); c.fill();
}

export default class DemoLook extends Scene {
  comp = new Comp(this.ctx, { bg: '#000000' });
  /** 逐镜调色（src/grade.json）自己套，和镜头光学放在同一个调整层里：先调色，再过镜头，字都不受影响。 */
  grade = this.ctx.takeGrade();

  override init() {
    const p = this.ctx.params as { place: 'street' | 'lamp'; at: [number, number, number]; look: (t: number) => EffectList; title: string; note: string; linger: number; soften?: boolean; overlay?: boolean };
    const { start, end } = this.ctx, [x, y, zoom] = p.at;
    this.comp.layers = [
      { name: 'place', draw: p.place === 'lamp' ? lamp : street, cache: 'static', anchor: [x, y], scale: (t) => zoom * (1 + 0.05 * (t - start)) },
      { name: 'look', adjustment: true, effects: (t) => [...this.grade.effects(), ...p.look(t)] },
      {
        name: 'title', motionBlur: false, opacity: (t) => (p.linger ? linger(t, end, p.linger) : 1),
        effects: (t) => (p.soften ? soften(t, start) : []), draw: (c) => {
          c.fillStyle = '#ffffff'; c.textBaseline = 'alphabetic';
          c.font = font(F.sans(800), 64); c.fillText(p.title, 90, H - 128);
          c.font = font(F.mono(400), 25); c.fillText(p.note, 92, H - 82);
        },
      },
      {
        name: 'printed', visible: !!p.overlay, mode: 'overlay', motionBlur: false, draw: (c) => {
          c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = font(F.sans(900), 300); c.fillText('OVERLAY', W / 2, H * 0.4);
        },
      },
    ];
  }

  render(f: Frame, out: THREE.WebGLRenderTarget) { this.comp.render(f.t, out); }
}
