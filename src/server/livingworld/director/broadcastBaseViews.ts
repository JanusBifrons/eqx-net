/**
 * Sensors S9b — the galaxy feed's broadcasting-base markers (`SectorLiveState.bases`)
 * from a sector's counts: a loaded room's `liveCounts().broadcastBases`, or an
 * unloaded sector's cold note (`ColdSector.broadcast` + its per-owner counts).
 * Named through the director's `ownerName` hook; capped at the schema's
 * `MAX_BROADCAST_BASES`, and an entry the schema would refuse is left out
 * (`broadcastBaseView`), so the feed always parses. Control cadence (~1.5 s):
 * allocating is fine. Guide: docs/architecture/sensors.md "S9b".
 */
import { BROADCAST_NAME_MAX, MAX_BROADCAST_BASES, broadcastBaseView, type BroadcastBaseView } from '../../../shared-types/sensors/baseBroadcast.js';
import { parseOwner } from '../../../shared-types/relations.js';
import type { BroadcastBaseCount } from '../LivingWorldRoom.js';
import type { ColdSector } from './coldSectorSummary.js';

/** Shown for an owner whose name does not resolve (never a raw id). */
export const UNKNOWN_BASE_NAME = 'Unknown';

/** The feed entries for `counts`; undefined when there are none.
 *  S9c: one line per base, each with its own name. Bases that would read the
 *  same (two Sol Dominion bases in one sector) are numbered "<name> 1",
 *  "<name> 2" in base-id order (`npc:core:b0` before `npc:core:b2` before
 *  `npc:core:b10`), so a base keeps its number between visits; a lone one
 *  keeps the plain name. */
export function broadcastBaseViews(
  counts: readonly BroadcastBaseCount[] | undefined,
  ownerName: ((owner: string) => string | null) | undefined,
): BroadcastBaseView[] | undefined {
  if (counts === undefined || counts.length === 0) return undefined;
  const byOwner = new Map<string, BroadcastBaseCount>();
  for (const c of counts) if (!byOwner.has(c.owner)) byOwner.set(c.owner, c); // one marker per owner
  const sorted = [...byOwner.values()].sort((a, b) => BY_BASE_ID.compare(a.owner, b.owner));
  const views: BroadcastBaseView[] = [];
  for (const c of sorted) {
    // The view's owner is the SIDE (`parseOwner(..).faction`: a player's id,
    // an NPC base's faction), as the map colours and the client's "mine" check read it.
    const v = broadcastBaseView(ownerName?.(c.owner) ?? UNKNOWN_BASE_NAME, parseOwner(c.owner).faction, c.buildings);
    if (v !== null) views.push(v); // an unsendable base takes no number
  }
  const total = new Map<string, number>();
  for (const v of views) total.set(v.name, (total.get(v.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const v of views) {
    const nth = (seen.get(v.name) ?? 0) + 1;
    seen.set(v.name, nth);
    v.name = numbered(v.name, nth, total.get(v.name)!);
  }
  if (views.length > MAX_BROADCAST_BASES) views.length = MAX_BROADCAST_BASES;
  return views.length > 0 ? views : undefined;
}

/** Base ids in a stable, human order (`b2` before `b10`). */
const BY_BASE_ID = new Intl.Collator('en', { numeric: true });

/** `name` with its number when several bases share it; the number always
 *  fits the schema's name cap. */
function numbered(name: string, nth: number, of: number): string {
  if (of < 2) return name;
  const suffix = ` ${nth}`;
  return name.slice(0, BROADCAST_NAME_MAX - suffix.length) + suffix;
}

/** An unloaded sector's broadcasting bases, sized from its per-owner counts. */
export function coldBaseCounts(c: ColdSector): BroadcastBaseCount[] | undefined {
  if (c.broadcast.length === 0) return undefined;
  return c.broadcast.map((owner) => ({ owner, buildings: c.owners.get(owner) ?? 1 }));
}
