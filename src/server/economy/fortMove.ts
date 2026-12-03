/**
 * Factions F4 M4 — the fort move: a region power buys a garrison for a border
 * sector of its region (`core/bases/fortSites.ts`). It picks the first border
 * sector with room that has no fort yet (a fort that fell stays a ruin: its
 * sector stays on the list, so it is never bought twice), pays the fort's
 * price from its treasury (all or nothing), records it in the saved fort list
 * and, if the sector is loaded, puts it up now (else it goes up the next time
 * the sector loads, through the same seeding). The base appears built (owner
 * 2026-12-03); its shipyard then builds the patrol from the bought materials.
 */
import { fortPrice, fortSites } from '../../core/bases/fortSites.js';
import { getFaction, getSector } from '../../core/galaxy/galaxy.js';
import type { FactionId } from '../../shared-types/factions.js';
import type { FortList } from '../bases/fortList.js';
import { serverLogEvent } from '../debug/ServerEventLog.js';
import { powersOnly, type FactionMove } from './factionTurn.js';

/** After a fort, the power waits this long before another (game ms). */
export const FORT_MOVE_COOLDOWN_MS = 30 * 60_000;

export interface FortMoveDeps {
  list(): FortList | null;
  /** Pay from the faction's treasury; false (nothing taken) when short. */
  spend(faction: string, n: number): boolean;
  /** Give it back (the fort could not be recorded after paying). */
  refund(faction: string, n: number): void;
  /** Put the fort up in the loaded room for `sectorKey`, if it is loaded. */
  seedIfLoaded(sectorKey: string): boolean;
  /** Tell every player (a `faction` world notice). */
  announce(message: string): void;
}

/** The border sector `power` would fort next, or null. */
export function nextFortSite(power: FactionId, list: FortList): string | null {
  for (const k of fortSites(power)) if (list.get(k) === undefined) return k;
  return null;
}

export function fortMove(d: FortMoveDeps): FactionMove {
  return powersOnly({
    id: 'fort',
    cooldownMs: FORT_MOVE_COOLDOWN_MS,
    canDo: (l) => {
      const list = d.list();
      return list !== null && l.treasury >= fortPrice(l.faction) && nextFortSite(l.faction, list) !== null;
    },
    act: (l) => {
      const list = d.list();
      const site = list ? nextFortSite(l.faction, list) : null;
      if (list === null || site === null) return false;
      const price = fortPrice(l.faction);
      if (!d.spend(l.faction, price)) return false;
      if (!list.add(site, l.faction, l.nowMs)) { d.refund(l.faction, price); return false; }
      const placed = d.seedIfLoaded(site);
      serverLogEvent('faction_fort', { faction: l.faction, sectorKey: site, price, placedNow: placed });
      const power = getFaction(l.faction)?.displayName ?? l.faction;
      d.announce(`${power} has fortified ${getSector(site)?.name ?? site}.`);
      return true;
    },
  });
}
