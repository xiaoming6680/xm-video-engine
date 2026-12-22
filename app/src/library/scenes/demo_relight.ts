// 合成时调灯（?relight）：Blender 分灯光组渲的示例镜头（tools/blender/shots_lights_example.py 的 stage），日光、顶灯、灯管三组各一套画面，
// 在这里按时间给每组亮度和颜色：顶灯跟着底鼓亮，灯管每拍换一个颜色，日光在小节里慢慢暗下去。画面没有重渲，调的只是相加时的倍数。
// 网址里可以把某一组写死：?relight&sun=0&lamps=2&neon=1；加 &hold 三组都是 1，就是渲出来的样子。
// 序列不进 git，先渲：blender -b --factory-startup -P tools/blender/render.py -- --shots shots_lights_example --shot stage
// （看个样子可以加 --scale 50 --samples 32 --out assets/blender/stage）。没有它时画面上写明。
import type * as THREE from 'three';
import { Scene, type Frame, type PostOverrides } from '../../engine/scene';
import { Layer2D, W, H, clearRT } from '../../engine/gl';
import { F, font } from '../../engine/type';
import { shutterT } from '../../engine/util';
import { gainRGB, loadPlateSet, type Gains, type PlateSet } from '../../engine/plate';

const DIR = '/assets/blender/stage';
const NAME: Record<string, string> = { sun: '日光', lamps: '顶灯', neon: '灯管' };
const NEON = ['#ff3b5c', '#36c8ff', '#ffb02e', '#8a5cff'];

export default class DemoRelight extends Scene {
  layer = new Layer2D();
  set: PlateSet | null = null;
  missing = '';
  /** Gains fixed in the URL. */
  fixed: Gains = {};

  override async init() {
    const q = new URLSearchParams(location.search);
    for (const g of Object.keys(NAME)) {
      const v = Number(q.get(g));
      if (q.has('hold')) this.fixed[g] = 1;
      if (q.has(g) && Number.isFinite(v)) this.fixed[g] = v;
    }
    try {
      this.set = await loadPlateSet(this.ctx.renderer, DIR, { outside: 'loop' });
    } catch (e) { this.missing = (e as Error).message; }
  }

  override prepare(t: number, t0: number, t1: number) { return this.set?.prepare(t, t0, t1); }

  /** Each group's light at song time t (the frame's own time: by sub-frame, the frame a kick lands on would be half lit). */
  private gains(t: number): Gains {
    const a = this.ctx.audio, kick = a.hit('kick', t, 0.12), beat = Math.floor(a.beatAt(t) + 1e-4), inBar = (a.beatAt(t) / 4) % 1;
    return { sun: 1.1 - 0.9 * inBar, lamps: 0.15 + 2.6 * kick, neon: { gain: 0.9 + 0.8 * kick, color: NEON[((beat % 4) + 4) % 4] }, ...this.fixed };
  }

  render(f: Frame, out: THREE.WebGLRenderTarget): PostOverrides {
    clearRT(this.ctx.renderer, out, [0, 0, 0]);
    const g = this.gains(shutterT(f.t, 0));
    this.set?.draw(this.ctx.comp, out, f.t, g);
    this.panel(g);
    this.ctx.comp.draw(this.ctx.renderer, this.layer.upload(), out);
    return {};
  }

  /** The three gains as bars, or why there is nothing to show. */
  private panel(gains: Gains) {
    const c = this.layer.ctx;
    this.layer.clear();
    if (this.missing || this.set?.failed.size) {
      c.textAlign = 'center';
      c.fillStyle = '#ffd27f';
      c.font = font(F.sans(600), 32);
      c.fillText(`没有找到示例序列 ${DIR}（不在 git 里，须先用 Blender 渲染）`, W / 2, H / 2);
      c.font = font(F.mono(400), 20);
      c.fillText('blender -b --factory-startup -P tools/blender/render.py -- --shots shots_lights_example --shot stage', W / 2, H / 2 + 44);
      c.fillText(this.missing || `${this.set!.failed.size} frame(s) failed to load`, W / 2, H / 2 + 76);
      return;
    }
    Object.keys(NAME).forEach((g, i) => {
      const rgb = gainRGB(gains[g]), k = Math.max(...rgb), y = H - 150 + i * 38;
      c.font = font(F.sans(500), 22);
      c.fillStyle = 'rgba(255,255,255,0.85)';
      c.fillText(NAME[g]!, 72, y);
      c.fillStyle = 'rgba(255,255,255,0.16)';
      c.fillRect(140, y - 14, 240, 12);
      c.fillStyle = `rgb(${rgb.map((v) => Math.round(255 * Math.sqrt(k > 0 ? v / k : 0))).join(',')})`;
      c.fillRect(140, y - 14, Math.min(240, 80 * k), 12);
      c.font = font(F.mono(400), 18);
      c.fillStyle = 'rgba(255,255,255,0.6)';
      c.fillText(k.toFixed(2), 396, y - 2);
    });
  }

  override dispose() { this.set?.dispose(); }
}
