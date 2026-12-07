// ?ref=ekg: a 2D heartbeat line folding into a 3D helix tunnel (照一支参考 PV 的心电转隧道段做的练习，内容是自己的).
// A flat side view of a white EKG trace drawn on the beat while a red helix overtakes it; the backdrop turns from grey to
// dark red; the camera turns 90°, drops beside the line and rolls it into walls, then rushes down the helix faster and
// faster — light streaks, a zoom blur toward the vanishing point that grows with the speed — into a red flash and black.
// Built on library/kit/dofline.ts (lines with depth of field), kit/smoke.ts (backdrop by view direction) and
// kit/dive.ts (the dive and the accelerating rush). The timing was measured frame by frame on a 24 fps reference, so
// the timeline below counts in 1/24 s ("u"); the scene still renders at any fps and motion blur comes from the engine.
// The world-plane label (icon + two lines) takes `params.small` / `params.big`.
import * as THREE from 'three';
import { Scene, type Frame, type SceneCtx } from '../../engine/scene';
import { W, H, makeRT } from '../../engine/gl';
import { Fx } from '../../engine/effects';
import { font } from '../../engine/type';
import { bezier } from '../../engine/anim';
import { clamp, lerp, mulberry32, shutterT, smoothstep } from '../../engine/util';
import { DofLines, polyline, type DofSeg, type V3 } from '../kit/dofline';
import { ViewSmoke } from '../kit/smoke';
import { aimDive, divePose, integrate, rush } from '../kit/dive';

// ---- timeline (u = seconds × 24) ----
const FR = 24;
const T_TEXT = 6, T_LINE = 16, BEAT_U = 6, BEAT_LEN = 4, SPEED = BEAT_LEN / BEAT_U;
const T_HELIX = 28, HELIX_R = 3.6, HELIX_OMEGA = (2 * Math.PI) / 22;
const P0 = 64, P1 = 88, T_ACCEL = 129, T_FLASH = 138, T_BLACK = 140, END_U = 144, LINE_LEN = 900;
const DIST0 = 30.4;
const EXPOSURE = 1.0;
/** Grade: the display-space black point, crushing the dark red harder than the grey opening. */
const blackPoint = (u: number) => lerp(0.01, 0.026, smoothstep(30, 60, u));
export const EKG_DURATION = END_U / FR;

const pivotEase = bezier(0.4, 0, 0.3, 1);
const pivot = (u: number) => pivotEase(clamp((u - P0) / (P1 - P0)));
const headLinear = (u: number) => Math.max(0, SPEED * (u - T_LINE));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
// camera speed along X: still → following the pen (which stays near 85% of the frame) → an exponential rush after
// the turn, plus a last kick before the flash
const followVel = (u: number) => (u > T_LINE ? SPEED * sigmoid(headLinear(u) - 6) : 0);
const rushVel = rush(1.6, 0.034, P1);
const camX = integrate((u) => lerp(followVel(u), rushVel(u), smoothstep(P0, P1 + 4, u)) + 0.04 * Math.max(0, u - T_ACCEL) ** 2, 0, END_U + 4, { step: 0.05, x0: -2.4 });
// the pens: the EKG draws at a steady speed, then runs ahead of the camera; the helix overtakes it and stays further ahead
const ekgHead = (u: number) => {
  const lin = headLinear(u), ahead = camX(u) + lerp(8.4, 13, smoothstep(P0, P1 + 8, u));
  return Math.max(lin, Math.min(ahead, lin + 400 * smoothstep(P0 - 2, P1, u)));
};
const HELIX_X0 = camX(T_HELIX) - 13;
const helixHead = (u: number) => (u < T_HELIX ? HELIX_X0 - 1 : Math.min(HELIX_X0 + 4.2 * (u - T_HELIX), Math.max(ekgHead(u) + 6, camX(u) + lerp(14, 90, smoothstep(P0, P1, u)))));
// envelopes
const redness = (u: number) => smoothstep(36, 58, u);
const fog = (u: number) => smoothstep(24, 46, u);
const tunnel = (u: number) => smoothstep(P0 + 6, P1 + 6, u);
const streaks = (u: number) => smoothstep(P0 + 10, P1 + 2, u) * (1 + 0.35 * smoothstep(T_ACCEL, T_FLASH, u));
const exposure = (u: number) => (u >= T_BLACK ? 0 : (1 - 0.35 * smoothstep(T_FLASH - 4, T_FLASH - 1, u)) * (1 + 0.15 * smoothstep(T_ACCEL, T_FLASH - 1, u)));
const flash = (u: number) => (u >= T_FLASH - 0.5 && u < T_BLACK ? 1 - (u - (T_FLASH - 0.5)) / 2.5 : 0);
/** Shutter (in 24 fps frames): crisp lines in the side view and the turn; short in the rush too (speed reads from the zoom blur). */
const shutter = (u: number) => lerp(lerp(0.06, 0.26, smoothstep(P0, P1, u)), 0.1, smoothstep(P1 - 4, P1 + 6, u)) + 0.12 * smoothstep(P1, T_FLASH, u);
const zoomBlur = (u: number) => (u < P1 - 6 ? 0 : smoothstep(P1 - 6, P1 + 2, u) * (0.03 + 0.34 * clamp((u - P1) / (T_FLASH - P1)) ** 1.6));
const chroma = (u: number) => lerp(0.008, 0.045, smoothstep(P0 + 8, P1 + 6, u)) + 0.03 * smoothstep(T_ACCEL, T_FLASH, u);

// ---- geometry ----
// one beat of the trace: baseline → steep rise → deep fall → baseline (x within a 4-unit beat)
const BEAT: [number, number][] = [[1.6, 0], [1.93, 1.25], [2.27, -1.45], [2.75, 0]];
function ekgPoints(): V3[] {
  const pts: V3[] = [];
  for (let k = 0; k * 4 < LINE_LEN; k++) {
    const x0 = k * 4;
    for (let x = 0; x < 1.6; x += 0.4) pts.push([x0 + x, 0, 0]);
    for (const [x, y] of BEAT) {
      const prev = pts[pts.length - 1]!;   // the slopes subdivided, so width changes along them when they blur up close
      for (let s = 1; s <= 4; s++) pts.push([lerp(prev[0], x0 + x, s / 4), lerp(prev[1], y, s / 4), 0]);
    }
    for (let x = 3.1; x < 4; x += 0.45) pts.push([x0 + x, 0, 0]);
  }
  return pts;
}
function helixPoints(): V3[] {
  const pts: V3[] = [];
  for (let x = HELIX_X0; x < LINE_LEN + 40; x += 0.12) pts.push([x, HELIX_R * Math.sin(HELIX_OMEGA * x), HELIX_R * Math.cos(HELIX_OMEGA * x)]);
  return pts;
}
/** Streaks for the rush: thin lines parallel to X, so they fan out radially as the camera runs along the axis. */
function streakSegs(): DofSeg[] {
  const r = mulberry32(7), out: DofSeg[] = [];
  const x0 = camX(P1) - 10, x1 = camX(T_BLACK) + 120;
  for (let i = 0; i < 320; i++) {
    const wide = r() < 0.62, ang = r() * Math.PI * 2, rad = 1.2 + r() ** 0.6 * 9;
    const xs = x0 + r() * (x1 - x0), len = 8 + r() * 36;
    const br = wide ? 0.04 + r() * 0.1 : r() < 0.12 ? 0.5 + r() * 0.5 : 0.15 + r() * 0.3;
    const w = wide ? 0.09 + r() * 0.26 : 0.005 + r() * 0.016;
    for (let s = 0; s < 5; s++) out.push({ a: [xs + (len * s) / 5, rad * Math.cos(ang), rad * Math.sin(ang)], b: [xs + (len * (s + 1)) / 5, rad * Math.cos(ang), rad * Math.sin(ang)], w, c: [br, br * 0.1, br * 0.11] });
  }
  return out;
}
/** Out-of-focus points: a few near the line in the side view, specks in the tunnel. */
function dotSegs() {
  const r = mulberry32(11), side: DofSeg[] = [], specks: DofSeg[] = [];
  const xa = HELIX_X0, xb = camX(P0) + 12;
  for (let i = 0; i < 16; i++) {
    const big = i === 0, p: V3 = [xa + r() * (xb - xa), (r() - 0.5) * 13, big ? 3 : -5 + r() * 7];
    const br = big ? 1.1 : 0.8 + r() * 0.8;
    side.push({ a: p, b: p, w: big ? 0.3 : 0.03 + r() * 0.05, c: [br, br * 0.09, br * 0.09] });
  }
  const ta = camX(P1), tb = camX(T_BLACK) + 80;
  for (let i = 0; i < 90; i++) {
    const ang = r() * Math.PI * 2, rad = 0.6 + r() * 6, p: V3 = [ta + r() * (tb - ta), rad * Math.cos(ang), rad * Math.sin(ang)];
    const br = 0.6 + r() * 1.2;
    specks.push({ a: p, b: p, w: 0.006 + r() * 0.012, c: [br, br * 0.12, br * 0.12] });
  }
  return { side, specks };
}

// ---- the label: a canvas texture on a plane in the line's world, so it pans off with the camera and blurs with it ----
const PX_PER_UNIT = 240;
const LABEL_FRAG = /* glsl */ `
uniform sampler2D uMap; uniform float uIntensity, uReveal; varying vec2 vUv;
void main() { if (vUv.x > uReveal) discard; gl_FragColor = vec4(vec3(uIntensity * texture2D(uMap, vUv).a), 1.0); }`;
const LABEL_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
function labelPlane(wU: number, hU: number, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void) {
  const cv = document.createElement('canvas');
  cv.width = Math.round(wU * PX_PER_UNIT); cv.height = Math.round(hU * PX_PER_UNIT);
  const c = cv.getContext('2d')!;
  c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle';
  draw(c, cv.width, cv.height);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace; tex.anisotropy = 8;
  const mat = new THREE.ShaderMaterial({
    vertexShader: LABEL_VERT, fragmentShader: LABEL_FRAG, uniforms: { uMap: { value: tex }, uIntensity: { value: 0 }, uReveal: { value: 1 } },
    blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, depthTest: false, depthWrite: false, transparent: true,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(wU, hU), mat);
  mesh.frustumCulled = false;
  return { mesh, mat, tex };
}

export default class RefEkg extends Scene {
  private world = new THREE.Scene();
  private cam = new THREE.PerspectiveCamera(25, W / H, 0.05, 2000);
  private smoke = new ViewSmoke();
  private fx = new Fx();
  private rt = makeRT();
  private ekg = new DofLines(polyline(ekgPoints(), 0.026, [1, 1, 1]), { energy: 1 });
  private helix = new DofLines(polyline(helixPoints(), 0.04, [0.85, 0.06, 0.08]), { energy: 0.6 });
  private streak = new DofLines(streakSegs(), { energy: 0.7 });
  private side: DofLines;
  private specks: DofLines;
  private icon?: ReturnType<typeof labelPlane>;
  private words?: ReturnType<typeof labelPlane>;
  private vp = new THREE.Vector3();

  constructor(ctx: SceneCtx) {
    super(ctx);
    const d = dotSegs();
    this.side = new DofLines(d.side, { energy: 1.1, disc: true });
    this.specks = new DofLines(d.specks, { energy: 1, disc: true });
    this.world.add(this.ekg.mesh, this.helix.mesh, this.streak.mesh, this.side.mesh, this.specks.mesh);
  }

  override async init() {
    const p = this.ctx.params;
    await Promise.all([document.fonts.load(font('Plex-400', 80)), document.fonts.load(font('Plex-600', 80))]);
    this.icon = labelPlane(2.2, 0.8, (c, w, h) => { c.font = font('Plex-400', 0.46 * PX_PER_UNIT); c.fillText(p.icon ?? '[ >_ ]', w / 2, h / 2); });
    this.icon.mesh.position.set(-5.3, 0.02, 0);
    this.words = labelPlane(2.6, 1.4, (c, w) => {
      c.font = font('Plex-400', 0.17 * PX_PER_UNIT); c.fillText(p.small ?? 'PRESS ENTER', w / 2, 0.68 * PX_PER_UNIT);
      c.font = font('Plex-600', 0.42 * PX_PER_UNIT); c.fillText(p.big ?? 'AGAIN', w / 2, 1.06 * PX_PER_UNIT);
    });
    this.words.mesh.position.set(-2.45, 0, 0);
    this.world.add(this.icon.mesh, this.words.mesh);
  }

  render(f: Frame, out: THREE.WebGLRenderTarget) {
    const { renderer } = this.ctx;
    // the frame's own time decides the shutter; the sub-frame's time then spreads over that much of it
    // (engine shutter: half a 60 fps frame by default; the reference's is given in 24 fps frames)
    const u0 = shutterT(f.lt, 0) * FR;
    const u = shutterT(f.lt, clamp((shutter(u0) / FR) / (0.5 / 60))) * FR;
    const T = u / FR;

    // camera: side view → turn and drop beside the line → rush
    const p = pivot(u), r = Math.max(0, u - P1);
    const pose = divePose(p, { dist0: DIST0, dist1: 1.65, fov0: 25, fov1: 96 });
    const shake = THREE.MathUtils.degToRad(0.35) * smoothstep(P1 - 6, P1 + 4, u) * (1 + smoothstep(T_ACCEL, T_FLASH, u));
    aimDive(this.cam, camX(u), pose, {
      roll: THREE.MathUtils.degToRad(-1.6 + 0.04 * u) * (1 - p) - 0.0045 * r,
      lift: 0.06 * p + 0.06 * Math.sin(r * 0.21) * p,
      shake, t: T,
    });

    // lines
    const blur = { focus: pose.focus, coc: lerp(60, 9, p), far: lerp(600, 70, p) };
    const red = redness(u);
    this.ekg.set(out, { ...blur, head: ekgHead(u), tint: [lerp(1.05, 0.78, red), lerp(1.02, 0.17, red), lerp(1.03, 0.22, red)] });
    this.helix.set(out, { ...blur, head: helixHead(u), spinX: 0.035 * u, alpha: smoothstep(T_HELIX - 1, T_HELIX + 2, u), depthCue: [DIST0 - HELIX_R, DIST0 + HELIX_R, lerp(0.28, 1, p)] });
    this.streak.set(out, { ...blur, alpha: streaks(u) });
    this.side.set(out, { ...blur, alpha: fog(u) * (1 - smoothstep(P0, P1, u)) });
    this.specks.set(out, { ...blur, alpha: tunnel(u) });
    if (this.icon && this.words) {
      this.icon.mat.uniforms.uIntensity!.value = 0.85;
      this.words.mat.uniforms.uIntensity!.value = u >= T_TEXT ? 0.85 : 0;
      this.words.mat.uniforms.uReveal!.value = smoothstep(T_TEXT, T_TEXT + 4, u);
    }

    // backdrop, then the lines over it (MAX blending); then the grade (crushed blacks, a little less saturation) and,
    // in the rush, a zoom blur toward the vanishing point
    const zb = zoomBlur(u);
    this.smoke.render(renderer, this.rt, this.cam, { fog: fog(u), tunnel: tunnel(u), flash: flash(u), time: T });
    renderer.setRenderTarget(this.rt);
    renderer.render(this.world, this.cam);
    this.vp.set(this.cam.position.x + 5000, 0, 0).project(this.cam);
    this.fx.run(renderer, this.rt.texture, out, [
      zb > 0.002 && { type: 'radialBlur', kind: 'zoom', amount: zb, center: [(this.vp.x * 0.5 + 0.5) * W, (0.5 - this.vp.y * 0.5) * H] },
      { type: 'levels', inBlack: blackPoint(u) },
      { type: 'hueSat', saturation: -0.08 },
    ]);

    // look: a dim grey opening, dark red after the helix, hotter in the tunnel; bars from u = 22; black after the flash
    const tun = tunnel(u), fg = fog(u);
    return {
      exposure: EXPOSURE * exposure(u),
      shoulder: 1, shoulderHue: 1,
      bloom: lerp(lerp(0.14, 0.18, fg), 0.26, tun), bloomThreshold: 0.5, bloomRadius: 0.5,
      ca: chroma(u) * 300,
      vignette: lerp(lerp(0.3, 0.35, fg), 0.4, tun),
      grain: 0.03,
      letterbox: u >= 22 ? 164 / 1080 : 0,
    };
  }
}
