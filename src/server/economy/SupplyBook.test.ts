/**
 * Contracts C1 — posting locks the escrow in the SAME atomic group as the
 * saved book; cancelling or expiring returns what is left; the sandbox posts
 * nothing; re-sending the dock's orders unchanged keeps the contract.
 */
import { describe, expect, it } from 'vitest';
import type { IPersistenceSink, PersistOp } from '../../core/contracts/IPersistenceSink.js';
import { SANDBOX_SECTOR_KEY } from '../rooms/sealedSectors.js';
import { applySupplyOrders } from '../rooms/features/supplyOrders.js';
import { SUPPLY_STATE_KEY, SupplyBook, supplyOrdersOf } from './SupplyBook.js';

const HOUR = 3_600_000;

function rig(funds: number) {
  const bal = new Map<string, number>([['p1', funds]]);
  const groups: PersistOp[][] = [];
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
  const sink = { enqueueCritical: (op: PersistOp) => { if (op.type === 'GROUP') groups.push([...op.ops]); } } as unknown as IPersistenceSink;
  const clock = { t: 1000 };
  const book = new SupplyBook(wallet as never, () => sink, () => clock.t);
  return { book, bal, groups, clock };
}

describe('supply contracts book (contracts C1)', () => {
  it('posting locks qty × price and saves the book in the same group', () => {
    const { book, bal, groups } = rig(5000);
    expect(book.post('p1', 'g-1-1', 'dock-a', 'minerals', 50, 40, 24).ok).toBe(true);
    expect(bal.get('p1')).toBe(3000);
    expect(groups).toHaveLength(1);
    const keys = groups[0]!.map((o) => (o.type === 'ECON_STATE_PUT' ? o.key : o.type));
    expect(keys).toEqual([SUPPLY_STATE_KEY, 'wallet:p1']);
    expect(book.get('dock-a', 'minerals')?.qty).toBe(50);
  });

  it('refuses without the credits, twice for one good, or in the sandbox', () => {
    const { book, bal, groups } = rig(1000);
    expect(book.post('p1', 'g-1-1', 'dock-a', 'minerals', 50, 40, 24).ok).toBe(false);
    expect(book.post('p1', SANDBOX_SECTOR_KEY, 'dock-a', 'minerals', 1, 1, 24).ok).toBe(false);
    expect(book.post('p1', 'g-1-1', 'dock-a', 'minerals', 10, 40, 24).ok).toBe(true);
    expect(book.post('p1', 'g-1-1', 'dock-a', 'minerals', 1, 1, 24).ok).toBe(false);
    expect(bal.get('p1')).toBe(600);
    expect(groups).toHaveLength(1);
  });

  it('cancelling returns the escrow; expiry returns it at the end time', () => {
    const { book, bal, clock } = rig(5000);
    book.post('p1', 'g-1-1', 'dock-a', 'minerals', 10, 100, 1);
    book.post('p1', 'g-1-1', 'dock-a', 'ice', 10, 50, 2);
    expect(bal.get('p1')).toBe(3500);
    expect(book.close('dock-a', 'minerals', 'cancelled')).toBe(true);
    expect(bal.get('p1')).toBe(4500);
    clock.t += HOUR;
    expect(book.expire()).toBe(0);
    clock.t += HOUR;
    expect(book.expire()).toBe(1);
    expect(bal.get('p1')).toBe(5000);
    expect(book.onDock('dock-a')).toHaveLength(0);
  });

  it('C7: a lost dock ends every contract on it and returns the escrow', () => {
    const { book, bal } = rig(5000);
    book.post('p1', 'g-1-1', 'dock-a', 'minerals', 10, 100, 24);
    book.post('p1', 'g-1-1', 'dock-a', 'ice', 10, 50, 24);
    book.post('p1', 'g-1-1', 'dock-b', 'fuel', 10, 10, 24);
    expect(bal.get('p1')).toBe(3400);
    expect(book.closeDock('dock-a')).toBe(2);
    expect(bal.get('p1')).toBe(4900);
    expect(book.hasDock('dock-a')).toBe(false);
    expect(book.hasDock('dock-b')).toBe(true);
  });

  it('D1: one good carries a public deal and an allies deal side by side; 0¢ locks nothing', () => {
    const { book, bal, groups } = rig(5000);
    expect(book.post('p1', 'g-1-1', 'dock-a', 'minerals', 50, 40, 24).ok).toBe(true);
    expect(book.post('p1', 'g-1-1', 'dock-a', 'minerals', 99999, 0, 24, { audience: 'allies' }).ok).toBe(true);
    expect(book.post('p1', 'g-1-1', 'dock-a', 'minerals', 5, 1, 24, { audience: 'allies' }).ok).toBe(false);
    expect(bal.get('p1')).toBe(3000);
    expect(groups[1]!.map((o) => (o.type === 'ECON_STATE_PUT' ? o.key : o.type))).toEqual([SUPPLY_STATE_KEY]);
    expect(book.get('dock-a', 'minerals')?.price).toBe(40);
    expect(book.get('dock-a', 'minerals', 'allies')?.qty).toBe(99999);
    expect(book.close('dock-a', 'minerals', 'cancelled', 'allies')).toBe(true);
    expect(bal.get('p1')).toBe(3000);
  });

  it('D1: deals survive a restart and a resend keeps each one by its audience', () => {
    const a = rig(5000);
    a.book.post('p1', 'g-1-1', 'dock-a', 'fuel', 10, 0, 24, { audience: 'pilots', pilots: ['bex', 'juno'] });
    a.book.post('p1', 'g-1-1', 'dock-a', 'fuel', 10, 5, 24);
    const b = rig(0);
    const row = a.book.rowOp();
    b.book.hydrate(row.type === 'ECON_STATE_PUT' ? row.payloadJson : null);
    expect(b.book.get('dock-a', 'fuel', 'pilots:bex,juno')?.pilots).toEqual(['bex', 'juno']);
    const orders = supplyOrdersOf(b.book, 'dock-a', 1000);
    expect(applySupplyOrders(b.book, 'p1', 'g-1-1', 'dock-a', orders)).toBeNull();
    expect(b.book.onDock('dock-a')).toHaveLength(2);
    expect(applySupplyOrders(b.book, 'p1', 'g-1-1', 'dock-a', orders.filter((o) => o.audience === undefined))).toBeNull();
    expect(b.book.onDock('dock-a').map((c) => c.audience ?? 'all')).toEqual(['all']);
  });

  it('a saved book comes back after a restart', () => {
    const a = rig(5000);
    a.book.post('p1', 'g-1-1', 'dock-a', 'minerals', 10, 100, 3);
    const row = a.book.rowOp();
    const b = rig(0);
    b.book.hydrate(row.type === 'ECON_STATE_PUT' ? row.payloadJson : null);
    expect(b.book.get('dock-a', 'minerals')).toMatchObject({ poster: 'p1', qty: 10, price: 100 });
    expect(supplyOrdersOf(b.book, 'dock-a', 1000)).toEqual([{ good: 'minerals', mode: 'import', level: 10, price: 100, hours: 3 }]);
  });

  it('the dock panel re-sending its orders keeps an unchanged contract and replaces a changed one', () => {
    const { book, bal, groups } = rig(5000);
    const order = { good: 'minerals' as const, mode: 'import' as const, level: 10, price: 100 };
    expect(applySupplyOrders(book, 'p1', 'g-1-1', 'dock-a', [order])).toBeNull();
    expect(applySupplyOrders(book, 'p1', 'g-1-1', 'dock-a', [order])).toBeNull();
    expect(groups).toHaveLength(1);
    applySupplyOrders(book, 'p1', 'g-1-1', 'dock-a', [{ ...order, price: 120 }]);
    expect(bal.get('p1')).toBe(3800);
    applySupplyOrders(book, 'p1', 'g-1-1', 'dock-a', []);
    expect(bal.get('p1')).toBe(5000);
    expect(applySupplyOrders(book, 'p1', 'g-1-1', 'dock-a', [{ ...order, level: 1000 }])).toMatch(/You need/);
  });

  it('C5: a resend with a stale (larger) amount keeps a contract that is being filled', () => {
    const { book, bal } = rig(5000);
    const order = { good: 'minerals' as const, mode: 'import' as const, level: 10, price: 100 };
    applySupplyOrders(book, 'p1', 'g-1-1', 'dock-a', [order]);
    book.fill('dock-a', 'minerals', 4);
    applySupplyOrders(book, 'p1', 'g-1-1', 'dock-a', [order]);
    expect(book.get('dock-a', 'minerals')?.qty).toBe(6);
    expect(bal.get('p1')).toBe(4000);
  });
});
