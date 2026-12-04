/**
 * Sensors S9b — the galaxy feed's broadcasting-base markers (`SectorLiveState.bases`)
 * from a sector's counts: a loaded room's `liveCounts().broadcastBases`, or an
 * unloaded sector's cold note (`ColdSector.broadcast` + its per-owner counts).
 * Named through the director's `ownerName` hook; capped at the schema's
 * `MAX_BROADCAST_BASES`, and an entry the schema would refuse is left out
 * (`broadcastBaseView`), so the feed always parses. Control cadence (~1.5 s):
 * allocating is fine. Guide: docs/architecture/sensors.md "S9b".
 */
import { MAX_BROADCAST_BASES, broadcastBaseView, type BroadcastBaseView } from '../../../shared-types/sensors/baseBroadcast.js';
import { parseOwner } from '../../../shared-types/relations.js';
import type { BroadcastBaseCount } from '../LivingWorldRoom.js';
import type { ColdSector } from './coldSectorSummary.js';

/** Shown for an owner whose name does not resolve (never a raw id). */
export const UNKNOWN_BASE_NAME = 'Unknown';

/** The feed entries for `counts`; undefined when there are none. */
export function broadcastBaseViews(
  counts: readonly BroadcastBaseCount[] | undefined,
  ownerName: ((owner: string) => string | null) | undefined,
): BroadcastBaseView[] | undefined {
  if (counts === undefined || counts.length === 0) return undefined;
  const out: BroadcastBaseView[] = [];
  const seen = new Set<string>();
  for (const c of counts) {
    if (out.length >= MAX_BROADCAST_BASES) break;
    if (seen.has(c.owner)) continue; // one marker per owner
    seen.add(c.owner);
    // The view's owner is the SIDE (`parseOwner(..).faction`: a player's id,
    // an NPC base's faction), as the map colours and the client's "mine" check read it.
    const v = broadcastBaseView(ownerName?.(c.owner) ?? UNKNOWN_BASE_NAME, parseOwner(c.owner).faction, c.buildings);
    if (v !== null) out.push(v);
  }
  return out.length > 0 ? out : undefined;
}

/** An unloaded sector's broadcasting bases, sized from its per-owner counts. */
export function coldBaseCounts(c: ColdSector): BroadcastBaseCount[] | undefined {
  if (c.broadcast.length === 0) return undefined;
  return c.broadcast.map((owner) => ({ owner, buildings: c.owners.get(owner) ?? 1 }));
}
