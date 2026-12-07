// Lines with depth of field (景深胶囊线): 3D line segments drawn as screen-space capsules whose radius is the
// perspective width combined with a circle of confusion, so a line out of focus grows wide, soft and dim (its light
// spread over the wider disc) instead of staying a hard thin stroke. Near the camera a line fades in from the near
// plane; far away it dims by distance (and by an optional depth cue, so the far side of a helix reads darker than the
// near side). Blended with MAX: the joints of a polyline never double up, and many faint lines over a dark background
// stay faint. Points (a === b) with `disc: true` open into hard-edged bokeh discs.
// Unlike engine/lines.ts (sharp anti-aliased capsules, additive) this is for a camera that dives along a line: a
// side view where the line is crisp, then the same line rushing past a few centimetres from the lens.
//   const ekg = new DofLines(polyline(points, 0.026, [1, 1, 1]), { energy: 1 });
//   scene3.add(ekg.mesh);                                     // a THREE.Scene rendered into `out` after the background
//   ekg.set(out, { focus: 12, coc: 30, head: drawnUpToX });   // every render(), before renderer.render
// Units: widths and positions in world units; coc, cocMax, minWidth in logical px (scaled to the target like the rest of
// the engine). Depth test is off: draw order is the order the meshes were added.
import * as THREE from 'three';
import { rtScale } from '../../engine/gl';

export type V3 = [number, number, number];

/** One segment. `la`, `lb`: where its ends sit along the drawing (for head / tail draw-on); omit for always drawn. */
export interface DofSeg { a: V3; b: V3; la?: number; lb?: number; w: number; c: V3 }

export interface DofLook {
  /** Distance in focus (world units, from the camera). */
  focus: number;
  /** Blur strength: CoC radius (logical px) = coc · |d − focus| / d. Default 30. */
  coc?: number;
  /** Largest CoC radius (logical px). Default 45. */
  cocMax?: number;
  /** Thinnest a line is drawn (logical px), however far. Default 0.8. */
  minWidth?: number;
  /** Lines start this far from the camera (world units) and fade in over the next `nearFade`. Default 0.12, 2.4. */
  near?: number;
  nearFade?: number;
  /** Brightness falls by exp(−d / far). Default 400. */
  far?: number;
  /** Depth cue: full brightness up to distance [0], `[2]` times as bright from [1] on. Default off ([0, 1, 1]). */
  depthCue?: V3;
  /** Draw-on: only the part of the drawing between `tail` and `head` (in the segments' la / lb units). */
  head?: number;
  tail?: number;
  /** Turn the whole set about the X axis (radians): a helix along X spinning in place. */
  spinX?: number;
  /** Colour multiplier (linear) and opacity. */
  tint?: V3;
  alpha?: number;
}

const VERT = /* glsl */ `
attribute vec3 iA;
attribute vec3 iB;
attribute vec2 iAlong;
attribute float iWidth;
attribute vec3 iColor;
uniform float uHead, uTail, uRot, uNear, uNearFade, uFocus, uCoc, uCocMax, uMinW, uFar, uEnergyPow;
uniform vec2 uRes;
uniform vec3 uDepthCue; // near distance, far distance, far gain
varying vec2 vP, vSa, vSb, vR, vE, vSharp, vFade;
varying vec3 vColor;

vec3 rotX(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }

void main() {
  vColor = iColor;
  float la = iAlong.x, lb = iAlong.y;
  if (la >= uHead || lb <= uTail) { gl_Position = vec4(3.0, 3.0, 3.0, 1.0); return; }
  vec3 A = iA, B = iB;
  float span = max(lb - la, 1e-5);
  if (lb > uHead) B = mix(iA, iB, (uHead - la) / span);
  if (la < uTail) A = mix(iA, iB, (uTail - la) / span);
  vec4 va = modelViewMatrix * vec4(rotX(A, uRot), 1.0);
  vec4 vb = modelViewMatrix * vec4(rotX(B, uRot), 1.0);
  // clip at the near distance (a line through the lens keeps its far part)
  float zn = -uNear;
  if (va.z > zn && vb.z > zn) { gl_Position = vec4(3.0, 3.0, 3.0, 1.0); return; }
  if (va.z > zn) va = mix(va, vb, (zn - va.z) / (vb.z - va.z));
  else if (vb.z > zn) vb = mix(vb, va, (zn - vb.z) / (va.z - vb.z));
  vec4 ca = projectionMatrix * va, cb = projectionMatrix * vb;
  vec2 sa = (ca.xy / ca.w * 0.5 + 0.5) * uRes, sb = (cb.xy / cb.w * 0.5 + 0.5) * uRes;
  float da = -va.z, db = -vb.z;
  // perspective half-width and circle of confusion at each end (px), combined like two blurs
  float fpx = projectionMatrix[1][1] * uRes.y * 0.5;
  float wa = max(iWidth * fpx / da, uMinW), wb = max(iWidth * fpx / db, uMinW);
  float cocA = min(uCoc * abs(da - uFocus) / da, uCocMax), cocB = min(uCoc * abs(db - uFocus) / db, uCocMax);
  float ra = sqrt(wa * wa + cocA * cocA), rb = sqrt(wb * wb + cocB * cocB);
  vR = vec2(ra, rb);
  // the light spreads over the wider disc: dimmer as it widens (energy < 1 keeps blurred lines a little brighter)
  vE = vec2(pow(wa / ra, uEnergyPow), pow(wb / rb, uEnergyPow));
  vSharp = vec2(clamp(1.0 - cocA / max(wa, 0.75), 0.0, 1.0), clamp(1.0 - cocB / max(wb, 0.75), 0.0, 1.0));
  float cueA = mix(uDepthCue.z, 1.0, smoothstep(uDepthCue.y, uDepthCue.x, da));
  float cueB = mix(uDepthCue.z, 1.0, smoothstep(uDepthCue.y, uDepthCue.x, db));
  vFade = vec2(smoothstep(uNear, uNear + uNearFade, da) * exp(-da / uFar) * cueA, smoothstep(uNear, uNear + uNearFade, db) * exp(-db / uFar) * cueB);
  // a quad around the capsule, big enough for the soft profile
  vec2 d = sb - sa;
  float len = length(d);
  vec2 t = len > 1e-4 ? d / len : vec2(1.0, 0.0);
  vec2 n = vec2(-t.y, t.x);
  float R = max(ra, rb) * 1.7 + 1.5;
  vec2 p = (position.x < 0.0 ? sa : sb) + t * position.x * R + n * position.y * R;
  vP = p; vSa = sa; vSb = sb;
  gl_Position = vec4(p / uRes * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = /* glsl */ `
uniform vec3 uTint;
uniform float uAlpha, uDisc;
varying vec2 vP, vSa, vSb, vR, vE, vSharp, vFade;
varying vec3 vColor;
void main() {
  vec2 pa = vP - vSa, ba = vSb - vSa;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  float d = length(pa - ba * h);
  float r = mix(vR.x, vR.y, h);
  // in focus: a hard anti-aliased edge; out of focus: a gaussian; points (uDisc): a hard-edged bokeh disc
  float hard = 1.0 - smoothstep(r - 0.7, r + 0.7, d);
  float soft = exp(-2.3 * d * d / (r * r));
  float disc = 1.0 - smoothstep(r * 0.82, r * 1.02, d);
  float prof = mix(mix(soft, hard, mix(vSharp.x, vSharp.y, h)), disc, uDisc);
  gl_FragColor = vec4(uTint * vColor * prof * mix(vE.x, vE.y, h) * mix(vFade.x, vFade.y, h) * uAlpha, 1.0);
}`;

export class DofLines {
  readonly mesh: THREE.Mesh;
  readonly mat: THREE.ShaderMaterial;

  /** `energy`: how fast a line dims as it blurs (1 = keeps its total light, lower = brighter blur). `disc`: bokeh points. */
  constructor(segs: readonly DofSeg[], o: { energy?: number; disc?: boolean } = {}) {
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uHead: { value: 1e9 }, uTail: { value: -1e9 }, uRot: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) },
        uNear: { value: 0.12 }, uNearFade: { value: 2.4 }, uFocus: { value: 30 }, uCoc: { value: 30 }, uCocMax: { value: 45 },
        uMinW: { value: 0.8 }, uFar: { value: 400 }, uEnergyPow: { value: o.energy ?? 0.75 }, uDepthCue: { value: new THREE.Vector3(0, 1, 1) },
        uTint: { value: new THREE.Vector3(1, 1, 1) }, uAlpha: { value: 1 }, uDisc: { value: o.disc ? 1 : 0 },
      },
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const n = segs.length, A = new Float32Array(n * 3), B = new Float32Array(n * 3), L = new Float32Array(n * 2), Wd = new Float32Array(n), C = new Float32Array(n * 3);
    segs.forEach((s, i) => {
      A.set(s.a, i * 3); B.set(s.b, i * 3); L[i * 2] = s.la ?? 0; L[i * 2 + 1] = s.lb ?? 0; Wd[i] = s.w; C.set(s.c, i * 3);
    });
    g.setAttribute('iA', new THREE.InstancedBufferAttribute(A, 3));
    g.setAttribute('iB', new THREE.InstancedBufferAttribute(B, 3));
    g.setAttribute('iAlong', new THREE.InstancedBufferAttribute(L, 2));
    g.setAttribute('iWidth', new THREE.InstancedBufferAttribute(Wd, 1));
    g.setAttribute('iColor', new THREE.InstancedBufferAttribute(C, 3));
    g.instanceCount = n;
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
  }

  /** Set the look for this render into `out` (call every render(), before renderer.render). */
  set(out: THREE.WebGLRenderTarget, l: DofLook) {
    const u = this.mat.uniforms, s = rtScale(out);
    (u.uRes!.value as THREE.Vector2).set(out.width, out.height);
    u.uFocus!.value = l.focus;
    u.uCoc!.value = (l.coc ?? 30) * s;
    u.uCocMax!.value = (l.cocMax ?? 45) * s;
    u.uMinW!.value = (l.minWidth ?? 0.8) * s;
    u.uNear!.value = l.near ?? 0.12;
    u.uNearFade!.value = l.nearFade ?? 2.4;
    u.uFar!.value = l.far ?? 400;
    (u.uDepthCue!.value as THREE.Vector3).set(...(l.depthCue ?? [0, 1, 1]));
    u.uHead!.value = l.head ?? 1e9;
    u.uTail!.value = l.tail ?? -1e9;
    u.uRot!.value = l.spinX ?? 0;
    (u.uTint!.value as THREE.Vector3).set(...(l.tint ?? [1, 1, 1]));
    u.uAlpha!.value = l.alpha ?? 1;
    this.mesh.visible = (l.alpha ?? 1) > 0;
  }

  dispose() { this.mesh.geometry.dispose(); this.mat.dispose(); }
}

/** A polyline as segments, drawn on along x (la / lb = the points' x): head = x the pen has reached. */
export function polyline(pts: readonly V3[], w: number, c: V3): DofSeg[] {
  const out: DofSeg[] = [];
  for (let i = 0; i < pts.length - 1; i++) out.push({ a: pts[i]!, b: pts[i + 1]!, la: pts[i]![0], lb: pts[i + 1]![0], w, c });
  return out;
}
