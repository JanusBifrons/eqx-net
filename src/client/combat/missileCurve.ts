/**
 * Missile dead reckoning along the homing curve, with the boost ramp: split
 * out of `MissileMirror` (its god-file extension point). Pure, alloc-free (#14):
 * writes one shared scratch.
 */
import { missileMeanSpeedOver, type MissileSpeedSpec } from '../../core/combat/missileFlight.js';

/** Reused scratch for the curve dead-reckon result (alloc-free per call — the
 *  one-pose-per-frame call shape, mutated in place then read by the caller). */
const _curveOut = { x: 0, y: 0, angle: 0 };

/**
 * Dead-reckon a missile pose forward by `dtSec` from an authoritative ring
 * sample, following the HOMING CURVE (WS-C #5). Missiles steer, so a straight
 * `pos += v·dt` flies off the server's arc and snaps on the next snapshot.
 * Here we integrate `angle += angvel·dt` and recompute position from the curved
 * heading:
 *
 *   - `angvel ≈ 0`  → linear: `pos += v·dt` (the legacy straight path).
 *   - `angvel ≠ 0`  → exact constant-turn circular arc closed form
 *     `pos += (s/ω)·(dir(angle+ω·dt) − dir(angle))`, where `s` is the speed
 *     |v| and `dir(θ) = (−sinθ, cosθ)` (Pixi-up, matching MissileSimulation).
 *
 * Writes the result into the shared `_curveOut` scratch and returns it. Used for
 * BOTH extrapolation past the newest sample AND interpolation forward from the
 * older bracket sample (the constant-turn arc reconstructs the inter-snapshot
 * path the server integrated, within sub-unit Euler error).
 */
export const ANGVEL_EPS = 1e-4; // below this, treat as straight (avoid s/ω blow-up)
export function curveDeadReckon(
  x: number, y: number, vx: number, vy: number, angle: number, angvel: number, dtSec: number,
  spec: MissileSpeedSpec,
): { x: number; y: number; angle: number } {
  // Boost: fly the mean speed of the server's ramp (#15); k = 1 with no boost.
  const s0 = Math.hypot(vx, vy), k = s0 > 1e-6 ? missileMeanSpeedOver(spec, s0, dtSec) / s0 : 1;
  vx *= k; vy *= k;
  const newAngle = angle + angvel * dtSec;
  if (Math.abs(angvel) < ANGVEL_EPS) {
    _curveOut.x = x + vx * dtSec;
    _curveOut.y = y + vy * dtSec;
    _curveOut.angle = newAngle;
    return _curveOut;
  }
  const speed = Math.hypot(vx, vy);
  const r = speed / angvel; // signed turn radius factor
  // dir(θ) = (−sinθ, cosθ). ∫ over [angle, newAngle] gives the arc displacement.
  _curveOut.x = x + r * (Math.cos(newAngle) - Math.cos(angle));
  _curveOut.y = y + r * (Math.sin(newAngle) - Math.sin(angle));
  _curveOut.angle = newAngle;
  return _curveOut;
}
