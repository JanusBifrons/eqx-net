/**
 * Factions plan F2f: a garrison costs its owner. Each patrol fighter a base
 * puts up is bought from its owner faction's treasury; a poor company flies
 * fewer guards (an unpaid ship waits and retries each patrol tick). When the
 * room unloads (or the server stops), its living garrison ships are banked
 * back as money and bought again when the room comes back, so leaving and
 * returning never makes free ships.
 *
 * A patrol fighter has no build recipe: it is priced as the nearest fighter a
 * shipyard builds (`GARRISON_PRICE_KIND`, its goods bill `hullBillValue`).
 * Players' bases, wild sides, the sandbox and engineering rooms pay nothing.
 */
import { hullBillValue } from '../../shared-types/recipes.js';
import { npcPayer, payNpcOwner } from '../economy/stationTaxes.js';

/** The built fighter a patrol fighter is priced as. */
export const GARRISON_PRICE_KIND = 'interceptor' as const;
/** One garrison ship's price (credits). */
export const GARRISON_SHIP_PRICE = hullBillValue(GARRISON_PRICE_KIND);

/** Buy one garrison ship for `owner`; false (nothing taken) when its faction
 *  is short. Free (true) where no money moves. */
export function buyGarrisonShip(owner: string, sectorKey: string | null, spend: (faction: string, n: number) => boolean): boolean {
  const faction = sectorKey === null ? null : npcPayer(owner, sectorKey);
  return faction === null || GARRISON_SHIP_PRICE <= 0 || spend(faction, GARRISON_SHIP_PRICE);
}

/** Bank `ships` living garrison ships back to `owner`'s faction as money. */
export function bankGarrisonShips(owner: string, ships: number, sectorKey: string | null, creditFaction: (faction: string, n: number) => void): void {
  if (sectorKey !== null && ships > 0) payNpcOwner(owner, ships * GARRISON_SHIP_PRICE, sectorKey, creditFaction);
}
