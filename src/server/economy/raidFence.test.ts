/**
 * Factions F6 R7 — the fence: a raider hideout's loot is spare stock like any
 * base's, so it leaves by a normal convoy sale to a company that needs it,
 * and the buyer's money lands in the band's treasury (owner pick: any company
 * that needs the goods). The goods its raid yard builds gunships from are
 * kept, not sold. Nothing here is new code: the F5 convoy sale, locked for
 * a hideout.
 */
import { describe, expect, it } from 'vitest';
import { MILITARY_BASE_ID } from '../../core/bases/galaxyBases.js';
import { matchConvoys, type BaseTradeView } from '../../core/economy/convoys.js';
import type { PersistOp } from '../../core/contracts/IPersistenceSink.js';
import { MINOR_FACTIONS } from '../../shared-types/factions.js';
import { npcOwner } from '../../shared-types/relations.js';
import { isCompanyFaction } from './factionTurn.js';
import { priceNpcSale, settleNpcSale } from './npcConvoySale.js';
import type { TradeSink } from './tradeSink.js';

const BAND = MINOR_FACTIONS.find((f) => f.specialty === 'raider')!.id;
const COMPANY = MINOR_FACTIONS.find((f) => isCompanyFaction(f.id))!.id;
const SECTOR = 'sol-prime';
const HIDEOUT = `${SECTOR}|${npcOwner(BAND, MILITARY_BASE_ID)}`;
const BUYER = `${SECTOR}|${npcOwner(COMPANY, 'b')}`;
const OP = { type: 'ECON_STATE_PUT', key: 'treasuries', payloadJson: '{}', ts: 0 } as PersistOp;

const view = (key: string, over: Partial<BaseTradeView>): BaseTradeView => ({ key, sectorKey: SECTOR, stock: {}, freeCapacity: 100_000, uses: {}, makes: {}, ...over });
const OPTS = { haulerCapacity: 736, maxConvoys: 10, hops: () => 1 };

describe('the fence (F6 R7)', () => {
  it('a hideout\'s stolen goods are spare stock: a convoy is planned to a company that needs them', () => {
    const hideout = view(HIDEOUT, { stock: { consumer_goods: 300, electronics: 40 }, uses: { electronics: 4 } });
    const buyer = view(BUYER, { uses: { consumer_goods: 10, electronics: 10 } });
    const plans = matchConvoys([hideout, buyer], OPTS);
    expect(plans.some((p) => p.from === HIDEOUT && p.to === BUYER && p.good === 'consumer_goods')).toBe(true);
    expect(plans.some((p) => p.from === HIDEOUT && p.good === 'electronics'), 'what the raid yard builds from is kept').toBe(false);
  });

  it('the sale is paid by the company into the band\'s treasury', () => {
    const t = new Map<string, number>([[COMPANY, 50_000]]);
    const sink = {
      factionOp: (f: string, d: number) => { const h = t.get(f) ?? 0; if (d < 0 && h < -d) return null; t.set(f, h + d); return OP; },
      creditFaction: (f: string, n: number) => { t.set(f, (t.get(f) ?? 0) + n); },
    } as unknown as TradeSink;
    const plan = { from: HIDEOUT, to: BUYER, good: 'consumer_goods' as const, qty: 20 };
    const priced = priceNpcSale(plan, { sectorKey: SECTOR, owner: npcOwner(BAND, MILITARY_BASE_ID) }, { sectorKey: SECTOR, owner: npcOwner(COMPANY, 'b') }, { sink: () => sink, treasuryOf: (f) => t.get(f) ?? 0 });
    expect(priced?.sale).toMatchObject({ seller: BAND, buyer: COMPANY });
    const r = settleNpcSale(priced!.sale!, 20, 'consumer_goods', { id: BAND, cut: 0 }, sink);
    expect(r).not.toBe('unpaid');
    expect(t.get(BAND)!, 'the band is paid').toBeGreaterThan(0);
    expect((t.get(BAND) ?? 0) + (t.get(COMPANY) ?? 0), 'money only moves').toBe(50_000);
  });
});
