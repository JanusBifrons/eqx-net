/**
 * Factions plan F2e — a power pays for its fleet. A lost fleet comes back
 * only when its power's treasury can pay the fleet's price (`FlagshipDirector`
 * retries each control tick and logs `fleet_waiting_funds` once per wait).
 *
 * Prices come from the launch price list (`LAUNCH_COST`); a hull that is
 * not launchable (the gunship escorts) costs its build bill
 * (`hullBillValue`), the same goods a shipyard would use.
 */
import { LAUNCH_COST } from '../../shared-types/launch.js';
import { hullBillValue } from '../../shared-types/recipes.js';
import type { ShipKindId } from '../../shared-types/shipKinds.js';

/** Where a fleet's price is paid from: a faction treasury, all or nothing. */
export interface FleetPurse {
  /** Take `n`; false (nothing taken) when the power is short. */
  spend(faction: string, n: number): boolean;
  /** Give `n` back (the fleet could not be placed after paying). */
  refund(faction: string, n: number): void;
}

/** One hull's price: its launch price, else its build bill. */
export function shipPrice(kind: ShipKindId): number {
  return LAUNCH_COST[kind] ?? hullBillValue(kind);
}

/** A whole fleet: the flagship plus each escort. */
export function fleetPrice(capital: ShipKindId, escorts: readonly ShipKindId[]): number {
  let n = shipPrice(capital);
  for (const e of escorts) n += shipPrice(e);
  return n;
}
