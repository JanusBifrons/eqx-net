/**
 * A structure's weapon-hit parts (structure shapes S1a): CCW polygons in the
 * KIND frame, hit on the one turned-polygon path every convex target uses
 * (`wreckRayHit` / `wreckSweepHit`, the body's angle applied there). A gate,
 * pad or the Shipyard is its collider parts plus its door leaves
 * (`gateHitParts`); any other kind is its `structureParts` (S2b: its true
 * outline, or its option-B parts once live), each split convex at load. The
 * outline sits inside the old footprint box, so a plain kind can only lose
 * hits the box gave, never gain one (`structureHitParity.test.ts`). A live
 * B kind's physics collider is its parts too (`structureColliderPolygons`, S8b).
 */
import { isStructureKindId, DEFAULT_STRUCTURE_KIND, structureFootprintHalf, structureParts } from '../../shared-types/structureKinds.js';
import { convexParts } from '../geometry/shipHullDecomp.js';
import type { Vec2 } from '../swarm/asteroidShape.js';
import { doorLeafReach, gateHitParts } from './doorLeafBoxes.js';
import { boxPolygon, gateColliderParts, gateColliderPolygons } from './gateGeometry.js';
import { STRUCTURE_B_SHAPES_LIVE, structureBApron } from '../../shared-types/structureKinds/outline.js';

type Parts = ReadonlyArray<ReadonlyArray<Vec2>>;

/** Frozen footprint rectangle per kind (shared by every record of it). */
const FOOTPRINTS = new Map<string, Parts>();
/** Frozen convex `structureParts` per plain kind (shared by every record). */
const SHAPES = new Map<string, Parts>();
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
    const { hw, hh } = structureFootprintHalf(id);
    p = boxHitParts(hw, hh);
    FOOTPRINTS.set(id, p);
  }
  return p;
}

function isConvexCcw(p: ReadonlyArray<Vec2>): boolean {
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!, b = p[(i + 1) % p.length]!, c = p[(i + 2) % p.length]!;
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) < -1e-9) return false;
  }
  return true;
}

/** A plain kind's `structureParts`, each split into convex CCW pieces, as one
 *  frozen shared list (kind frame). Built once per kind, never per shot. */
export function structureShapeParts(kind: string | null | undefined): Parts {
  const id = kind != null && isStructureKindId(kind) ? kind : DEFAULT_STRUCTURE_KIND;
  let p = SHAPES.get(id);
  if (p === undefined) {
    const out: ReadonlyArray<Vec2>[] = [];
    for (const part of structureParts(id)) {
      const pieces = isConvexCcw(part) ? [part] : convexParts(part);
      if (pieces === null) throw new Error(`structureShapeParts: ${id} part will not split convex`);
      for (const q of pieces) out.push(Object.freeze(q.map((v) => Object.freeze({ x: v.x, y: v.y }))));
    }
    p = Object.freeze(out);
    SHAPES.set(id, p);
  }
  return p;
}

/**
 * A structure record's hit parts (spawn time). A gate's list is its own (the
 * door leaves are re-posed in place by `writeDoorLeafParts`); a plain kind's
 * is shared and frozen. `mirror`: build mirror (the Shipyard is lopsided).
 */
export function structureHitParts(kind: string | null | undefined, mirror?: boolean): Parts {
  return gateHitParts(kind, mirror) ?? structureShapeParts(kind);
}

/** Farthest any hit part reaches from the centre, door leaves at either end
 *  of their travel included: the cheap circle gate before the polygon test.
 *  Mirror-free (a mirror flips x, which keeps distances). Cached per kind. */
export function structureHitBound(kind: string | null | undefined): number {
  const key = kind ?? '';
  let r = BOUNDS.get(key);
  if (r === undefined) {
    r = doorLeafReach(kind);
    for (const part of gateColliderParts(kind) ?? structureShapeParts(kind)) {
      for (const v of part) r = Math.max(r, Math.hypot(v.x, v.y));
    }
    BOUNDS.set(key, r);
  }
  return r;
}

/**
 * A structure's physics collider parts as fresh, mutable convex CCW polygons
 * (kind frame), or null for a kind whose collider is its one convex hull
 * (`structureHullPoints`). A gate is its posts (`gateColliderPolygons`); a
 * live option-B kind with an apron (structure shapes S8b: the freight dock)
 * is its B parts, split convex (`structureShapeParts`), so a ship parks on
 * the open apron between the island and the crane pivots. Other live B kinds
 * keep their footprint-box collider for now (a later slice moves them). The ONE source for
 * the server body (`SwarmSpawner.spawnStructure`), the client's predicted
 * body (`structureClientLeaf`) and nav (`RoomNav`): invariant #15. `mirror`
 * flips x (and the winding back to CCW). Spawn time only (allocates).
 */
export function structureColliderPolygons(kind: string | null | undefined, mirror?: boolean): Array<Array<{ x: number; y: number }>> | null {
  const gate = gateColliderPolygons(kind, mirror);
  if (gate !== null) return gate;
  if (kind == null || !isStructureKindId(kind) || !STRUCTURE_B_SHAPES_LIVE.has(kind) || structureBApron(kind) === null) return null;
  const f = mirror === true ? -1 : 1;
  return structureShapeParts(kind).map((p) => {
    const q = p.map((v) => ({ x: f * v.x, y: v.y }));
    return mirror === true ? q.reverse() : q;
  });
}
