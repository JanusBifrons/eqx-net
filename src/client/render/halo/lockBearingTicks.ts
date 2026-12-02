/**
 * Sensors S4: edge-radar BEARING ticks for locks on you by ships your side
 * can't see. The server sends no identity for those, only a quantised
 * bearing (`mirror.localLockedByBearings`, `decodeLockedByBearing`), so each
 * draws as a short threat-red bar on the radar track pointing the way the
 * lock comes from: direction only, no icon, no distance.
 *
 * Per frame (#14): the bars are pooled `Graphics`, built once each and only
 * moved / shown / hidden after that. Guide: docs/architecture/sensors.md.
 */
import { Graphics, type Container } from 'pixi.js';
import { decodeLockedByBearing } from '../../../shared-types/sensors/lockedByBearing.js';
import { THREAT_COLOUR } from '../../hud/groupColours.js';
import type { Camera } from '../worker/Camera';
import { placeOnTrack, resolveBlocked, trackParam, trackPoint, type TrackRect } from './edgeRadar.js';

/** How far out the aim point goes (world u): far past any screen edge. */
const FAR_U = 1e7;

export class LockBearingTicks {
  private readonly pool: Graphics[] = [];
  private shown = 0;
  private readonly pt = { x: 0, y: 0 };
  private readonly pt2 = { x: 0, y: 0 };

  /** Draw one tick per bearing on `track` (clear of the HUD blocks), seen
   *  from the radar reference `(refX, refY)` (game space). Hides the rest. */
  draw(
    bearings: ReadonlyArray<number> | undefined, container: Container, cam: Camera,
    refX: number, refY: number, W: number, H: number, track: TrackRect,
    blocked: Float64Array, blockedCount: number, perimeter: number,
  ): void {
    const n = bearings?.length ?? 0;
    for (let i = 0; i < n; i++) {
      const b = decodeLockedByBearing(bearings![i]!);
      // A far point along the bearing, flipped into Pixi space (#Y-flip).
      cam.toScreenInto(refX + Math.cos(b) * FAR_U, -(refY + Math.sin(b) * FAR_U), this.pt);
      placeOnTrack(this.pt.x, this.pt.y, W, H, track, this.pt2);
      let p = trackParam(this.pt2.x, this.pt2.y, track);
      if (blockedCount > 0) p = resolveBlocked(p, blocked, blockedCount, perimeter);
      trackPoint(p, track, this.pt2);
      let g = this.pool[i];
      if (g === undefined) {
        g = new Graphics();
        // A radial bar along +x (rotated to the bearing): points outward.
        g.moveTo(-6, 0).lineTo(6, 0);
        g.stroke({ color: THREAT_COLOUR, width: 3, alpha: 1 });
        container.addChild(g);
        this.pool.push(g);
      }
      g.x = this.pt2.x; g.y = this.pt2.y;
      g.rotation = Math.atan2(this.pt.y - H * 0.5, this.pt.x - W * 0.5);
      g.visible = true;
    }
    this.hideFrom(n);
  }

  hide(): void { this.hideFrom(0); }

  private hideFrom(n: number): void {
    for (let i = n; i < this.shown; i++) this.pool[i]!.visible = false;
    this.shown = n;
  }

  /** Test-only: the visible ticks' screen positions and rotations. */
  debugTicks(): Array<{ x: number; y: number; rotation: number }> {
    const out: Array<{ x: number; y: number; rotation: number }> = [];
    for (let i = 0; i < this.shown; i++) { const g = this.pool[i]!; out.push({ x: g.x, y: g.y, rotation: g.rotation }); }
    return out;
  }
}
