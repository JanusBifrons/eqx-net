/**
 * Contracts plan C4 — the sector owner's cut of a supply-contract delivery.
 * Whoever holds the sector (`sectorHeldBy`) takes `contractCut` % of what the
 * seller is paid: a player sets theirs in their faction policy (no cap); the
 * NPC factions that keep a treasury take their trade tax (`npcTradeTaxPct`:
 * `NPC_CONTRACT_CUT_PCT` unless a power has set its own, factions F4); wild sides,
 * a neutral sector and the seller's own sector take nothing. The cut comes
 * out of the seller's pay (the poster pays exactly what they posted) and
 * rides the delivery's ONE atomic group: a player's cut as a wallet op, an
 * NPC's as a treasury op (contracts C0).
 */
import type { PersistOp } from '../../core/contracts/IPersistenceSink.js';
import { isNpcFactionId, npcFactionDef } from '../../shared-types/factions.js';
import { paysRealCredits } from '../rooms/sealedSectors.js';
import { earnsMoney } from './factionTreasury.js';
import { npcTradeTaxPct } from './npcTradeTax.js';
import { getTradeSink, sinkPolicyOf } from './tradeSink.js';
import type { Wallet } from './Wallet.js';

/** The cut `holder` takes of a delivery by `seller` here, in percent (0..100). */
export function contractCutPct(holder: string | null, seller: string, sectorKey: string | null): number {
  if (holder === null || holder === '' || holder === seller || !paysRealCredits(sectorKey)) return 0;
  if (isNpcFactionId(holder)) {
    const def = npcFactionDef(holder);
    return def !== undefined && earnsMoney(def) ? npcTradeTaxPct(holder) : 0;
  }
  return Math.min(100, Math.max(0, sinkPolicyOf(holder).contractCut));
}

export interface ContractCut {
  /** Credits the holder takes. */
  readonly n: number;
  readonly to: string;
  readonly op: PersistOp;
  /** Takes the cut back when the delivery's group is not committed. */
  readonly undo: () => void;
}

/** The holder's cut of `paid`, as an op for the delivery's group, or null
 *  (no cut here, or it rounds to nothing). */
export function contractCutOp(
  holder: string | null, seller: string, sectorKey: string | null, paid: number,
  wallet: Pick<Wallet, 'creditDeferred' | 'debitDeferred'>,
): ContractCut | null {
  const pct = contractCutPct(holder, seller, sectorKey);
  const n = Math.floor((paid * pct) / 100);
  if (!(n > 0) || holder === null) return null;
  if (isNpcFactionId(holder)) {
    const sink = getTradeSink();
    const op = sink?.factionOp?.(holder, n) ?? null;
    return op === null ? null : { n, to: holder, op, undo: () => { sink?.spendFaction?.(holder, n); } };
  }
  const op = wallet.creditDeferred(holder, n, 'contract_cut');
  return op === null ? null : { n, to: holder, op, undo: () => { wallet.debitDeferred(holder, n, 'contract_cut_undo'); } };
}
