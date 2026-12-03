/**
 * Factions F2b/F2c — who station taxes are paid to: a player's wallet or an
 * NPC faction's treasury (through the trade sink). Built once; shared by the
 * live production pulse and the cold-sector stand-in.
 */
import { getWallet } from '../db/PersistenceWorker.js';
import { getTradeSink } from './tradeSink.js';
import type { StationTaxPayees } from './stationTaxes.js';

export const STATION_TAX_PAYEES: StationTaxPayees = {
  creditPlayer: (p, n) => getWallet().credit(p, n, 'station_taxes'),
  creditFaction: (f, n) => getTradeSink()?.creditFaction?.(f, n),
};
