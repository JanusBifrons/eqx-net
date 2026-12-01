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
import { isStructureKindId, DEFAULT_STRUCTURE_KIND, STRUCTURE_B_SHAPES, STRUCTURE_B_SHAPES_LIVE, structureFootprintHalf, structureParts } from '../../shared-types/structureKinds.js';
import { convexParts } from '../geometry/shipHullDecomp.js';
import type { Vec2 } from '../swarm/asteroidShape.js';
import { doorLeafReach, gateHitParts } from './doorLeafBoxes.js';
import { boxPolygon, gateColliderParts, gateColliderPolygons } from './gateGeometry.js';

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
 * A structure's PHYSICS collider parts as fresh, mutable convex polygons
 * (kind frame), for the body (server `SwarmSpawner.spawnStructure`, client
 * `structureClientLeaf`) and the nav obstacle, one answer for all three (#15):
 * a gate, pad or the Shipyard is its `gateColliderPolygons`; a kind whose
 * option-B shape is live (`STRUCTURE_B_SHAPES_LIVE`: the Capital's ring
 * fortress, the S8b freight dock) is its convex `structureShapeParts`, so its
 * gates are open and a ship parks on the dock's open apron; null
 * ⇒ the footprint hull (`structureHullPoints`). `mirror` flips local x (the
 * winding kept CCW). Spawn time only, never per tick.
 */
export function structureColliderPolygons(kind: string | null | undefined, mirror?: boolean): Array<Array<{ x: number; y: number }>> | null {
  const gate = gateColliderPolygons(kind, mirror);
  if (gate !== null) return gate;
  if (kind == null || !isStructureKindId(kind) || !STRUCTURE_B_SHAPES_LIVE.has(kind)) return null;
  const f = mirror === true ? -1 : 1;
  return structureShapeParts(kind).map((p) => {
    const q = p.map((v) => ({ x: f * v.x, y: v.y }));
    return mirror === true ? q.reverse() : q;
  });
}

/**
 * A structure record's hit parts (spawn time). A gate's list is its own (the
 * door leaves are re-posed in place by `writeDoorLeafParts`); a plain kind's
 * is shared and frozen. `mirror`: build mirror (the Shipyard is lopsided).
 */
export function structureHitParts(kind: string | null | undefined, mirror?: boolean): Parts {
  return gateHitParts(kind, mirror) ?? structureShapeParts(kind);
}

/** Kinds whose PLACEMENT overlap test is their solid parts plus their zones
 *  (`StructureBShape.zones`), not their footprint box (structure shapes
 *  SCAP): the Capital's ring fortress takes its whole plate (its parts, the
 *  yard and the gate mouths: no building on any of its seven hexes), but its
 *  parts' bounding box pokes far into the neighbouring plates' hexes. Ships
 *  still collide with the solid parts only (`structureColliderPolygons`), so
 *  the gates stay open to fly through. A subset of `STRUCTURE_B_SHAPES_LIVE`;
 *  another live kind joins when its own slice flips it. */
export const STRUCTURE_PLACE_BY_PARTS: ReadonlySet<string> = new Set(['capital', 'freight_terminal']);
const PLACE_PARTS = new Map<string, Parts>();
const PLACE_PARTS_MIRRORED = new Map<string, Parts>();

/** A kind's placement parts (convex CCW, kind frame, `mirror` flipping local
 *  x): its convex solid parts, then its zones (Y-down in the record, so y is
 *  negated), or null when it places by its footprint box. Cached per kind and
 *  mirror, so the per-frame placement ghost allocates nothing (#14). */
export function structurePlacementParts(kind: string | null | undefined, mirror?: boolean): Parts | null {
  if (kind == null || !isStructureKindId(kind) || !STRUCTURE_PLACE_BY_PARTS.has(kind)) return null;
  const cache = mirror === true ? PLACE_PARTS_MIRRORED : PLACE_PARTS;
  let p = cache.get(kind);
  if (p === undefined) {
    const f = mirror === true ? -1 : 1;
    const out: Vec2[][] = (structureColliderPolygons(kind, mirror) ?? []).map((q) => q.map((v) => ({ x: v.x, y: v.y })));
    for (const zone of STRUCTURE_B_SHAPES[kind]?.zones ?? []) {
      const q = zone.map(([x, y]) => ({ x: f * x, y: -y }));
      const pieces = isConvexCcw(q) ? [q] : isConvexCcw(q.slice().reverse()) ? [q.slice().reverse()] : convexParts(q);
      if (pieces === null) throw new Error(`structurePlacementParts: ${kind} zone will not split convex`);
      for (const piece of pieces) out.push(piece.map((v) => ({ x: v.x, y: v.y })));
    }
    p = Object.freeze(out.map((q) => Object.freeze(q.map((v) => Object.freeze(v)))));
    cache.set(kind, p);
  }
  return p;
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
