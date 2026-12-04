/**
 * Sensors S11b: no placing buildings into fog. ONE rule for the server's
 * placement check and the client's placing ghost (#15).
 *
 * With the room's sensors switch on, a PLAYER's structure may be placed only
 * if its placement point (the footprint centre) is inside one of the placer's
 * EYE circles: their own ships (active or parked, not on a warp run) and
 * their own BUILT structures, at the eye ranges the sensor picture uses
 * (`shipSenses` / `structureSenses`). Each side lists its own eyes into an
 * {@link EyeCircles} (server: `SensorSubsystem.listOwnerEyes`; client:
 * `sensorShotFog.placementSightFor`) and hands it to `placementRejection`.
 *
 * First foothold: a placer with NO eyes at all in the sector (no live hull,
 * no built structure) may still place a kind that lands built (the Capital,
 * `constructionCost` 0): it is the eye the rest of the base needs. Anything
 * else with no eyes is out of sight.
 *
 * Switch off: no sight is passed (null) and the rule never runs.
 * Allocation-free once warm (#14): one grow-only typed array per list.
 */
import { getStructureKind, isStructureKindId } from '../../shared-types/structureKinds.js';
import { eyeRangeFor } from '../../shared-types/sensors/sensorRanges.js';
import type { ZoomKind } from '../../shared-types/shipScale/tuning.js';
import { spanAddCircle, spanBegin, spanEnd, type SightSpan } from './sightSpan.js';

/** What the placement rule reads: how many eyes, and whether a point is inside one. */
export interface PlacementSight {
  readonly count: number;
  covers(x: number, y: number): boolean;
}

/** A list of eye circles: (x, y, range²) triples. Reuse one instance. */
export class EyeCircles implements PlacementSight {
  private xyr = new Float64Array(3 * 16);
  count = 0;

  reset(): void {
    this.count = 0;
  }

  add(x: number, y: number, range: number): void {
    const i = this.count * 3;
    if (i + 3 > this.xyr.length) {
      const g = new Float64Array(this.xyr.length * 2); // grows past the high-water mark only
      g.set(this.xyr);
      this.xyr = g;
    }
    this.xyr[i] = x; this.xyr[i + 1] = y; this.xyr[i + 2] = range * range;
    this.count++;
  }

  /** Inside (or on) any eye circle. */
  covers(x: number, y: number): boolean {
    const e = this.xyr;
    for (let i = 0, n = this.count * 3; i < n; i += 3) {
      const dx = x - e[i]!, dy = y - e[i + 1]!;
      if (dx * dx + dy * dy <= e[i + 2]!) return true;
    }
    return false;
  }

  /** Shots from the dark D: the part of the segment (x0, y0) → (x1, y1)
   *  inside these eyes (`sightSpan.ts`, one quadratic per eye), into `out`;
   *  false when none is. */
  clipSegment(x0: number, y0: number, x1: number, y1: number, out: SightSpan): boolean {
    const e = this.xyr, dx = x1 - x0, dy = y1 - y0;
    spanBegin(out);
    for (let i = 0, n = this.count * 3; i < n; i += 3) spanAddCircle(out, x0, y0, dx, dy, e[i]!, e[i + 1]!, Math.sqrt(e[i + 2]!));
    return spanEnd(out, x0, y0, dx, dy);
  }
}

const zk: ZoomKind = { radius: 0 };

/** A built structure's eye: the hull-floor view of a ship its size
 *  (`structureSenses` reads this, one source). 0 for an unknown kind. */
export function structureEyeRange(kindId: string): number {
  if (!isStructureKindId(kindId)) return 0;
  zk.radius = getStructureKind(kindId).radius;
  return eyeRangeFor(zk);
}

/** Does a kind land BUILT (an eye at once)? The Capital: `constructionCost` 0. */
export function landsAsEye(kindId: string): boolean {
  return isStructureKindId(kindId) && getStructureKind(kindId).constructionCost <= 0;
}

/** Is placing `kindId` at (x, y) refused as out of sight? `sight` null or
 *  undefined (switch off, or a system placement): never. */
export function outOfSight(sight: PlacementSight | null | undefined, kindId: string, x: number, y: number): boolean {
  if (sight == null) return false;
  if (sight.count === 0 && landsAsEye(kindId)) return false; // first foothold
  return !sight.covers(x, y);
}
