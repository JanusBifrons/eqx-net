/**
 * Base-platforms player placement snap (invariant 15: ONE function, both
 * sides). The client ghost (`placementGhostUpdater` /
 * `rendererInputController.routePlacementPointer`) and the server's
 * `place_structure` handler both call {@link snapPlacementToDeck} when the
 * room's `deck` flag is on, so the ghost sits exactly where the server places.
 * `place()` itself never snaps (NPC seeding, restore and scenarios pass exact
 * centres).
 *
 * Laying a plate (slice 8): the Deck plate (a connector) dropped anywhere
 * snaps to the centre of the plate under it (its anchor point, `out.slot` =
 * `'plate'`), so its ghost is always the whole plate. Another connector-kind
 * (a large teleporter) snaps there only from a plate's middle hex.
 *
 * Facing (slice 18): the snap also decides the TURN (`out.rot`, degrees), so
 * ghost and server agree on it too. A small-slot building faces its third of
 * the hex: its footprint's long side lies along the rhombus's long diagonal
 * (`rhombusFacingDeg`: 0 / 120 / 240°, +90° when the footprint is taller
 * than wide). The player's own turn is IGNORED on a small slot (R does
 * nothing there; the two symmetric facings are left to the build mirror).
 * A quarter-turn-only kind takes the nearest quarter turn. Any other slot
 * keeps the player's turn, snapped by the deck rule
 * (`snapPlayerStructureRotation`).
 *
 * A fence (slice 19): a shield pylon snaps to the nearest hex CORNER
 * (`'corner'`), so its walls run along the seams (`deckLinks.ts`).
 *
 * A fence gate (slice 21): a shield gate snaps to the nearest hex EDGE
 * midpoint (`'edge'`), turned to lie along that seam (30° / 90° / 150°, past
 * the gate's quarter-turn rule: the seam decides the turn, R does nothing).
 *
 * A road (slice 31): a whole-hex tile whose carriageway runs from one hex edge
 * midpoint to the opposite one. Its flat-top outline lines up with the
 * pointy-top deck cells only at 30° + 60°·k, and there its carriageway (local
 * y) runs edge-mid to edge-mid, so the player's turn snaps to the nearest
 * of those six ({@link roadTurnDeg}). A PLAYER's road turns itself (owner
 * ruling: roads line up by themselves, no Rotate): the caller passes
 * {@link RoadJoinsAt} (the client ghost over its mirror, the server over its
 * registry, both folding the core `roadJoinBits`) and the turn is
 * `roadAutoTurnDeg` of the hex's joins: continue a neighbouring road, else
 * meet a gate on one of its seams, else the default. Without it (generated
 * bases) the given turn snaps as before.
 */
import { getStructureKind, isConnectorKind, snapPlayerStructureRotation, structureFootprintHalf } from '../../shared-types/structureKinds.js';
import { snapToDeckSlot, type DeckSnap } from '../hex/deckSnap.js';
import { DECK_FENCE_GATE_KIND, DECK_FENCE_POST_KIND } from './deckLinks.js';
import { DECK_ROAD_KIND, roadAutoTurnDeg } from './deckGateRoad.js';
import { isPlateCentreHex } from '../hex/plates.js';

/** The Deck plate (build menu): a connector, which on a deck room always lays
 *  a whole plate, so it snaps to the centre of the plate under the pointer. */
export const DECK_PLATE_KIND = 'connector';

/** A road's turn (degrees): the nearest 30° + 60°·k to the player's `deg`
 *  (0..330; an exact tie, e.g. 0 or 60, goes up). The input is rounded to
 *  1e-6° first: the ghost passes its turn through radians, the server gets
 *  degrees, and a tie must snap the same way on both sides. Pure. */
export function roadTurnDeg(deg: number): number {
  const d = Number.isFinite(deg) ? Math.round(deg * 1e6) / 1e6 : 0;
  return ((((Math.round((d - 30) / 60) * 60 + 30) % 360) + 360) % 360) + 0;
}

/** The world join bits of deck hex (q, r): `roadJoinBits` folded over every
 *  structure the caller knows. Pass a function made once, never a fresh
 *  closure per call (invariant 14). */
export type RoadJoinsAt = (q: number, r: number) => number;

/** Allocation-free: snap a player's requested point for `kind` to the centre
 *  of its deck slot (`kind.deckSlot`, or the centre of the plate under it for
 *  a connector), and their requested turn `rotDeg` to the turn the
 *  building is placed at (`out.rot`, see the header), written into `out`.
 *  `roadJoinsAt` (the player path): a road's neighbours decide its turn. */
export function snapPlacementToDeck(kind: string, x: number, y: number, out: DeckSnap, rotDeg = 0, roadJoinsAt?: RoadJoinsAt): DeckSnap {
  const k = getStructureKind(kind);
  snapToDeckSlot(kind === DECK_FENCE_POST_KIND ? 'corner' : kind === DECK_FENCE_GATE_KIND ? 'edge' : k.deckSlot, x, y, out);
  if (out.slot === 'edge') return out; // the seam's turn, a 30° step already
  if (kind === DECK_ROAD_KIND) {
    out.rot = roadJoinsAt !== undefined ? roadAutoTurnDeg(roadJoinsAt(out.q, out.r)) : roadTurnDeg(rotDeg);
    return out;
  }
  if (out.slot !== 'plate' && (kind === DECK_PLATE_KIND || (isConnectorKind(kind) && isPlateCentreHex(out.q, out.r)))) snapToDeckSlot('plate', x, y, out);
  const faced = out.rot >= 0 ? out.rot + (structureFootprintHalf(kind).hh > structureFootprintHalf(kind).hw ? 90 : 0) : rotDeg;
  out.rot = snapPlayerStructureRotation(faced, true, kind);
  return out;
}
