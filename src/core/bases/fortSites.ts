/**
 * Factions F4 M3 — where a region power may fort its border, and the fort it
 * builds there. A fort is a garrison (`garrisonProfile`: fenced, military,
 * with its own garrison Shipyard) owned by the power, on a border sector of
 * its own region: one with a neighbour in another region (`isChokepoint`, the
 * same test the transit network uses), where outsiders come in.
 *
 * A fort only goes where the sector has room, by the same rules the galaxy's
 * own bases follow (`galaxyBasePlan`): fewer than `SECTOR_BASES_MAX` bases, no
 * base too big to share (`BIG`), no garrison there already (`militarySites`),
 * not the region's transit hub, and inside the per-sector structure budget.
 * The fort is APPENDED after the sector's planned bases (`FORT_BASE_ID`), so
 * no planned base moves or is dropped. Pure and deterministic; the server
 * keeps the list of forts actually built (`server/bases/fortList.ts`).
 */
import { NPC_STRUCTURES_PER_SECTOR_MAX } from '../../shared-types/structureBudgets.js';
import { GALAXY_SECTORS, getSector } from '../galaxy/galaxy.js';
import type { FactionId } from '../../shared-types/factions.js';
import { hashString } from './baseProfile.js';
import { BIG, SECTOR_BASES_MAX, galaxyBasePlan, garrisonProfile, militarySites, type GalaxyBasePlan } from './galaxyBases.js';
import { TIER_MAX_STRUCTURES } from './growBase.js';
import { isChokepoint, transitHubs } from './transitNetwork.js';

/** The base id of a power's border fort (one per sector at most). */
export const FORT_BASE_ID = 'fort';
const FORT_TIER = 'settlement' as const;

/** Why `power` can't fort `sectorKey`, or null when it can (room-wise). */
export function fortRefusal(sectorKey: string, power: FactionId): string | null {
  const s = getSector(sectorKey);
  if (s === undefined) return 'no such sector';
  if (s.region !== power) return 'not in its region';
  if (!isChokepoint(sectorKey)) return 'not a border sector';
  if (militarySites().has(sectorKey)) return 'already has a garrison';
  if (transitHubs().get(s.region) === sectorKey) return 'the transit hub';
  const plan = galaxyBasePlan(sectorKey);
  if (plan.length >= SECTOR_BASES_MAX) return 'no room for another base';
  if (plan.some((b) => BIG.has(b.profile.tier))) return 'a big base holds it alone';
  const used = plan.reduce((n, b) => n + TIER_MAX_STRUCTURES[b.profile.tier], 0);
  if (used + TIER_MAX_STRUCTURES[FORT_TIER] > NPC_STRUCTURES_PER_SECTOR_MAX) return 'over the structure budget';
  return null;
}

/** The border sectors `power` could fort (room-wise), by key. Memoised. */
export function fortSites(power: FactionId): readonly string[] {
  let hit = SITES.get(power);
  if (hit === undefined) {
    hit = GALAXY_SECTORS.filter((s) => s.region === power && fortRefusal(s.key, power) === null).map((s) => s.key).sort();
    SITES.set(power, hit);
  }
  return hit;
}
const SITES = new Map<string, readonly string[]>();

/** The fort `power` builds in `sectorKey` (its plan entry, appended last). */
export function fortPlan(sectorKey: string, power: FactionId): GalaxyBasePlan {
  return { baseId: FORT_BASE_ID, seed: hashString(`${sectorKey}#${FORT_BASE_ID}`), profile: garrisonProfile(FORT_TIER, power) };
}

/** What a fort costs its power: the generator's budget for it, which pays
 *  for the base and its first materials (its shipyard builds the patrol). */
export function fortPrice(power: FactionId): number {
  return garrisonProfile(FORT_TIER, power).wealth;
}
