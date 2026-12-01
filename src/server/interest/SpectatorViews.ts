/**
 * Where each SPECTATING viewer's camera is (Command view / spectator: no
 * hull of their own to centre on). The client's `view` message names the
 * camera centre and the visible half-extent; the swarm broadcast's existing
 * `interestPointOf` hook (the one warp travel already uses) reads it, so the
 * viewer's detail window (drone HP, charge glow, turret angles...) sits on
 * what they are looking at, grown with the view up to `MAX_VIEW_REACH` cells.
 *
 * Accepted only while the viewer has no active hull (the message handler's
 * gate); forgotten as soon as they fly again (`pointOf` with `spectating`
 * false) or leave (`forget`). At most ONE view per player per server tick is
 * kept; extra ones in the same tick are dropped silently (a flood costs a
 * map lookup each). Alloc-free after a player's first view (#14).
 * See docs/architecture/spectator-and-construction-mode.md.
 */
import { CELL_SIZE } from './SpatialGrid.js';

/** Widest detail window a spectator's view may ask for, in cells each side of
 *  the centre cell (4 ⇒ 9×9 cells). Value + why: server-thresholds.md. */
export const MAX_VIEW_REACH = 4;
/** The view half-extent that already reaches `MAX_VIEW_REACH` through
 *  `SpatialGrid.viewerReachFor`; a wider view is clamped to it. */
export const MAX_VIEW_HALF = (MAX_VIEW_REACH - 1) * CELL_SIZE;

/** A spectator's camera as the interest hook reads it (reused: read at once). */
export interface ViewPoint { x: number; y: number; half: number }

interface ViewEntry { x: number; y: number; half: number; tick: number }

export class SpectatorViews {
  private readonly views = new Map<string, ViewEntry>();
  private readonly out: ViewPoint = { x: 0, y: 0, half: 0 };

  /** Keep `playerId`'s camera view at `tick`. False (dropped) when a view was
   *  already kept this tick. `half` is clamped to `[0, MAX_VIEW_HALF]`. */
  accept(playerId: string, x: number, y: number, half: number, tick: number): boolean {
    const h = half < 0 ? 0 : half > MAX_VIEW_HALF ? MAX_VIEW_HALF : half;
    const v = this.views.get(playerId);
    if (v === undefined) { this.views.set(playerId, { x, y, half: h, tick }); return true; }
    if (v.tick === tick) return false;
    v.x = x; v.y = y; v.half = h; v.tick = tick;
    return true;
  }

  /** The camera view to centre `playerId`'s interest on, or null. A viewer
   *  who is flying again (`spectating` false) has their view forgotten. */
  pointOf(playerId: string, spectating: boolean): ViewPoint | null {
    const v = this.views.get(playerId);
    if (v === undefined) return null;
    if (!spectating) { this.views.delete(playerId); return null; }
    this.out.x = v.x; this.out.y = v.y; this.out.half = v.half;
    return this.out;
  }

  /** The player left the room. */
  forget(playerId: string): void { this.views.delete(playerId); }
}
