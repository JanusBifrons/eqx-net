/**
 * Ships a cruise missile routes round (plan ordnance 4b step 3, owner
 * 2026-12-02: "attempt to avoid friendlies but be bad at it ... avoid
 * capitals"). Part of `MissileRouter`: at each of its once-a-second checks the
 * router `gather`s the ships that count as obstacles for THIS missile, then
 * asks `lineStop` (same shape as the warp route check's) for the first one on
 * each line it tests.
 *
 * An obstacle is a live ship hull that is NOT the missile's target and NOT its
 * owner (the launcher sits right behind it at launch), and is either
 *  - capital-class (`isCapitalKindId`), either side, or
 *  - not hostile to the missile's owner by the hostility rule the missile
 *    captured at launch (`isHostile`, the same one it homes with): its own
 *    side's hulls of any size (and neutrals).
 * A small hostile hull that is not the target is not avoided.
 *
 * Shape: the ship's hit bound circle (`shipHitBound`: contains hull and
 * shield) at its pose at check time; a ship whose circle already holds the
 * missile is skipped (it can't be steered round). No velocity lead: a ship
 * crossing late still gets hit (deliberately imperfect).
 *
 * Sources are the ones `MissileSimulation`'s sweep reads: the swarm registry's
 * kind-1 ships (`shipKind`), the pilots' active ships (`shipPoseCache`) and
 * the lingering hulls. Cost: one registry walk per check (the sweep walks it
 * every tick per missile), then each line test scans only the gathered
 * obstacles. Counts: `checks`, `ships` (hulls examined), `obstacles`
 * (gathered). Allocation-free after warm-up (#14): flat arrays, doubling.
 */
import { isCapitalKindId } from '../../core/combat/capitalHits.js';
import { shipHitBound } from '../../core/combat/shipHitShape.js';
import type { WarpLineStop } from '../../core/nav/warpLineStop.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';

/** Where the ships are: a subset of `MissileSimulationDeps` (structural). */
export interface MissileShipSource {
  sabF32: Float32Array;
  playerToSlot: Iterable<[string, number]>;
  getActiveShip: (playerId: string) => { kind: string; alive: boolean; isActive: boolean; travelling?: boolean } | undefined;
  shipPoseCache: ReadonlyMap<string, { x: number; y: number }>;
  lingeringSlots: ReadonlyMap<string, number>;
  lingeringPoseCache: ReadonlyMap<string, { x: number; y: number }>;
  lingeringShip?: (shipInstanceId: string) => { kind: string } | undefined;
  swarmRegistry: { all(): Iterable<{ id: string; slot: number; kind: number; shipKind?: string | null }> };
}

/** The missile fields the gather reads (a `MissileRecord`). */
export interface ShipAvoidingMissile {
  readonly x: number;
  readonly y: number;
  readonly ownerId: string;
  readonly lockedTargetId: string | null;
  readonly isHostile: ((id: string) => boolean) | null;
}

export class MissileShipObstacles {
  /** Running counts (never reset; read deltas). */
  checks = 0;
  /** Ship hulls examined by `gather`. */
  ships = 0;
  /** Hulls kept as obstacles by `gather`. */
  obstacles = 0;
  /** Obstacles in the current gather. */
  count = 0;
  private xs = new Float64Array(16);
  private ys = new Float64Array(16);
  private rs = new Float64Array(16);

  /** Collect missile `m`'s obstacle ships at their current poses. */
  gather(src: MissileShipSource, m: ShipAvoidingMissile): void {
    this.checks++;
    this.count = 0;
    const f = src.sabF32;
    for (const rec of src.swarmRegistry.all()) {
      if (rec.kind !== 1 || !rec.shipKind) continue;
      const b = slotBase(rec.slot);
      this.consider(m, rec.id, rec.shipKind, f[b + SLOT_X_OFF]!, f[b + SLOT_Y_OFF]!);
    }
    for (const [pid] of src.playerToSlot) {
      const ship = src.getActiveShip(pid);
      if (!ship || !ship.alive || !ship.isActive || ship.travelling === true) continue;
      const pose = src.shipPoseCache.get(pid);
      if (pose) this.consider(m, pid, ship.kind, pose.x, pose.y);
    }
    for (const [sid] of src.lingeringSlots) {
      const pose = src.lingeringPoseCache.get(sid);
      if (pose) this.consider(m, sid, src.lingeringShip?.(sid)?.kind ?? null, pose.x, pose.y);
    }
    this.obstacles += this.count;
  }

  private consider(m: ShipAvoidingMissile, id: string, kind: string | null, x: number, y: number): void {
    this.ships++;
    if (id === m.ownerId || id === m.lockedTargetId) return;
    if (!isCapitalKindId(kind) && (m.isHostile === null || m.isHostile(id))) return;
    const r = shipHitBound(kind);
    const dx = x - m.x, dy = y - m.y;
    if (dx * dx + dy * dy <= r * r) return; // already inside it: nothing to steer round
    const i = this.count++;
    if (i >= this.xs.length) this.grow();
    this.xs[i] = x; this.ys[i] = y; this.rs[i] = r;
  }

  /** The first gathered obstacle on the segment (fx, fy) → (tx, ty), margin 0:
   *  the `WarpLineStop` contract (`shortBy` = distance left to the target). */
  lineStop(fx: number, fy: number, tx: number, ty: number, out: WarpLineStop): WarpLineStop {
    out.x = tx; out.y = ty; out.blocked = false; out.shortBy = 0;
    const sx = tx - fx, sy = ty - fy, len = Math.sqrt(sx * sx + sy * sy);
    if (!(len > 0)) return out;
    const ux = sx / len, uy = sy / len;
    let best = len;
    for (let i = 0; i < this.count; i++) {
      const ox = this.xs[i]! - fx, oy = this.ys[i]! - fy, r = this.rs[i]!;
      const along = ox * ux + oy * uy;
      if (along + r < 0 || along - r > best) continue;
      const perp2 = ox * ox + oy * oy - along * along;
      if (perp2 >= r * r) continue;
      const t = along - Math.sqrt(r * r - perp2);
      if (t >= 0 && t < best) best = t; // t < 0: the start is inside (a waypoint leg); skip
    }
    if (best < len) { out.x = fx + ux * best; out.y = fy + uy * best; out.blocked = true; out.shortBy = len - best; }
    return out;
  }

  // TODO: alloc-debt — amortised doubling past the obstacle high-water mark.
  private grow(): void {
    const n = this.xs.length * 2;
    const x = new Float64Array(n); x.set(this.xs); this.xs = x;
    const y = new Float64Array(n); y.set(this.ys); this.ys = y;
    const r = new Float64Array(n); r.set(this.rs); this.rs = r;
  }
}
