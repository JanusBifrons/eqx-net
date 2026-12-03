/**
 * Factions F5 C2 — a convoy between two NPC factions is a sale: the buyer
 * pays the seller on delivery from its treasury (the load cut to what it can
 * pay; none if it can't pay for one unit), a carrier's fee comes out of the
 * seller's takings, and no money moves inside one faction.
 */
import { describe, expect, it } from 'vitest';
import type { PersistOp } from '../../core/contracts/IPersistenceSink.js';
import { BASE_PRICES } from '../../shared-types/economy.js';
import { MINOR_FACTIONS } from '../../shared-types/factions.js';
import { npcSaleUnit, priceNpcSale, settleNpcSale } from './npcConvoySale.js';
import type { TradeSink } from './tradeSink.js';

const [A, B, C] = MINOR_FACTIONS.filter((f) => f.specialty !== 'raider').map((f) => f.id) as [string, string, string];
const SECTOR = 'sol-prime';
const OP = { type: 'ECON_STATE_PUT', key: 'treasuries', payloadJson: '{}', ts: 0 } as PersistOp;

function bank(start: Record<string, number>) {
  const t = new Map(Object.entries(start));
  const sink = {
    factionOp: (f: string, d: number) => {
      const have = t.get(f) ?? 0;
      if (d < 0 && have < -d) return null;
      t.set(f, have + d);
      return OP;
    },
    creditFaction: (f: string, n: number) => { t.set(f, (t.get(f) ?? 0) + n); },
    spendFaction: (f: string, n: number) => { const h = t.get(f) ?? 0; if (h < n) return false; t.set(f, h - n); return true; },
  } as unknown as TradeSink;
  return { t, pay: { sink: () => sink, treasuryOf: (f: string) => t.get(f) ?? 0 }, sink };
}

const plan = (qty: number) => ({ from: 'x', to: 'y', good: 'alloy' as const, qty });
const end = (faction: string, base = 'b') => ({ sectorKey: SECTOR, owner: `npc:${faction}:${base}` });

describe('NPC convoys are sales (F5 C2)', () => {
  it('cuts the load to what the buyer can pay; a buyer that cannot pay for one unit gets no convoy', () => {
    const unit = npcSaleUnit('alloy', SECTOR);
    const { pay } = bank({ [B]: unit * 7 + 1 });
    expect(priceNpcSale(plan(20), end(A), end(B), pay)).toEqual({ plan: plan(7), sale: { buyer: B, seller: A, unit } });
    expect(priceNpcSale(plan(20), end(A), end(C), pay), 'broke buyer').toBeNull();
  });

  it('no money moves inside one faction, with a side that keeps no treasury, or with no economy', () => {
    const { pay } = bank({ [A]: 1e6, [B]: 1e6 });
    expect(priceNpcSale(plan(20), end(A, 'one'), end(A, 'two'), pay)).toEqual({ plan: plan(20) });
    expect(priceNpcSale(plan(20), end(A), end('robots'), pay)).toEqual({ plan: plan(20) });
    expect(priceNpcSale(plan(20), end(A), end(B), null)).toEqual({ plan: plan(20) });
    expect(priceNpcSale(plan(20), end(A), end(B), { sink: () => null })).toEqual({ plan: plan(20) });
  });

  it('on delivery the buyer pays; the carrier takes its fee out of the seller\'s takings; nothing comes from nowhere', () => {
    const { t, sink } = bank({ [B]: 10_000 });
    const sale = { buyer: B, seller: A, unit: 30 };
    const r = settleNpcSale(sale, 10, 'alloy', { id: C, cut: 0.1 }, sink);
    expect(r).not.toBe('unpaid');
    const s = r as Exclude<typeof r, 'unpaid' | null>;
    const fee = Math.round(10 * BASE_PRICES.alloy * 0.1);
    expect(s.cost).toBe(300);
    expect(s.fee).toBe(fee);
    expect(t.get(B)).toBe(10_000 - 300);
    expect(t.get(C)).toBe(fee);
    expect(t.get(A)).toBe(300 - fee);
    expect(s.ops).toHaveLength(3);
    s.undo();
    expect([t.get(A), t.get(B), t.get(C)], 'undone when the unload is not committed').toEqual([0, 10_000, 0]);
  });

  it('a seller carrying its own goods keeps it all; a buyer gone broke since planning leaves the goods unpaid', () => {
    const { t, sink } = bank({ [B]: 100 });
    const own = settleNpcSale({ buyer: B, seller: A, unit: 10 }, 5, 'alloy', { id: A, cut: 0.2 }, sink);
    expect(own).not.toBe('unpaid');
    expect(t.get(A)).toBe(50);
    expect(settleNpcSale({ buyer: B, seller: A, unit: 10 }, 6, 'alloy', { id: A, cut: 0 }, sink)).toBe('unpaid');
    expect(t.get(B), 'nothing taken').toBe(50);
  });
});
