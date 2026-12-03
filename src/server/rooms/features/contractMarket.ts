/**
 * Contracts plan C2 — a player's Freight Dock with open supply contracts
 * buys under contract from any pilot who isn't hostile. Put sells into the
 * dock at the contract's price, paid from the poster's locked escrow; Take is
 * refused (the owner's stock is not for sale). Each good is ONE atomic group:
 * the ship's hold, the dock's hold, the seller's wallet credit and the saved
 * contract book (`StorageService.marketSell` with extra ops). The poster pays
 * exactly what they posted; any cut comes out of the seller's pay (C4).
 */
import type { CargoState } from '../../../shared-types/messages/cargoMessages.js';
import type { CargoMove } from '../../cargo/cargoWindow.js';
import { GOOD_DEFS, GOOD_IDS, type Hold } from '../../../shared-types/goods.js';
import { emptyHold } from '../../../core/cargo/hold.js';
import type { StructureRecord } from '../../structures/StructureRegistry.js';
import type { StorageService } from '../../cargo/StorageService.js';
import { getHoldStore, getWallet } from '../../db/PersistenceWorker.js';
import { getSupplyBook } from '../../economy/SupplyBook.js';
import { auditEvent } from '../../audit/GameplayAuditLog.js';
import { paysRealCredits } from '../sealedSectors.js';
import { contractCutOp, contractCutPct } from '../../economy/contractCut.js';
import type { Relation } from '../../../shared-types/relations.js';
import { audienceKey } from '../../../shared-types/dealAudience.js';

/**
 * Contracts C6 — does this pilot get the contract market at a player's
 * Freight Dock? Everyone but its owner and a hostile does, while it has open
 * contracts: a pilot on the owner's own side sells into them too (owner's
 * call, 2026-12-03), instead of moving goods in and out unpaid.
 */
export function sellsUnderContract(relation: Relation, freightDock: boolean, hasContracts: boolean): boolean {
  return freightDock && hasContracts && relation !== 'self' && relation !== 'hostile';
}

export function contractMarket(
  storage: Pick<StorageService, 'marketSell' | 'dockFreeWeight'>,
  sectorKey: string | null,
  playerId: string,
  entityId: number,
  access: { rec: StructureRecord; shipInstanceId: string; capacity: number },
  move: CargoMove | null,
  /** Who holds this sector (`sectorHeldBy`; null = neutral): takes its cut (C4). */
  holder: string | null = null,
  /** The seller's relation to the dock owner: which deals are open to them (deals D2). */
  relation: Relation = 'neutral',
): CargoState {
  const book = getSupplyBook();
  const dock = access.rec;
  const shipId = access.shipInstanceId;
  if (book === null || dock.uid === undefined || !paysRealCredits(sectorKey)) {
    return { type: 'cargo_state', entityId, open: false, hold: null, used: 0, capacity: 0, ship: null, shipCapacity: 0, message: 'No contracts here.', ...(move ? { ok: false } : {}) };
  }
  let verdict: { ok: boolean; message: string } | undefined;
  if (move !== null && move.dir === 'take') {
    verdict = { ok: false, message: 'This dock only buys, under contract.' };
  } else if (move !== null) {
    const wallet = getWallet();
    let total = 0;
    let units = 0;
    const open = book.openOnDock(dock.uid, relation, playerId);
    for (const g of GOOD_IDS) {
      let asked = move.items.goods?.[g] ?? 0;
      // Deals D2: the best deal open to this pilot first, then the next.
      for (const c of open) {
        if (!(asked > 0) || c.good !== g) continue;
        const ship = getHoldStore().get(shipId)?.hold ?? emptyHold();
        const fit = Math.floor(storage.dockFreeWeight(dock) / Math.max(1e-9, GOOD_DEFS[g].weight));
        const n = Math.min(asked, c.qty, ship.goods[g] ?? 0, fit);
        if (n <= 0) continue;
        const fill = book.fill(dock.uid, g, n, audienceKey(c));
        if (fill === null) continue;
        const cut = contractCutOp(holder, playerId, sectorKey, fill.paid, wallet);
        const net = fill.paid - (cut?.n ?? 0);
        const pay = net > 0 ? wallet.creditDeferred(playerId, net, 'contract_fill') : null;
        const ops = [fill.op];
        if (pay) ops.push(pay);
        if (cut) ops.push(cut.op);
        const moved = storage.marketSell(shipId, playerId, dock, g, n, ops);
        if (moved <= 0) {
          // Nothing moved (n was clamped, so it is all or nothing): put the contract, the pay and the cut back.
          fill.undo();
          if (pay) wallet.debitDeferred(playerId, net, 'contract_fill_undo');
          cut?.undo();
          continue;
        }
        total += net;
        units += n;
        asked -= n;
        auditEvent({ event: 'contract_filled', sector: sectorKey ?? undefined, playerId, owner: dock.owner, good: g, qty: n, credits: net, ...(cut ? { cut: cut.n, cutTo: cut.to } : {}) });
      }
    }
    // A 0¢ deal still delivers (deals D2).
    verdict = units > 0
      ? { ok: true, message: total > 0 ? `Delivered ${units} under contract for ${total}¢.` : `Delivered ${units} under contract.` }
      : { ok: false, message: 'Nothing delivered: the dock is full, the contract is filled, or you hold none of it.' };
  }
  // What the dock wants: each open contract's good, at its price.
  const wanted: Hold = { goods: {}, blueprints: [] };
  const market: NonNullable<CargoState['market']> = { buy: {}, sell: {}, contract: { cutPct: contractCutPct(holder, playerId, sectorKey) } };
  // Deals D2: only the deals open to this pilot; per good the total wanted, at the best price.
  for (const c of book.openOnDock(dock.uid, relation, playerId)) {
    wanted.goods[c.good] = (wanted.goods[c.good] ?? 0) + c.qty;
    if (market.sell[c.good] === undefined) market.sell[c.good] = c.price;
  }
  const ship = getHoldStore().get(shipId)?.hold ?? emptyHold();
  return { type: 'cargo_state', entityId, open: true, hold: wanted, used: 0, capacity: 0, ship, shipCapacity: access.capacity, market, ...(verdict ?? {}) };
}
