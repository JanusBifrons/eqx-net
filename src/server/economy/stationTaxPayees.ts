/**
 * Factions F2b/F2c — who station taxes are paid to: a player's wallet or an
 * NPC faction's treasury (through the trade sink). Built once; shared by the
 * live production pulse and the cold-sector stand-in. F2e: a power's fleet is
 * paid from the same treasury.
 */
import { getWallet } from '../db/PersistenceWorker.js';
import { getTradeSink } from './tradeSink.js';
import type { StationTaxPayees } from './stationTaxes.js';
import type { FleetPurse } from '../livingworld/fleetFunds.js';

export const STATION_TAX_PAYEES: StationTaxPayees = {
  creditPlayer: (p, n) => getWallet().credit(p, n, 'station_taxes'),
  creditFaction: (f, n) => getTradeSink()?.creditFaction?.(f, n),
};

/** A power pays for its replacement fleet (F2e). With no economy running
 *  (no trade sink) the fleet is free, as before treasuries. */
export const FLEET_TREASURY: FleetPurse = {
  spend: (f, n) => { const sink = getTradeSink(); return sink?.spendFaction ? sink.spendFaction(f, n) : true; },
  refund: (f, n) => getTradeSink()?.creditFaction?.(f, n),
};
