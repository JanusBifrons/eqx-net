/**
 * Contracts C0 — a faction treasury takes part in an atomic save: the move is
 * made in memory and handed back as a row op for the caller's GROUP (never
 * enqueued on its own), and a short treasury moves nothing.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { IPersistenceSink, PersistOp } from '../../core/contracts/IPersistenceSink.js';
import { npcOwner } from '../../shared-types/relations.js';
import { SANDBOX_SECTOR_KEY } from '../rooms/sealedSectors.js';
import { EconomyStore } from './EconomyStore.js';
import { npcOwnerCreditOp } from './stationTaxes.js';
import { setTradeSink, type TradeSink } from './tradeSink.js';

function store(): { s: EconomyStore; enqueued: PersistOp[] } {
  const enqueued: PersistOp[] = [];
  const sink = { enqueue: (op: PersistOp) => enqueued.push(op), enqueueCritical: (op: PersistOp) => enqueued.push(op) } as unknown as IPersistenceSink;
  return { s: new EconomyStore({ persistence: () => sink, now: () => 1000 }), enqueued };
}

function rowOf(op: PersistOp | null): Record<string, number> {
  if (op === null || op.type !== 'ECON_STATE_PUT' || op.key !== 'treasuries') throw new Error('not a treasuries row');
  return JSON.parse(op.payloadJson) as Record<string, number>;
}

describe('treasury ops (contracts C0)', () => {
  afterEach(() => setTradeSink(null));

  it('a credit moves memory and returns the row, without enqueueing it', () => {
    const { s, enqueued } = store();
    const op = s.treasuryOp('core', 250);
    expect(rowOf(op)).toEqual({ core: 250 });
    expect(s.treasury('core')).toBe(250);
    expect(enqueued).toHaveLength(0);
  });

  it('a spend is all-or-nothing', () => {
    const { s } = store();
    s.creditTreasury('core', 100);
    expect(s.treasuryOp('core', -150), 'short').toBeNull();
    expect(s.treasury('core')).toBe(100);
    expect(rowOf(s.treasuryOp('core', -60))).toEqual({ core: 40 });
    expect(s.treasuryOp('core', 0)).toBeNull();
  });

  it('the timer flush still saves the moved money', () => {
    const { s, enqueued } = store();
    s.treasuryOp('core', 70);
    s.flushTreasuries();
    expect(enqueued).toHaveLength(1);
    expect(rowOf(enqueued[0]!)).toEqual({ core: 70 });
  });

  it('a dock owner is paid as an op, and the undo takes it back', () => {
    const { s } = store();
    setTradeSink({
      factionOp: (f: string, d: number) => s.treasuryOp(f, d),
      spendFaction: (f: string, n: number) => s.spendTreasury(f, n),
    } as unknown as TradeSink);
    const pay = npcOwnerCreditOp(npcOwner('core', 'b0'), 300, 'g-1-1');
    expect(rowOf(pay?.op ?? null)).toEqual({ core: 300 });
    pay!.undo();
    expect(s.treasury('core')).toBe(0);
  });

  it('players, wild sides and the sandbox are paid nothing', () => {
    const { s } = store();
    setTradeSink({ factionOp: (f: string, d: number) => s.treasuryOp(f, d) } as unknown as TradeSink);
    expect(npcOwnerCreditOp('player-1', 300, 'g-1-1')).toBeNull();
    expect(npcOwnerCreditOp(npcOwner('robots', 'b0'), 300, 'g-1-1')).toBeNull();
    expect(npcOwnerCreditOp(npcOwner('core', 'b0'), 300, SANDBOX_SECTOR_KEY)).toBeNull();
    expect(npcOwnerCreditOp(npcOwner('core', 'b0'), 0, 'g-1-1')).toBeNull();
    expect(s.treasuryReadout()).toEqual({});
  });
});
