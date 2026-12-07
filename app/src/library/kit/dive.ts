// A dive onto a line, then a rush along it that keeps speeding up (俯冲贴轨、一路加速). For a line, rail or helix
// lying along +X: a long-lens side view from distance `dist0` (the line flat across the frame), a turn that yaws the
// camera 90° to look down the line while it drops to `dist1` beside it and rolls 90° (the line's peaks become walls),
// then a run along X whose speed grows exponentially — the push never settles into a constant speed.
// Positions are integrated from a velocity curve once, into a table; every lookup is a pure function of time, so
// sub-frames (motion blur) and seeks give the same answer.
//   const along = integrate((t) => lerp(follow(t), rush(1.6, 0.8, 3.6)(t), smoothstep(2.6, 3.8, t)), 0, 6.2);
//   aimDive(cam, along(t), divePose(turn(t)), { roll: -0.004 * t, shake: rushShake });
import * as THREE from 'three';
import { lerp } from '../../engine/util';

/**
 * Integrate a velocity curve (units per second) from t0 to t1 into a position function. `step` is the table spacing
 * (seconds); outside [t0, t1] the position is held. `x0` = the position at t0.
 */
export function integrate(vel: (t: number) => number, t0: number, t1: number, o: { step?: number; x0?: number } = {}): (t: number) => number {
  const step = o.step ?? 1 / 480, n = Math.max(1, Math.ceil((t1 - t0) / step));
  const xs = new Float64Array(n + 1);
  xs[0] = o.x0 ?? 0;
  for (let i = 1; i <= n; i++) xs[i] = xs[i - 1]! + vel(t0 + (i - 0.5) * step) * step;   // midpoint rule
  return (t: number) => {
    const u = Math.min(n, Math.max(0, (t - t0) / step)), i = Math.min(n - 1, Math.floor(u));
    return lerp(xs[i]!, xs[i + 1]!, u - i);
  };
}

/** Exponential speed: v0 at t0, growing by e^growth every second. */
export const rush = (v0: number, growth: number, t0: number) => (t: number) => v0 * Math.exp(growth * (t - t0));

export interface DiveOpts {
  /** Camera distance from the line at the start (side view) and the end (beside it). Default 30.4, 1.65. */
  dist0?: number;
  dist1?: number;
  /** Vertical field of view (degrees) at the start and the end. Default 25, 96. */
  fov0?: number;
  fov1?: number;
  /** The drop leads the turn: distance follows p^lead (< 1 = earlier). Default 0.85. */
  lead?: number;
  /** FOV follows p^fovPow (> 1 = widens late, so the frame never shrinks first). Default 2.2. */
  fovPow?: number;
  /** Roll at the end (radians) and how late it comes (p^rollPow). Default −π/2, 1.2. */
  roll?: number;
  rollPow?: number;
}

export interface DivePose { dist: number; yaw: number; roll: number; fov: number; focus: number }

/** The pose at turn progress p (0 = side view, 1 = looking down the line). Distance moves on a log scale. */
export function divePose(p: number, o: DiveOpts = {}): DivePose {
  const d0 = o.dist0 ?? 30.4, d1 = o.dist1 ?? 1.65;
  const dist = Math.exp(lerp(Math.log(d0), Math.log(d1), p ** (o.lead ?? 0.85)));
  return {
    dist,
    yaw: p * (Math.PI / 2),
    roll: (o.roll ?? -Math.PI / 2) * p ** (o.rollPow ?? 1.2),
    fov: lerp(o.fov0 ?? 25, o.fov1 ?? 96, p ** (o.fovPow ?? 2.2)),
    focus: lerp(dist, 5, p),
  };
}

const Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1), qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), qc = new THREE.Quaternion(), eu = new THREE.Euler();

/**
 * Place `cam` at `along` on X, `pose.dist` off the line on +Z (and `lift` above it), turned by the pose.
 * `roll`: extra roll added to the pose's (radians). `shake`: amplitude (radians) of a smooth two-axis jitter keyed by `t`.
 */
export function aimDive(cam: THREE.PerspectiveCamera, along: number, pose: DivePose, o: { roll?: number; lift?: number; shake?: number; t?: number } = {}) {
  qa.setFromAxisAngle(Y, -pose.yaw);
  qb.setFromAxisAngle(Z, pose.roll + (o.roll ?? 0));
  cam.quaternion.copy(qa).multiply(qb);
  const j = o.shake ?? 0, t = o.t ?? 0;
  if (j > 0) {
    eu.set(j * (Math.sin(t * 64.8) * 0.6 + Math.sin(t * 146.4) * 0.4), j * (Math.cos(t * 79.2) * 0.6 + Math.sin(t * 189.6) * 0.4), 0);
    cam.quaternion.multiply(qc.setFromEuler(eu));
  }
  cam.position.set(along, o.lift ?? 0, pose.dist);
  cam.fov = pose.fov;
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
}
