/**
 * Command-view fleet lock marks (owner decision 2026-11-28): a thin line from
 * each of my AI-flown fleet ships to what it is locking (dashed and fainter)
 * or has locked (solid). Drawn by `FleetOverlay` on its ONE Graphics, in
 * Command view only (Fly view is unchanged: the own-ship lock link there is
 * `AimFeedbackRenderer`'s). Data: the owner-only `fleet_status` stream's
 * slot 14 (`FleetOverlayShip.locks`, pick ids), poses from the mirror.
 * One stroke per style; nothing per ship; alloc-free per frame (#14).
 */
import type { Graphics } from 'pixi.js';
import type { FleetOverlayShip, RenderMirror } from '@core/contracts/IRenderer';
import { OWN_SHIP_COLOUR } from '../../shared-types/settings/radar.js';
import type { ResolvePosFn } from './selectionTargetLine.js';

/** Own-fleet colour (the radar's / far icons' "yours" colour). */
export const LOCK_MARK_COLOUR = OWN_SHIP_COLOUR;
/** Acquiring dash and gap, screen px. */
export const LOCK_DASH_PX = 6;
export const LOCK_GAP_PX = 5;
/** The line stops this far short of both ship centres, screen px. */
export const LOCK_END_TRIM_PX = 10;
/** Draw-cost guard: lock segments (solid lines + dashes) per frame. */
export const MAX_LOCK_SEGMENTS = 256;

const STROKE_LOCKED = { width: 1, color: LOCK_MARK_COLOUR, alpha: 0.55 };
const STROKE_ACQUIRING = { width: 1, color: LOCK_MARK_COLOUR, alpha: 0.3 };

type ProjectFn = (pixiWorldX: number, pixiWorldY: number, out: { x: number; y: number }) => void;

/** Counts from the last {@link drawFleetLockMarks} pass (test / diag hook). */
export interface LockMarkCounts {
  lockedLines: number;
  acquiringLines: number;
  segments: number;
}

const _pos = { x: 0, y: 0 };
const _a = { x: 0, y: 0 };
const _b = { x: 0, y: 0 };

/** Pure: does any ship in the model carry a lock? (Cheap visibility test.) */
export function anyFleetLocks(orders: ReadonlyMap<string, FleetOverlayShip> | null): boolean {
  if (orders === null) return false;
  for (const o of orders.values()) if (o.locks !== undefined && o.locks.length > 0) return true;
  return false;
}

/**
 * Queue and stroke the lock marks of every ship in `orders` (all my fleet
 * ships, selected or not): the solid pass, then the dashed pass. Fills `out`.
 */
export function drawFleetLockMarks(
  g: Graphics, mirror: RenderMirror, orders: ReadonlyMap<string, FleetOverlayShip>,
  resolve: ResolvePosFn, project: ProjectFn, out: LockMarkCounts,
): void {
  out.lockedLines = 0;
  out.acquiringLines = 0;
  out.segments = 0;
  pass(g, mirror, orders, resolve, project, true, out);
  pass(g, mirror, orders, resolve, project, false, out);
}

function pass(
  g: Graphics, mirror: RenderMirror, orders: ReadonlyMap<string, FleetOverlayShip>,
  resolve: ResolvePosFn, project: ProjectFn, locked: boolean, out: LockMarkCounts,
): void {
  const start = out.segments;
  for (const o of orders.values()) {
    const locks = o.locks;
    if (locks === undefined || locks.length === 0 || out.segments >= MAX_LOCK_SEGMENTS) continue;
    if (!resolve(mirror, o.id, _pos)) continue;
    project(_pos.x, -_pos.y, _a);
    const ax = _a.x;
    const ay = _a.y;
    for (let i = 0; i < locks.length && out.segments < MAX_LOCK_SEGMENTS; i++) {
      const l = locks[i]!;
      if (l.locked !== locked || !resolve(mirror, l.targetId, _pos)) continue;
      project(_pos.x, -_pos.y, _b);
      const dx = _b.x - ax;
      const dy = _b.y - ay;
      const len = Math.hypot(dx, dy);
      const span = len - 2 * LOCK_END_TRIM_PX;
      if (span <= 1) continue;
      const ux = dx / len;
      const uy = dy / len;
      const sx = ax + ux * LOCK_END_TRIM_PX;
      const sy = ay + uy * LOCK_END_TRIM_PX;
      if (locked) {
        g.moveTo(sx, sy).lineTo(sx + ux * span, sy + uy * span);
        out.segments++;
        out.lockedLines++;
        continue;
      }
      for (let d = 0; d < span && out.segments < MAX_LOCK_SEGMENTS; d += LOCK_DASH_PX + LOCK_GAP_PX) {
        const e = Math.min(span, d + LOCK_DASH_PX);
        g.moveTo(sx + ux * d, sy + uy * d).lineTo(sx + ux * e, sy + uy * e);
        out.segments++;
      }
      out.acquiringLines++;
    }
  }
  if (out.segments > start) g.stroke(locked ? STROKE_LOCKED : STROKE_ACQUIRING);
}
