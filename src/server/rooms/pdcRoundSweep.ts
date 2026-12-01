/**
 * Point-defence rounds vs missiles (plan ordnance 1b). A round of an
 * ordnance-only weapon (`pdc`) meets missiles and nothing else: it flies
 * through ships, structures, rocks and shield walls (too light to harm a
 * hull). `ProjectilePipeline.advance` hands each such round's step here.
 *
 * The test is swept in the MISSILE's frame (both move during the step: the
 * round by its step, the missile by its velocity over the same time), so a
 * fast round can't tunnel past a crossing missile. The earliest missile on the
 * step is hit; the round's own shooter's missiles are never hit. The hit is
 * applied AFTER the `forEachMissileNear` walk returns (`damageMissile`
 * swap-pops the live list, so never inside the visitor). Alloc-free: one
 * pre-bound visitor and scalar scratch (#14).
 */
import type { MissileNearVisitor } from './MissileSimulation.js';
import type { ProjectileRecord } from './ProjectilePipeline.js';

/** What a PDC round needs from the missile owner (`MissileSimulation`). */
export interface PdcMissileTarget {
  forEachMissileNear(x: number, y: number, r: number, visit: MissileNearVisitor): void;
  damageMissile(missileId: number, amount: number): boolean;
}

/** Broadphase headroom for how far a missile can move during one round step
 *  (u/s): well above every missile's top speed. */
const MISSILE_SPEED_PAD = 1_500;

export class PdcRoundSweep {
  /** Diagnostics: rounds that hit a missile / missiles shot down. */
  hits = 0;
  kills = 0;
  private px = 0;
  private py = 0;
  private sx = 0;
  private sy = 0;
  private dt = 0;
  private rr = 0;
  private owner = '';
  private bestT = Infinity;
  private bestId = -1;

  /** `target` is read lazily (the missile simulation is built after the
   *  projectile pipeline in the room). */
  constructor(private readonly target: () => PdcMissileTarget | undefined) {}

  private readonly visit: MissileNearVisitor = (id, x, y, vx, vy, radius, ownerId) => {
    if (ownerId === this.owner) return;
    // Missile frame: the round starts at p0 and moves by d over the step.
    const p0x = this.px - x, p0y = this.py - y;
    const dx = this.sx - vx * this.dt, dy = this.sy - vy * this.dt;
    const r = this.rr + radius;
    const c = p0x * p0x + p0y * p0y - r * r;
    let t: number;
    if (c <= 0) t = 0;
    else {
      const a = dx * dx + dy * dy;
      if (a < 1e-9) return;
      const b = p0x * dx + p0y * dy;
      if (b >= 0) return; // moving apart
      const disc = b * b - a * c;
      if (disc < 0) return;
      t = (-b - Math.sqrt(disc)) / a;
      if (t > 1) return;
    }
    if (t < this.bestT) { this.bestT = t; this.bestId = id; }
  };

  /** Sweep round `proj` over its step (stepX, stepY). True when it hit a
   *  missile (the caller drops the round); the hit missile took the round's
   *  damage through `damageMissile` (at 0 hp it is shot down). */
  sweep(proj: ProjectileRecord, stepX: number, stepY: number): boolean {
    const src = this.target();
    if (src === undefined) return false;
    const stepLen = Math.hypot(stepX, stepY);
    const speed = Math.hypot(proj.vx, proj.vy);
    this.px = proj.x; this.py = proj.y; this.sx = stepX; this.sy = stepY;
    this.dt = speed > 1e-6 ? stepLen / speed : 0;
    this.rr = proj.radius;
    this.owner = proj.ownerId;
    this.bestT = Infinity;
    this.bestId = -1;
    src.forEachMissileNear(proj.x, proj.y, stepLen + this.dt * MISSILE_SPEED_PAD + proj.radius, this.visit);
    if (this.bestId < 0) return false;
    this.hits++;
    if (src.damageMissile(this.bestId, proj.damage)) this.kills++;
    return true;
  }
}
