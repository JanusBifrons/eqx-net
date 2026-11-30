/**
 * Teleporter roles R3 — a saved pair that breaks the reach rule
 * (`pairReachOk`: small pads link within a sector, large ones between
 * sectors, never small↔large) is unpaired when the sector loads it, and the
 * owner is told.
 *
 * Runs once per restore, after every saved structure is back (so a
 * same-sector partner is findable). Each end checks its own record: when the
 * partner can be reached (here, or a live room through the broker) the pair
 * is judged by both kinds; otherwise by this pad's own reach alone (a small
 * pad with a partner in another sector, a large pad with one in this sector).
 * The drop goes through `TeleporterSubsystem.unpair`, which clears the
 * partner's back-link too when it can reach it. NPC link pads (`npcLink`)
 * re-find their twin (`findLinkTwin`) and are not touched here.
 */
import { isTeleporterKind, pairReachOk } from '../../shared-types/teleport.js';
import type { StructureRecord } from './StructureRegistry.js';
import type { TeleporterSubsystem } from './TeleporterSubsystem.js';

/** The owner's notice (no pad names exist yet, so "pad"). */
export const UNPAIRED_BY_REACH_TEXT =
  'Your teleporter pad was unpaired: small teleporters link within a sector, large ones between sectors.';

/** Unpair every restored pad in `recs` whose saved pair breaks the reach
 *  rule; `notify` once per affected owner per pair (the room passes
 *  `notifyUnpairedByReach`, `features/teleportReachNotice.ts`). Returns how many pairs
 *  were dropped. Boot path (allocation is fine). */
export function dropUnreachableSavedPairs(
  teleporters: Pick<TeleporterSubsystem, 'link' | 'unpair'>,
  recs: Iterable<StructureRecord>,
  here: string,
  notify: (owner: string) => void,
): number {
  let dropped = 0;
  for (const rec of recs) {
    const p = rec.tpPartner;
    if (p === undefined || rec.npcLink !== undefined || !isTeleporterKind(rec.kind)) continue;
    const sameSector = p.sectorKey === here;
    const l = teleporters.link(rec);
    const other = l?.rec ?? null;
    const otherKind = other !== null && isTeleporterKind(other.kind) ? other.kind : rec.kind;
    if (pairReachOk(rec.kind, otherKind, sameSector)) continue;
    const backLinked = other !== null && other.tpPartner?.uid === rec.uid;
    teleporters.unpair(rec);
    dropped++;
    notify(rec.owner);
    if (backLinked && other.owner !== rec.owner) notify(other.owner);
  }
  return dropped;
}
