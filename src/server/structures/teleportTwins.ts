/**
 * Finding and reaching a teleporter's far end in another sector.
 *
 * Twins: an NPC link teleporter finds its partner by link id
 * (`findLinkTwin`), an alien gate by facing sector (`findAlienTwin`); both
 * need the far room live (through the broker).
 *
 * Cold sectors C7/C8: a far end in a cold sector (no room) is built when the
 * pad is used, never on its own (`warmColdTwin`). A built pad is used when it
 * fires (its owner, or a rule). An alien gate fires on a timetable and a link
 * pad waits for boarders, so those build their twin's sector only while a ship
 * is aboard: an empty gate never keeps its neighbour warm.
 */
import { ALIEN_GATE_OWNER } from '../../core/galaxy/alienGates.js';
import { linkEnds } from '../../core/bases/transitNetwork.js';
import { isAlienGateKind, isTeleporterKind, pairReachOk } from '../../shared-types/teleport.js';
import { getTeleportBroker } from '../teleport/TeleportBroker.js';
import type { StructureRecord, StructureRegistry } from './StructureRegistry.js';

/** Build the far end's sector if it is cold (`TeleportBroker.warm` skips a
 *  live, sealed or non-galaxy key). A gate or link pad needs a ship aboard. */
export function warmColdTwin(rec: StructureRecord, here: string, shipsAboard: number): void {
  const far = rec.tpPartner?.sectorKey ?? rec.alienNeighbour ?? linkFar(rec, here);
  if (far === undefined || far === here) return;
  if ((isAlienGateKind(rec.kind) || rec.npcLink !== undefined) && shipsAboard === 0) return;
  getTeleportBroker().warm(far);
}

function linkFar(rec: StructureRecord, here: string): string | undefined {
  const ends = rec.npcLink === undefined ? null : linkEnds(rec.npcLink);
  if (ends === null) return undefined;
  return ends[0].sector === here ? ends[1].sector : ends[0].sector;
}

/** What the gate-twin lookups read from the room (read at call time). */
export interface GateTwinHost {
  sectorKey(): string | null;
  structureRegistry(): StructureRegistry;
}

/** v4 H — the teleporter at the other end of `rec.npcLink` (another sector's
 *  room, found through the broker; it carries the same link id). Teleporter
 *  roles R4: the reach rule holds here too (`pairReachOk`, as `pair()`): a
 *  twin whose pad kind does not fit the link (a small pad across sectors, or
 *  a small/large mix) is never linked. */
export function findLinkTwin(h: GateTwinHost, rec: StructureRecord): { sectorKey: string; uid: string } | null {
  const id = rec.npcLink;
  const sectorKey = h.sectorKey();
  if (id === undefined || sectorKey === null) return null;
  const ends = linkEnds(id);
  if (ends === null) return null;
  const there = ends[0].sector === sectorKey ? ends[1].sector : ends[0].sector;
  // Both ends in this sector: look here (another instance of a test room may
  // share the sector key in the broker).
  let candidates: Iterable<StructureRecord>;
  if (there === sectorKey) candidates = h.structureRegistry().all();
  else {
    const room = getTeleportBroker().room(there);
    if (room === null) return null;
    candidates = room.structures();
  }
  if (!isTeleporterKind(rec.kind)) return null;
  const sameSector = ends[0].sector === ends[1].sector;
  for (const r of candidates) {
    if (r === rec || r.npcLink !== id || r.uid === undefined || !r.isConstructed) continue;
    if (!isTeleporterKind(r.kind) || !pairReachOk(rec.kind, r.kind, sameSector)) continue;
    return { sectorKey: there, uid: r.uid };
  }
  return null;
}

/** v4 A — the alien gate in `rec.alienNeighbour`'s room that faces back here. */
export function findAlienTwin(h: GateTwinHost, rec: StructureRecord): { sectorKey: string; uid: string } | null {
  const there = rec.alienNeighbour;
  const sectorKey = h.sectorKey();
  if (there === undefined || sectorKey === null) return null;
  const room = getTeleportBroker().room(there);
  if (room === null) return null;
  for (const g of room.ownTeleporters(ALIEN_GATE_OWNER)) {
    if (g.alienNeighbour === sectorKey && g.uid !== undefined) return { sectorKey: there, uid: g.uid };
  }
  return null;
}
