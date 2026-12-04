/**
 * Station taxes (production D3 `habitat_upkeep` / `tower_upkeep` credit
 * outputs) go to the base's owner: a player's base pays their wallet, an NPC
 * base its owner faction's treasury (factions plan F2b). Wild sides (drones,
 * robots, the Ancients), ownerless bases and a sealed sandbox room are paid
 * nothing, so no credits are minted to anyone there.
 *
 * Runs on the production pulse: allocation-free (`parseOwner` is cached).
 */
import { npcFactionDef } from '../../shared-types/factions.js';
import { parseOwner } from '../../shared-types/relations.js';
import { paysRealCredits } from '../rooms/sealedSectors.js';
import { earnsMoney } from './factionTreasury.js';

export interface StationTaxPayees {
  /** A player's wallet credit (`Wallet.credit`). */
  creditPlayer(playerId: string, n: number): void;
  /** An NPC faction's treasury credit (`TradeSink.creditFaction`). */
  creditFaction(faction: string, n: number): void;
}

/** Pays `n` station-tax credits from a base owned by `owner`. */
export function payStationTaxes(owner: string, n: number, sectorKey: string | null | undefined, to: StationTaxPayees): void {
  if (!(n > 0) || owner === '' || !paysRealCredits(sectorKey)) return;
  const party = parseOwner(owner);
  if (party.kind === 'player') { to.creditPlayer(owner, n); return; }
  if (party.kind !== 'npc') return;
  const def = npcFactionDef(party.faction);
  if (def !== undefined && earnsMoney(def)) to.creditFaction(party.faction, n);
}
