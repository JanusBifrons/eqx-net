/**
 * Where a brand-new hull appears and parks (moved out of `hullHandOff.ts`,
 * which re-exports it, so pure callers such as the garrison and raid stock
 * don't pull in the room's persistence).
 */
import { getStructureKind, structureLocalToWorld } from '../../../shared-types/structureKinds.js';
import { shipyardBayKeel, shipyardBayOf } from '../../../core/articulation/rigs/heavyIndustry.js';
import { shipyardSlipFits } from '../../../core/structures/gateGeometry.js';

/** A brand-new hull parks this far from the structure it came out of, then is
 *  nudged clear (`landingPoint`). Shared by the Shipyard and `unpack_hull`. */
export const NEW_HULL_PARK_OFFSET = 400;

/**
 * Where a brand-new hull appears and where it parks. Beside its maker
 * (`flyOut` false: it appears at the park point), or (loop 3M) on a
 * Shipyard's keel, nose out of the bow (`flyOut`: it then flies to the park
 * point on an ordinary Move order, the one a player gives). `bowX/Y`: the
 * yard's bow direction (a unit vector; Shipyard only), the way out.
 */
export interface NewHullOrigin {
  x: number; y: number; angle: number;
  parkX: number; parkY: number;
  flyOut: boolean;
  bowX?: number; bowY?: number;
}

/**
 * The origin for a `hullKind` hull made by a structure of `kind` at (x, y),
 * rotated `rotDeg`. A Shipyard prints it on the keel of its bay (loop 3R:
 * `shipyardBayKeel(shipyardBayOf(cycles))`, `cycles` = the yard's finished
 * builds, on the slip centre line) and it leaves through the open slipway
 * (`gateColliderBoxes`), over any empty bays ahead, out of the bow (local +x) to a spot
 * `NEW_HULL_PARK_OFFSET` beyond the bow edge; a hull too wide for the slip
 * (`shipyardSlipFits`: the Barge) appears at that spot. Any other maker (or
 * an unpacked crate): parked beside it, as before.
 * Ship heading: the nose points along (-sin a, cos a) (`applyShipInput`).
 * A `mirror`ed yard (build mirror) flips all of it through the shared
 * `structureLocalToWorld`: the bow, and so the nose, point to local −x.
 */
export function newHullOrigin(kind: string, x: number, y: number, rotDeg: number, hullKind: string, cycles?: number, mirror?: boolean): NewHullOrigin {
  if (kind !== 'shipyard') return { x: x + NEW_HULL_PARK_OFFSET, y, angle: 0, parkX: x + NEW_HULL_PARK_OFFSET, parkY: y, flyOut: false };
  const r = (rotDeg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const reach = getStructureKind('shipyard').footprint.w / 2 + NEW_HULL_PARK_OFFSET;
  const k = shipyardBayKeel(shipyardBayOf(cycles));
  const keel = structureLocalToWorld(k.x, k.y, x, y, c, s, mirror, { x: 0, y: 0 });
  const park = structureLocalToWorld(reach, 0, x, y, c, s, mirror, { x: 0, y: 0 });
  // Bow direction (local +x) in world, the nose's (-sin a, cos a).
  const bow = structureLocalToWorld(1, 0, 0, 0, c, s, mirror, { x: 0, y: 0 });
  return {
    x: keel.x, y: keel.y, angle: Math.atan2(-bow.x, bow.y),
    parkX: park.x, parkY: park.y, flyOut: shipyardSlipFits(hullKind),
    bowX: bow.x, bowY: bow.y,
  };
}
