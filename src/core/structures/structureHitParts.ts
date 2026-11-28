/**
 * A structure's weapon-hit parts (structure shapes S1a): CCW polygons in the
 * KIND frame, hit on the one turned-polygon path every convex target uses
 * (`wreckRayHit` / `wreckSweepHit`, the body's angle applied there). A gate,
 * pad or the Shipyard is its collider parts plus its door leaves
 * (`gateHitParts`); any other kind is its footprint rectangle. Every part is
 * a rectangle today, so hits match the old axis-box path exactly
 * (`structureHitParity.test.ts`).
 */
import { getStructureKind, isStructureKindId, DEFAULT_STRUCTURE_KIND } from '../../shared-types/structureKinds.js';
import type { Vec2 } from '../swarm/asteroidShape.js';
import { doorLeafReach, gateHitParts } from './doorLeafBoxes.js';
import { boxPolygon, gateColliderParts } from './gateGeometry.js';

type Parts = ReadonlyArray<ReadonlyArray<Vec2>>;

/** Frozen footprint rectangle per kind (shared by every record of it). */
const FOOTPRINTS = new Map<string, Parts>();
const BOUNDS = new Map<string, number>();

/** A centred `hw` × `hh` box as one frozen part (a kindless test fixture's
 *  square, integration fixtures). */
export function boxHitParts(hw: number, hh: number): Parts {
  return Object.freeze([Object.freeze(boxPolygon(0, 0, hw, hh).map((v) => Object.freeze(v)))]);
}

/** A kind's footprint box as one frozen, shared part (kind frame). */
export function structureFootprintParts(kind: string | null | undefined): Parts {
  const id = kind != null && isStructureKindId(kind) ? kind : DEFAULT_STRUCTURE_KIND;
  let p = FOOTPRINTS.get(id);
  if (p === undefined) {
    const { w, h } = getStructureKind(id).footprint;
    p = boxHitParts(w / 2, h / 2);
    FOOTPRINTS.set(id, p);
  }
  return p;
}

/**
 * A structure record's hit parts (spawn time). A gate's list is its own (the
 * door leaves are re-posed in place by `writeDoorLeafParts`); a plain kind's
 * is shared and frozen. `mirror`: build mirror (the Shipyard is lopsided).
 */
export function structureHitParts(kind: string | null | undefined, mirror?: boolean): Parts {
  return gateHitParts(kind, mirror) ?? structureFootprintParts(kind);
}

/** Farthest any hit part reaches from the centre, door leaves at either end
 *  of their travel included: the cheap circle gate before the polygon test.
 *  Mirror-free (a mirror flips x, which keeps distances). Cached per kind. */
export function structureHitBound(kind: string | null | undefined): number {
  const key = kind ?? '';
  let r = BOUNDS.get(key);
  if (r === undefined) {
    r = doorLeafReach(kind);
    for (const part of gateColliderParts(kind) ?? structureFootprintParts(kind)) {
      for (const v of part) r = Math.max(r, Math.hypot(v.x, v.y));
    }
    BOUNDS.set(key, r);
  }
  return r;
}
