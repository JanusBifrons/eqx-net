/**
 * Contracts C2 — a pilot fills a supply contract at the poster's dock: the
 * goods, the seller's pay (out of escrow) and the saved book go in ONE group;
 * a partial fill keeps the rest of the contract; a failed move undoes the
 * fill and the pay; Take is refused; sealed sectors trade nothing. C4: the
 * sector holder's cut comes out of the seller's pay, in the same group.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IPersistenceSink, PersistOp } from '../../../core/contracts/IPersistenceSink.js';
import type { StructureRecord } from '../../structures/StructureRegistry.js';
import { SANDBOX_SECTOR_KEY } from '../sealedSectors.js';
import { SUPPLY_STATE_KEY, SupplyBook, setSupplyBook } from '../../economy/SupplyBook.js';
import { setTradeSink, type TradeSink } from '../../economy/tradeSink.js';
import { DEFAULT_FACTION_POLICY, NPC_CONTRACT_CUT_PCT } from '../../../shared-types/factionPolicy.js';

const bal = new Map<string, number>();
const shipGoods: Record<string, number> = {};
const wallet = {
  debitDeferred: (p: string, n: number): PersistOp | null => {
    if ((bal.get(p) ?? 0) < n) return null;
    bal.set(p, (bal.get(p) ?? 0) - n);
    return { type: 'ECON_STATE_PUT', key: `wallet:${p}`, payloadJson: '-' + n, ts: 0 };
  },
  creditDeferred: (p: string, n: number): PersistOp | null => {
    bal.set(p, (bal.get(p) ?? 0) + n);
    return { type: 'ECON_STATE_PUT', key: `wallet:${p}`, payloadJson: '+' + n, ts: 0 };
  },
};
vi.mock('../../db/PersistenceWorker.js', () => ({
  getWallet: () => wallet,
  getHoldStore: () => ({ get: () => ({ hold: { goods: shipGoods, blueprints: [] } }) }),
}));

const { contractMarket, sellsUnderContract } = await import('./contractMarket.js');

const dock = { uid: 'dock-a', owner: 'poster', kind: 'freight_dock' } as unknown as StructureRecord;
const access = { rec: dock, shipInstanceId: 'ship-1', capacity: 100 };

function rig(opts: { moves?: boolean; free?: number } = {}) {
  bal.clear();
  bal.set('poster', 10_000);
  for (const k of Object.keys(shipGoods)) delete shipGoods[k];
  const groups: PersistOp[][] = [];
  const sink = { enqueueCritical: (op: PersistOp) => { if (op.type === 'GROUP') groups.push([...op.ops]); } } as unknown as IPersistenceSink;
  const book = new SupplyBook(wallet, () => sink, () => 1000);
  setSupplyBook(book);
  const sells: Array<{ n: number; ops: readonly PersistOp[] }> = [];
  const storage = {
    dockFreeWeight: () => opts.free ?? 1e6,
    marketSell: (_s: string, _o: string, _d: StructureRecord, _g: string, n: number, ops: readonly PersistOp[]) => {
      if (opts.moves === false) return 0;
      sells.push({ n, ops });
      return n;
    },
  };
  return { book, groups, sells, storage };
}

const put = (minerals: number) => ({ dir: 'put' as const, items: { goods: { minerals }, blueprints: [] } }) as never;

describe('who sells under contract (contracts C6)', () => {
  it('everyone but the owner and a hostile, at a dock with open contracts', () => {
    expect(sellsUnderContract('friendly', true, true)).toBe(true);
    expect(sellsUnderContract('allied', true, true)).toBe(true);
    expect(sellsUnderContract('neutral', true, true)).toBe(true);
    expect(sellsUnderContract('self', true, true)).toBe(false);
    expect(sellsUnderContract('hostile', true, true)).toBe(false);
    expect(sellsUnderContract('friendly', true, false)).toBe(false);
    expect(sellsUnderContract('friendly', false, true)).toBe(false);
  });
});

describe('selling into deals (deals D2)', () => {
  beforeEach(() => setSupplyBook(null));

  it('a stranger sees only the public deal; an ally sees both, best price first', () => {
    const { book, storage } = rig();
    book.post('poster', 'g-1-1', 'dock-a', 'minerals', 50, 40, 24);
    book.post('poster', 'g-1-1', 'dock-a', 'minerals', 100, 55, 24, { audience: 'allies' });
    const stranger = contractMarket(storage, 'g-1-1', 'seller', 7, access, null, null, 'neutral');
    expect(stranger.hold?.goods.minerals).toBe(50);
    expect(stranger.market?.sell.minerals).toBe(40);
    const ally = contractMarket(storage, 'g-1-1', 'seller', 7, access, null, null, 'allied');
    expect(ally.hold?.goods.minerals).toBe(150);
    expect(ally.market?.sell.minerals).toBe(55);
  });

  it('fills the best deal first, then the next; each is its own group', () => {
    const { book, sells, storage } = rig();
    book.post('poster', 'g-1-1', 'dock-a', 'minerals', 50, 40, 24);
    book.post('poster', 'g-1-1', 'dock-a', 'minerals', 10, 55, 24, { audience: 'allies' });
    shipGoods.minerals = 30;
    const res = contractMarket(storage, 'g-1-1', 'seller', 7, access, put(30), null, 'allied');
    expect(res.ok).toBe(true);
    expect(sells.map((x) => x.n)).toEqual([10, 20]);
    expect(bal.get('seller')).toBe(10 * 55 + 20 * 40);
    expect(book.get('dock-a', 'minerals', 'allies')).toBeUndefined();
    expect(book.get('dock-a', 'minerals')?.qty).toBe(30);
  });

  it('a 0¢ deal for named pilots delivers without pay; others cannot use it', () => {
    const { book, sells, storage } = rig();
    book.post('poster', 'g-1-1', 'dock-a', 'minerals', 99999, 0, 24, { audience: 'pilots', pilots: ['seller'] });
    shipGoods.minerals = 20;
    expect(contractMarket(storage, 'g-1-1', 'other', 7, access, put(20), null, 'allied').ok).toBe(false);
    const res = contractMarket(storage, 'g-1-1', 'seller', 7, access, put(20), null, 'neutral');
    expect(res.ok).toBe(true);
    expect(res.message).toBe('Delivered 20 under contract.');
    expect(sells.map((x) => x.n)).toEqual([20]);
    expect(bal.get('seller') ?? 0).toBe(0);
    expect(book.hasDockFor('dock-a', 'neutral', 'seller')).toBe(true);
    expect(book.hasDockFor('dock-a', 'neutral', 'other')).toBe(false);
  });
});

describe('filling a supply contract (contracts C2)', () => {
  beforeEach(() => setSupplyBook(null));

  it('pays the seller from escrow in the same group as the goods and the book', () => {
    const { book, sells, storage } = rig();
    book.post('poster', 'g-1-1', 'dock-a', 'minerals', 50, 40, 24);
    shipGoods.minerals = 20;
    const res = contractMarket(storage, 'g-1-1', 'seller', 7, access, put(20));
    expect(res.ok).toBe(true);
    expect(bal.get('seller')).toBe(800);
    expect(bal.get('poster')).toBe(8000);
    expect(sells).toHaveLength(1);
    const keys = sells[0]!.ops.map((o) => (o.type === 'ECON_STATE_PUT' ? o.key : o.type));
    expect(keys).toEqual([SUPPLY_STATE_KEY, 'wallet:seller']);
    expect(book.get('dock-a', 'minerals')?.qty).toBe(30);
    expect(res.hold?.goods.minerals).toBe(30);
    expect(res.market?.sell.minerals).toBe(40);
  });

  it('clamps to the contract, the ship stock and the dock room; filling it closes it', () => {
    const { book, storage, sells } = rig({ free: 1e6 });
    book.post('poster', 'g-1-1', 'dock-a', 'minerals', 5, 10, 24);
    shipGoods.minerals = 3;
    contractMarket(storage, 'g-1-1', 'seller', 7, access, put(99));
    expect(sells[0]!.n).toBe(3);
    shipGoods.minerals = 99;
    contractMarket(storage, 'g-1-1', 'seller', 7, access, put(99));
    expect(sells[1]!.n).toBe(2);
    expect(book.get('dock-a', 'minerals')).toBeUndefined();
    expect(book.hasDock('dock-a')).toBe(false);
    expect(bal.get('seller')).toBe(50);
  });

  it('a move that fails puts the contract and the pay back', () => {
    const { book, storage } = rig({ moves: false });
    book.post('poster', 'g-1-1', 'dock-a', 'minerals', 10, 10, 24);
    shipGoods.minerals = 10;
    const res = contractMarket(storage, 'g-1-1', 'seller', 7, access, put(10));
    expect(res.ok).toBe(false);
    expect(book.get('dock-a', 'minerals')?.qty).toBe(10);
    expect(bal.get('seller') ?? 0).toBe(0);
  });

  it('refuses Take and trades nothing in the sandbox', () => {
    const { book, storage, sells } = rig();
    book.post('poster', 'g-1-1', 'dock-a', 'minerals', 10, 10, 24);
    const take = contractMarket(storage, 'g-1-1', 'seller', 7, access, { dir: 'take', items: { goods: { minerals: 1 }, blueprints: [] } } as never);
    expect(take.ok).toBe(false);
    shipGoods.minerals = 10;
    const sealed = contractMarket(storage, SANDBOX_SECTOR_KEY, 'seller', 7, access, put(10));
    expect(sealed.open).toBe(false);
    expect(sells).toHaveLength(0);
  });

  it('C4: the sector holder takes its cut out of the seller pay, in the same group', () => {
    const { book, sells, storage } = rig();
    setTradeSink({ policyOf: (f: string) => ({ ...DEFAULT_FACTION_POLICY, contractCut: f === 'lord' ? 10 : 0 }) } as unknown as TradeSink);
    try {
      book.post('poster', 'g-1-1', 'dock-a', 'minerals', 50, 40, 24);
      shipGoods.minerals = 10;
      contractMarket(storage, 'g-1-1', 'seller', 7, access, put(10), 'lord');
      expect(bal.get('seller')).toBe(360);
      expect(bal.get('lord')).toBe(40);
      expect(contractMarket(storage, 'g-1-1', 'seller', 7, access, null, 'lord').market?.contract).toEqual({ cutPct: 10 });
      const keys = sells[0]!.ops.map((o) => (o.type === 'ECON_STATE_PUT' ? o.key : o.type));
      expect(keys).toEqual([SUPPLY_STATE_KEY, 'wallet:seller', 'wallet:lord']);
      // Delivering in your own sector: no cut.
      contractMarket(storage, 'g-1-1', 'lord', 7, access, put(10), 'lord');
      expect(bal.get('lord')).toBe(440);
    } finally { setTradeSink(null); }
  });

  it('C4: an NPC power takes its fixed cut into its treasury; a failed move gives it back', () => {
    const treasury = new Map<string, number>();
    setTradeSink({
      factionOp: (f: string, d: number) => { treasury.set(f, (treasury.get(f) ?? 0) + d); return { type: 'ECON_STATE_PUT', key: 'treasuries', payloadJson: '', ts: 0 }; },
      spendFaction: (f: string, d: number) => { treasury.set(f, (treasury.get(f) ?? 0) - d); return true; },
    } as unknown as TradeSink);
    try {
      const ok = rig();
      ok.book.post('poster', 'g-1-1', 'dock-a', 'minerals', 50, 100, 24);
      shipGoods.minerals = 10;
      contractMarket(ok.storage, 'g-1-1', 'seller', 7, access, put(10), 'traders');
      expect(treasury.get('traders')).toBe(10 * NPC_CONTRACT_CUT_PCT);
      expect(bal.get('seller')).toBe(1000 - 10 * NPC_CONTRACT_CUT_PCT);
      const bad = rig({ moves: false });
      treasury.clear();
      bad.book.post('poster', 'g-1-1', 'dock-a', 'minerals', 50, 100, 24);
      shipGoods.minerals = 10;
      contractMarket(bad.storage, 'g-1-1', 'seller', 7, access, put(10), 'traders');
      expect(treasury.get('traders')).toBe(0);
      expect(bal.get('seller') ?? 0).toBe(0);
    } finally { setTradeSink(null); }
  });
});
