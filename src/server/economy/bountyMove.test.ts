/**
 * Factions F5 C7 — the bounty move: a company whose convoys a pilot hit in
 * the last hour puts a share of its treasury on them (the bounty board, paid
 * from its treasury), latest raider first; a refused pilot is forgotten.
 */
import { describe, expect, it } from 'vitest';
import type { IPersistenceSink, PersistOp } from '../../core/contracts/IPersistenceSink.js';
import { pvpBountyCost } from '../../shared-types/contracts.js';
import { BountyBoard } from './BountyBoard.js';
import { bountyAmount, bountyMove, COMPANY_BOUNTY_MAX, COMPANY_BOUNTY_MIN, RAID_MEMORY_MS } from './bountyMove.js';
import { Wallet } from './Wallet.js';

const OP = { type: 'ECON_STATE_PUT', key: 'treasuries', payloadJson: '{}', ts: 0 } as PersistOp;

function rig(levels: Record<string, number>, raids: Array<[string, number]>) {
  const sink = { enqueueCritical: () => undefined } as unknown as IPersistenceSink;
  const board = new BountyBoard(new Wallet({ persistence: () => sink }), () => sink, {
    maxShipLevel: (p) => levels[p] ?? 0, nameOf: (p) => p.toUpperCase(), lastSectorOf: () => null,
  }, () => 0);
  const memory = new Map(raids);
  const notices: string[] = [];
  let treasury = 10_000;
  const move = bountyMove({
    board: () => board,
    raiders: (_c, since) => [...memory].filter(([, t]) => t >= since).sort((a, b) => b[1] - a[1]).map(([p]) => p),
    forget: (_c, p) => { memory.delete(p); },
    spend: (_c, n) => (treasury < n ? null : ((treasury -= n), OP)),
    nameOf: () => 'Kestrel',
    room: { broadcastWorldNotice: (n) => { notices.push(n.message); } },
  });
  const look = (nowMs: number, isCompany = true) => ({ faction: 'kestrel', treasury, isPower: false, isCompany, isRaider: false, nowMs });
  return { board, move, look, memory, notices, treasury: () => treasury };
}

describe('the bounty move (F5 C7)', () => {
  it('a tenth of the treasury, in hundreds, between the floor and the cap', () => {
    expect(bountyAmount(10_000)).toBe(1000);
    expect(bountyAmount(100)).toBe(COMPANY_BOUNTY_MIN);
    expect(bountyAmount(10_000_000)).toBe(COMPANY_BOUNTY_MAX);
  });

  it('posts on the latest raider it can, paid from its treasury, and tells everyone', () => {
    const now = 2 * RAID_MEMORY_MS;
    const t = rig({ vex: 5, low: 1 }, [['vex', now - 10], ['low', now - 5], ['old', now - RAID_MEMORY_MS - 1]]);
    expect(t.move.canDo(t.look(now, false)), 'companies only').toBe(false);
    expect(t.move.canDo(t.look(now))).toBe(true);
    expect(t.move.act(t.look(now))).toBe(true);
    expect(t.board.amountOf('vex', 'kestrel')).toBe(1000);
    expect(t.treasury()).toBe(10_000 - pvpBountyCost(1000));
    expect(t.notices).toEqual(['Kestrel has put a 1000¢ bounty on VEX for raiding its convoys!']);
    expect([...t.memory.keys()], 'the refused low-level pilot and the bountied one are forgotten').toEqual(['old']);
    expect(t.move.canDo(t.look(now)), 'an hour-old raid is too old').toBe(false);
  });

  it('nothing to do with no recent raider or no money', () => {
    const t = rig({ vex: 5 }, []);
    expect(t.move.canDo(t.look(1e6))).toBe(false);
    const r = rig({ vex: 5 }, [['vex', 1e6]]);
    expect(r.move.canDo({ ...r.look(1e6), treasury: 100 })).toBe(false);
  });
});
