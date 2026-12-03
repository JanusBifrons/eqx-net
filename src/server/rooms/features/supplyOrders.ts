/**
 * Contracts plan C1 — the priced half of a Freight Dock's standing orders.
 * `set_freight_orders` carries the owner's whole list (last order per good
 * wins); an order with a `price` is a supply contract and lives in the
 * `SupplyBook` (escrowed, saved with the wallet), never in `freightOrders`
 * (which convoys fill at regional prices). Re-sending an unchanged contract
 * keeps it; a missing one, or one at a new price, is cancelled (its escrow
 * returned) and a new one posted. The amount is NOT compared: the panel's copy
 * goes stale as pilots deliver (C5), so a resend with an older, larger amount
 * must not cancel a contract that is being filled.
 */
import { SUPPLY_DEFAULT_HOURS, type FreightOrder } from '../../../shared-types/messages/cargoMessages.js';
import type { SupplyBook } from '../../economy/SupplyBook.js';
import { audienceKey } from '../../../shared-types/dealAudience.js';

/** Brings the dock's contracts in line with the owner's priced orders. Returns
 *  the first refusal (e.g. not enough credits), or null. */
export function applySupplyOrders(
  book: SupplyBook, owner: string, sectorKey: string | null, dockUid: string, priced: readonly FreightOrder[],
): string | null {
  for (const c of book.onDock(dockUid)) {
    // Deals D1: a contract is one good for one audience.
    const o = priced.find((p) => p.good === c.good && audienceKey(p) === audienceKey(c));
    if (o === undefined || o.price !== c.price || c.poster !== owner) book.close(dockUid, c.good, 'cancelled', audienceKey(c));
  }
  let refusal: string | null = null;
  for (const o of priced) {
    if (o.price === undefined || book.get(dockUid, o.good, audienceKey(o)) !== undefined) continue;
    const v = book.post(owner, sectorKey, dockUid, o.good, o.level, o.price, o.hours ?? SUPPLY_DEFAULT_HOURS, o);
    if (!v.ok && refusal === null) refusal = v.message;
  }
  return refusal;
}
