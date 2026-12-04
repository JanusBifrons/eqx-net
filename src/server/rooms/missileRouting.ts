/**
 * Cruise missile routing (plan ordnance 4b, owner-approved): at launch, and
 * about once a second of game time after, a missile whose def sets
 * `steersAroundObstacles` checks its line to its target with the warp route
 * check (`WarpRouteCheck.lineStop`: the asteroid field's rock body and every
 * structure) and, when that line is blocked, bends toward a clear waypoint
 * beside the first obstacle. It can't brake, so it can't thread a field:
 * that is intended.
 *
 * Waypoint: from the first blocked point on the line, offsets perpendicular
 * to the line (`ROUTE_OFFSETS`, both sides) are tried smallest first; the
 * first whose two legs (missile → waypoint, waypoint → target) are both clear
 * wins, the side nearer the missile's heading on a tie. None clear: fly
 * straight at the target. A waypoint within `WAYPOINT_REACHED` triggers an
 * immediate recheck.
 *
 * Ships too (step 3, `missileShipObstacles.ts`): capitals that are not the
 * target, and hulls not hostile to the owner (its own side), are gathered at
 * each check and block a line like a rock or a structure; the target and the
 * owner never do, nor a small hostile. Same cadence and slow turn: a ship that
 * crosses between checks still gets hit (deliberately imperfect).
 *
 * State is per pool slot (typed arrays sized once); the tick allocates
 * nothing (invariant #14). Docs: docs/architecture/missile-simulation.md.
 */
import type { MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import { newWarpLineStop, type WarpLineStop } from '../../core/nav/warpLineStop.js';
import { MissileShipObstacles, type MissileShipSource, type ShipAvoidingMissile } from './missileShipObstacles.js';

/** The route query: the first obstacle on a line (margin 0). `WarpRouteCheck`
 *  implements it; unit tests mock it. */
export interface MissileRouteQuery {
  lineStop(fromX: number, fromY: number, toX: number, toY: number, out: WarpLineStop): WarpLineStop;
}

/** `MissileSimulationDeps` extends this: the room wires its `WarpRouteCheck`. */
export interface MissileRouteDeps {
  /** Obstacle line query for `steersAroundObstacles` missiles. Absent ⇒ no routing. */
  routes?: MissileRouteQuery | undefined;
}

/** The missile fields the router reads (a `MissileRecord`). */
export interface RoutedMissile extends ShipAvoidingMissile {
  readonly poolIndex: number;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly ageTicks: number;
  readonly weaponDef: MissileWeaponDef;
}

/** Recheck cadence: once a second of game time (60 ticks). */
export const ROUTE_RECHECK_TICKS = 60;
/** Perpendicular waypoint offsets tried (world u), smallest first. */
export const ROUTE_OFFSETS: readonly number[] = [600, 1200, 2400, 4800, 9600, 19200];
/** A line blocked only this close to the target (world u) counts as clear:
 *  the target's own footprint (a structure) or something hugging it. About a
 *  cruise missile's turn radius (900 u/s / 0.5 rad/s): nothing that close can
 *  be steered round anyway. */
export const ROUTE_TARGET_SLACK = 1500;
/** Within this of its waypoint (world u) the missile rechecks at once. */
export const WAYPOINT_REACHED = 400;

export class MissileRouter {
  private readonly wx: Float64Array;
  private readonly wy: Float64Array;
  private readonly has: Uint8Array;
  private readonly nextAt: Int32Array;
  private readonly stop = newWarpLineStop();
  private readonly shipStop = newWarpLineStop();
  /** The ships the current check routes round (and its candidate counts). */
  readonly ships = new MissileShipObstacles();

  constructor(capacity: number) {
    this.wx = new Float64Array(capacity);
    this.wy = new Float64Array(capacity);
    this.has = new Uint8Array(capacity);
    this.nextAt = new Int32Array(capacity);
  }

  /** The heading (rad, Pixi-up) missile `m` should yaw toward to reach the
   *  target at (tx, ty): straight at it, or at its waypoint when routed. */
  heading(m: RoutedMissile, tx: number, ty: number, d: MissileRouteDeps & Partial<MissileShipSource>): number {
    let ax = tx, ay = ty;
    const q = d.routes;
    if (q !== undefined && m.weaponDef.steersAroundObstacles === true) {
      const i = m.poolIndex;
      if (this.has[i] === 1) {
        const dx = this.wx[i]! - m.x, dy = this.wy[i]! - m.y;
        if (dx * dx + dy * dy <= WAYPOINT_REACHED * WAYPOINT_REACHED) this.nextAt[i] = m.ageTicks;
      }
      if (m.ageTicks === 0 || m.ageTicks >= this.nextAt[i]!) {
        if (d.swarmRegistry !== undefined) this.ships.gather(d as MissileShipSource, m); else this.ships.count = 0;
        this.route(i, m, tx, ty, q);
        this.nextAt[i] = m.ageTicks + ROUTE_RECHECK_TICKS;
      }
      if (this.has[i] === 1) { ax = this.wx[i]!; ay = this.wy[i]!; }
    }
    return Math.atan2(-(ax - m.x), ay - m.y);
  }

  /** Recompute slot `i`'s waypoint from the missile's current position. */
  private route(i: number, m: RoutedMissile, tx: number, ty: number, q: MissileRouteQuery): void {
    this.has[i] = 0;
    const s = this.lineStop(q, m.x, m.y, tx, ty);
    if (!s.blocked || s.shortBy <= ROUTE_TARGET_SLACK) return;
    const hx = s.x, hy = s.y;
    const dx = tx - m.x, dy = ty - m.y, len = Math.sqrt(dx * dx + dy * dy);
    if (len <= 0) return;
    const nx = -dy / len, ny = dx / len;
    const fx = -Math.sin(m.angle), fy = Math.cos(m.angle);
    for (let k = 0; k < ROUTE_OFFSETS.length; k++) {
      const off = ROUTE_OFFSETS[k]!;
      let found = false, bestX = 0, bestY = 0, bestDot = -Infinity;
      for (let side = 1; side >= -1; side -= 2) {
        const px = hx + nx * off * side, py = hy + ny * off * side;
        if (!this.clear(q, m.x, m.y, px, py, 0) || !this.clear(q, px, py, tx, ty, ROUTE_TARGET_SLACK)) continue;
        const vx = px - m.x, vy = py - m.y, vl = Math.sqrt(vx * vx + vy * vy);
        const dot = vl > 0 ? (vx * fx + vy * fy) / vl : 1;
        if (dot > bestDot) { bestDot = dot; bestX = px; bestY = py; found = true; }
      }
      if (found) { this.wx[i] = bestX; this.wy[i] = bestY; this.has[i] = 1; return; }
    }
  }

  private clear(q: MissileRouteQuery, ax: number, ay: number, bx: number, by: number, slack: number): boolean {
    const s = this.lineStop(q, ax, ay, bx, by);
    return !s.blocked || s.shortBy <= slack;
  }

  /** The nearer of the terrain stop and the gathered ships' stop. */
  private lineStop(q: MissileRouteQuery, ax: number, ay: number, bx: number, by: number): WarpLineStop {
    const s = q.lineStop(ax, ay, bx, by, this.stop);
    if (this.ships.count === 0) return s;
    const v = this.ships.lineStop(ax, ay, bx, by, this.shipStop);
    return v.blocked && (!s.blocked || v.shortBy > s.shortBy) ? v : s;
  }
}
