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
import { RECIPES, recipeCredits, type RecipeId } from '../../shared-types/recipes.js';
import { parseOwner } from '../../shared-types/relations.js';
import { paysRealCredits } from '../rooms/sealedSectors.js';
import { earnsMoney } from './factionTreasury.js';
import { getTradeSink } from './tradeSink.js';
import type { PersistOp } from '../../core/contracts/IPersistenceSink.js';

export interface StationTaxPayees {
  /** A player's wallet credit (`Wallet.credit`). */
  creditPlayer(playerId: string, n: number): void;
  /** An NPC faction's treasury credit (`TradeSink.creditFaction`). */
  creditFaction(faction: string, n: number): void;
}

/** Pays `n` station-tax credits from a base owned by `owner`. */
export function payStationTaxes(owner: string, n: number, sectorKey: string | null | undefined, to: StationTaxPayees): void {
  if (!(n > 0) || owner === '' || !paysRealCredits(sectorKey)) return;
  if (parseOwner(owner).kind === 'player') { to.creditPlayer(owner, n); return; }
  payNpcOwner(owner, n, sectorKey, to.creditFaction);
}

/** Pays `n` credits into the treasury of the NPC faction that owns `owner`
 *  (a base's station taxes, and what a pilot pays at its Freight Dock:
 *  factions F2d). Players, wild sides and the sandbox are paid nothing here;
 *  true when the faction was paid. */
export function payNpcOwner(
  owner: string, n: number, sectorKey: string | null | undefined, creditFaction: StationTaxPayees['creditFaction'],
): boolean {
  if (!(n > 0)) return false;
  const faction = npcPayer(owner, sectorKey);
  if (faction === null) return false;
  creditFaction(faction, n);
  return true;
}

/** The NPC faction whose treasury pays and is paid for `owner` here, or null
 *  (a player, a wild side, no owner, or the sandbox: no money moves). */
export function npcPayer(owner: string, sectorKey: string | null | undefined): string | null {
  if (owner === '' || !paysRealCredits(sectorKey)) return null;
  const party = parseOwner(owner);
  if (party.kind !== 'npc') return null;
  const def = npcFactionDef(party.faction);
  return def !== undefined && earnsMoney(def) ? party.faction : null;
}

/** Factions C0 — pays `n` into the treasury of the NPC faction that owns
 *  `owner`, as an op that rides the caller's atomic group with the goods and
 *  wallet. `undo` takes it back if that group is not committed. Null when no
 *  faction is paid (a player, a wild side, the sandbox, no economy). */
export function npcOwnerCreditOp(owner: string, n: number, sectorKey: string | null | undefined): { op: PersistOp; undo: () => void } | null {
  if (!(n > 0)) return null;
  const faction = npcPayer(owner, sectorKey);
  const sink = getTradeSink();
  const op = faction === null ? null : sink?.factionOp?.(faction, n) ?? null;
  if (op === null || faction === null) return null;
  return { op, undo: () => { sink?.spendFaction?.(faction, n); } };
}

/** Credits per game second by processor kind, from every recipe with a
 *  credits output (one cycle per `cyclePulses` 1 Hz production pulses). */
const TAX_PER_SEC = new Map<string, number>();
for (const [id, r] of Object.entries(RECIPES)) {
  const credits = recipeCredits(id as RecipeId);
  if (credits <= 0) continue;
  for (const p of r.processors) TAX_PER_SEC.set(p, Math.max(TAX_PER_SEC.get(p) ?? 0, credits / r.cyclePulses));
}

/** Station taxes one running module of `kind` pays per game second (0 for
 *  a kind that pays none): the cold-sector stand-in's rate (factions F2c). */
export function stationTaxPerSec(kind: string): number {
  return TAX_PER_SEC.get(kind) ?? 0;
}
