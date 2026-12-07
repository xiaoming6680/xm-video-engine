// Smoke by view direction (视线烟雾): a dark, heavily out-of-focus backdrop for a 3D camera — fbm noise looked up by
// the direction of each pixel's ray, so when the camera turns the smoke turns with the world (no parallax, like a sky)
// while it stays a soft photographic blur. Three looks blended by two amounts, plus a flash:
//   fog 0     near-black grey with faint smudges (a quiet side view)
//   fog 1     dark maroon with large soft purple blocks, near-black holes, a diagonal dark band and a faint ring
//             (the band and ring sit near the −Z side view; they are part of this backdrop's original composition)
//   tunnel 1  looking down `axis`: a dark hole at the vanishing point, red haze and lobes of red light around it
//   flash     red rays bursting from the vanishing point (one or two frames before a cut to black)
// Values are linear HDR and very dark (0.01–0.03): lines and points drawn over it carry the light; raise them with the
// post's exposure, not here.
//   smoke.render(renderer, out, cam, { fog: 1, tunnel: dive, flash, time: f.lt });   // fills `out` (draw it first)
import * as THREE from 'three';
import { FSPass } from '../../engine/gl';

export interface SmokeLook {
  fog?: number;
  tunnel?: number;
  flash?: number;
  /** Seconds: the smoke drifts very slowly with it. */
  time?: number;
  /** The tunnel's axis (world direction the camera rushes along). Default +X. */
  axis?: [number, number, number];
}

const FRAG = /* glsl */ `
uniform mat4 uInvProj, uCamWorld;
uniform float uFog, uTunnel, uFlash, uTime;
uniform vec3 uAxis, uUp, uSide;
float smHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float smNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(smHash(i), smHash(i + vec3(1, 0, 0)), f.x), mix(smHash(i + vec3(0, 1, 0)), smHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(smHash(i + vec3(0, 0, 1)), smHash(i + vec3(1, 0, 1)), f.x), mix(smHash(i + vec3(0, 1, 1)), smHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float smFbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 6; i++) { s += a * smNoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }

void main() {
  vec4 v = uInvProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 dir = normalize(mat3(uCamWorld) * normalize(v.xyz / v.w));

  vec3 q = dir * 1.9 + vec3(0.0, uTime * 0.096, uTime * 0.072);
  float w = smFbm(q * 1.4 + 4.0);
  float n = smFbm(q + 1.6 * vec3(w, smFbm(q + 3.1), w));
  float smoke = smoothstep(0.36, 0.74, n);
  float shade = smoothstep(0.22, 0.72, smFbm(q * 0.6 + 7.0));
  float grit = smFbm(q * 9.0 + 2.0);
  // a photo blurred far out of focus: low-frequency warped noise through a threshold gives soft-edged but solid blocks
  float big = smFbm(dir * 0.85 + vec3(2.0, 0.0, 5.0) + 0.7 * vec3(w, n, w) + vec3(uTime * 0.048));
  float blobs = smoothstep(0.44, 0.6, big), holes = smoothstep(0.5, 0.36, big);
  float band = exp(-pow((dot(dir, normalize(vec3(0.42, 0.78, 0.46))) + 0.05) / 0.11, 2.0));
  float ring = exp(-pow((acos(clamp(dot(dir, normalize(vec3(0.12, -0.18, -1.0))), -1.0, 1.0)) - 0.36) / 0.035, 2.0));

  vec3 grey = vec3(0.0090, 0.0096, 0.0112) * (0.88 + 0.24 * smoke + 0.12 * (grit - 0.5)) * (1.0 - 0.18 * holes);
  vec3 red = mix(vec3(0.030, 0.0085, 0.0105) * (0.65 + 0.6 * shade), vec3(0.0115, 0.0095, 0.0140), blobs * 0.8);
  red = mix(red, vec3(0.0060, 0.0040, 0.0048), holes * 0.75);
  red *= 1.0 - 0.6 * band;
  red += ring * vec3(0.010, 0.0035, 0.0055);
  red = mix(red, red * (0.75 + 0.5 * smoke), 0.5);
  red *= 0.84 + 0.32 * grit;
  vec3 col = mix(grey, red, uFog);

  // down the tunnel: a dark hole at the vanishing point, red haze and lobes of light around it
  float ax = max(dot(dir, uAxis), 0.0);
  float ang = atan(dot(dir, uSide), dot(dir, uUp));
  float lobes = 0.5 + 0.5 * smoothstep(0.3, 0.8, smNoise(vec3(ang * 2.2, uTime * 0.48, 4.0)));
  vec3 tunnel = vec3(0.030, 0.0068, 0.0074) * (0.4 + 0.9 * pow(1.0 - pow(ax, 12.0), 1.6) * lobes) * (0.6 + 0.8 * n) * (0.85 + 0.3 * grit);
  col = mix(col, tunnel, uTunnel);

  // the flash: rays of red light bursting from the vanishing point
  float rays = 0.35 + 0.65 * smoothstep(0.35, 0.9, smNoise(vec3(ang * 7.0, uTime * 7.2, 1.0)));
  col += uFlash * (vec3(1.1, 0.025, 0.03) * ax * ax * rays + vec3(0.16, 0.006, 0.008));
  fragColor = vec4(col, 1.0);
}`;

export class ViewSmoke {
  readonly pass = new FSPass(FRAG, {
    uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
    uFog: { value: 0 }, uTunnel: { value: 0 }, uFlash: { value: 0 }, uTime: { value: 0 },
    uAxis: { value: new THREE.Vector3(1, 0, 0) }, uUp: { value: new THREE.Vector3(0, 1, 0) }, uSide: { value: new THREE.Vector3(0, 0, 1) },
  });
  private a = new THREE.Vector3();

  /** Fill `out` with the backdrop seen through `cam` (its matrices must be up to date). */
  render(renderer: THREE.WebGLRenderer, out: THREE.WebGLRenderTarget, cam: THREE.PerspectiveCamera, l: SmokeLook = {}) {
    const u = this.pass.u;
    (u.uInvProj!.value as THREE.Matrix4).copy(cam.projectionMatrixInverse);
    (u.uCamWorld!.value as THREE.Matrix4).copy(cam.matrixWorld);
    u.uFog!.value = l.fog ?? 0;
    u.uTunnel!.value = l.tunnel ?? 0;
    u.uFlash!.value = l.flash ?? 0;
    u.uTime!.value = l.time ?? 0;
    // an orthonormal frame around the axis, for the angle round it
    const ax = this.a.set(...(l.axis ?? [1, 0, 0])).normalize();
    (u.uAxis!.value as THREE.Vector3).copy(ax);
    const up = (u.uUp!.value as THREE.Vector3).set(0, 1, 0);
    if (Math.abs(ax.y) > 0.9) up.set(1, 0, 0);
    up.addScaledVector(ax, -up.dot(ax)).normalize();
    (u.uSide!.value as THREE.Vector3).crossVectors(ax, up);
    this.pass.render(renderer, out);
  }
}
