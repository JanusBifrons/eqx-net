/**
 * Factions F5 C2 — a convoy between two NPC factions is a sale. The owner
 * asked for a real economy (2026-12-03): factions buy the resources they need
 * and sell what they don't to fund themselves, so the buying base's faction
 * pays the selling company on delivery, from its treasury, at the market
 * price of the good where it is delivered (`regionalPriceFactor`: scarce
 * there ⇒ dearer). At planning the load is cut to what the buyer can pay; a
 * buyer that can't pay for one unit gets no convoy. At delivery the payment
 * rides the unload's ONE atomic group as treasury ops (contracts C0, like the
 * contract cut); a buyer that can no longer pay sees the hauler leave with
 * the goods. A contracted carrier's fee comes out of the seller's takings,
 * never from nowhere.
 *
 * No money moves (the convoy runs as before) when the goods stay in one
 * faction, when a side keeps no treasury (wild sides, the sandbox:
 * `npcPayer`), or when no economy is installed.
 */
import type { PersistOp } from '../../core/contracts/IPersistenceSink.js';
import type { ConvoyPlan } from '../../core/economy/convoys.js';
import { BASE_PRICES } from '../../shared-types/economy.js';
import type { GoodId } from '../../shared-types/goods.js';
import { regionalPriceFactor } from './regionalPrices.js';
import { npcPayer } from './stationTaxes.js';
import { companyMarkupPct } from './companyPrices.js';
import type { TradeSink } from './tradeSink.js';

/** Who pays whom, per unit, for one convoy's load. */
export interface NpcSale {
  buyer: string;
  seller: string;
  unit: number;
}

/** What the planner needs to price a sale. */
export interface NpcSalePay {
  sink(): TradeSink | null;
  /** A faction's treasury (credits); absent: no economy, no sale. */
  treasuryOf?(faction: string): number;
}

/** The price per unit of `good` delivered into `toSector` (≥ 1). */
export function npcSaleUnit(good: GoodId, toSector: string): number {
  return Math.max(1, Math.round(BASE_PRICES[good] * regionalPriceFactor(toSector, good)));
}

/** At planning: the convoy, its load cut to what the buyer can pay, with its
 *  sale; unchanged with no sale when no money moves; null when the buyer
 *  can't pay for a single unit (no convoy). */
export function priceNpcSale(
  p: ConvoyPlan, from: { sectorKey: string; owner: string }, to: { sectorKey: string; owner: string }, pay: NpcSalePay | null,
): { plan: ConvoyPlan; sale?: NpcSale } | null {
  const seller = npcPayer(from.owner, from.sectorKey);
  const buyer = npcPayer(to.owner, to.sectorKey);
  if (seller === null || buyer === null || seller === buyer || pay?.treasuryOf === undefined || pay.sink()?.factionOp === undefined) return { plan: p };
  // F5 C4 — the seller's markup applies to what it sells by convoy too.
  const unit = Math.max(1, Math.round((npcSaleUnit(p.good, to.sectorKey) * (100 + companyMarkupPct(seller))) / 100));
  const n = Math.min(p.qty, Math.floor(pay.treasuryOf(buyer) / unit));
  return n > 0 ? { plan: { ...p, qty: n }, sale: { buyer, seller, unit } } : null;
}

/** The payment ops for a delivery, and how to take them back. */
export interface NpcSaleSettle {
  ops: PersistOp[];
  /** Total paid by the buyer. */
  cost: number;
  /** The carrier's fee out of it (0 when the seller carries its own). */
  fee: number;
  undo(): void;
}

/**
 * At delivery of `carried` units: the buyer pays `carried × unit`; the
 * carrier (when it isn't the seller) takes its `cut` of the cargo's base
 * value out of that, the seller the rest. 'unpaid' when the buyer can no
 * longer pay (nothing moved); null when nothing is owed.
 */
export function settleNpcSale(
  sale: NpcSale, carried: number, good: GoodId, carrier: { id: string; cut: number }, sink: TradeSink | null,
): NpcSaleSettle | 'unpaid' | null {
  const cost = Math.ceil(carried * sale.unit);
  if (!(cost > 0) || sink?.factionOp === undefined) return null;
  const debit = sink.factionOp(sale.buyer, -cost);
  if (debit === null) return 'unpaid';
  const fee = carrier.id !== sale.seller && carrier.cut > 0 ? Math.min(cost, Math.round(carried * BASE_PRICES[good] * carrier.cut)) : 0;
  const ops = [debit];
  const moved: Array<[string, number]> = [[sale.buyer, -cost]];
  for (const [f, n] of [[carrier.id, fee], [sale.seller, cost - fee]] as const) {
    if (!(n > 0)) continue;
    const op = sink.factionOp(f, n);
    if (op !== null) { ops.push(op); moved.push([f, n]); }
  }
  return {
    ops, cost, fee,
    undo: () => {
      for (const [f, n] of moved) {
        if (n < 0) sink.creditFaction?.(f, -n);
        else sink.spendFaction?.(f, n);
      }
    },
  };
}
