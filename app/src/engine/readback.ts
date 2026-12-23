// 把画好的画面读回内存，几帧同时在路上：导出（main.ts 的 stream）、快扫（sweep.ts）用。
//
// 读一帧要等显卡把它画完，等的时候什么都不干，轻的场景大半时间就耗在这里（1080p 每帧渲 1–5 毫秒、等 14 毫秒）。这里发出「读」的命令就走，
// 接着渲下一帧，隔几帧回来取；命令是按顺序执行的，后面的帧盖不到前面的。每帧的像素和一帧一帧等着读完全一样。
import * as THREE from 'three';
import { FSPass } from './gl';

interface Lane { buf: WebGLBuffer; sync: WebGLSync }

/** 一条读取队列：`pass` 把纹理画进一张 w × h 的 RGBA8，再排队读回来；先进先出。 */
export class PixelQueue {
  readonly bytes: number;
  private rt: THREE.WebGLRenderTarget;
  private busy: Lane[] = [];
  constructor(private renderer: THREE.WebGLRenderer, readonly w: number, readonly h: number, private pass: FSPass) {
    this.bytes = w * h * 4;
    this.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  }
  /** 还有几帧没取。 */
  get pending() { return this.busy.length; }

  /** 开始读这张纹理，不等。 */
  start(src: THREE.Texture) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    this.pass.u.src!.value = src;
    this.pass.render(this.renderer, this.rt);
    // （每次一块新的缓冲区：拿旧的再写，浏览器会丢掉它为快速读回准备的那份拷贝，还在控制台里刷警告）
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, this.bytes, gl.STREAM_READ);
    gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!sync) throw new Error('读不回画面：显卡的 WebGL 上下文丢失');
    this.busy.push({ buf, sync });
  }

  /** 取最早的那一帧，写进 `into`（`bytes` 个字节）。 */
  async take(into: Uint8Array): Promise<void> {
    const lane = this.busy.shift();
    if (!lane) throw new Error('没有正在读的帧');
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    for (;;) {
      const s = gl.clientWaitSync(lane.sync, gl.SYNC_FLUSH_COMMANDS_BIT, 0);
      if (s === gl.WAIT_FAILED) throw new Error('读不回画面：显卡的 WebGL 上下文丢失');
      if (s !== gl.TIMEOUT_EXPIRED) break;
      await new Promise((r) => { setTimeout(r, 1); }); // 画完没有别的通知，只能隔一会儿问一次
    }
    gl.deleteSync(lane.sync);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, lane.buf);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, into);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteBuffer(lane.buf);
  }

  dispose() {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    for (const l of this.busy) { gl.deleteBuffer(l.buf); gl.deleteSync(l.sync); }
    this.busy = [];
    this.rt.dispose(); this.pass.mat.dispose();
  }
}

/** 一帧送出去的样子：rgb24 = 每像素 3 字节、从上到下；rgba = 每像素 4 字节、从下到上（宽度不是 4 的倍数时）。 */
export type FrameFormat = 'rgb24' | 'rgba';
export const frameFormat = (w: number): FrameFormat => (w % 4 === 0 ? 'rgb24' : 'rgba');

/**
 * 整帧的读取队列（w × h 的 RGBA8 成品，从 Engine 的最后一张渲染目标读）。成片不透明，透明度不送：每 4 个像素的 12 个字节挤进 3 个纹素，
 * 上下也在这里翻好，少读、少传四分之一，编码那边拿来就用。只是搬字节，数值不变。
 */
export function frameQueue(renderer: THREE.WebGLRenderer, w: number, h: number): PixelQueue {
  const src = { src: { value: null } };
  if (frameFormat(w) === 'rgba') return new PixelQueue(renderer, w, h, new FSPass('uniform sampler2D src; void main() { fragColor = texelFetch(src, ivec2(gl_FragCoord.xy), 0); }', src));
  return new PixelQueue(renderer, (w * 3) / 4, h, new FSPass(/* glsl */ `
    uniform sampler2D src;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      int first = p.x * 4, y = ${h - 1} - p.y;       // 这个纹素装的是这一行的第 first … first + 3 个字节
      vec4 o;
      for (int k = 0; k < 4; k++) { int b = first + k; o[k] = texelFetch(src, ivec2(b / 3, y), 0)[b % 3]; }
      fragColor = o;
    }`, src));
}

/** 缩略图的读取队列：长边缩到 320 上下，每个点是 n × n 个像素的平均，从下到上的 RGBA。 */
export function thumbQueue(renderer: THREE.WebGLRenderer, w: number, h: number): PixelQueue {
  const n = Math.max(1, Math.ceil(Math.max(w, h) / 320));
  return new PixelQueue(renderer, Math.floor(w / n), Math.floor(h / n), new FSPass(/* glsl */ `
    uniform sampler2D src;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy) * ${n};
      vec3 s = vec3(0.0);
      for (int y = 0; y < ${n}; y++) for (int x = 0; x < ${n}; x++) s += texelFetch(src, p + ivec2(x, y), 0).rgb;
      fragColor = vec4(s / ${(n * n).toFixed(1)}, 1.0);
    }`, { src: { value: null } }));
}
