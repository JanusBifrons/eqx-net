import { describe, it, expect } from 'vitest';
import { SectorAttention, type AttentionChange } from './SectorAttention.js';

function room(players = 0) {
  return { players, playerCount() { return this.players; } };
}

function setup() {
  const rooms = new Map([['a', room()], ['b', room()], ['c', room()]]);
  const inbound: string[] = [];
  const changes: AttentionChange[] = [];
  const att = new SectorAttention({
    rooms,
    forEachInboundSector: (visit) => { for (const k of inbound) visit(k); },
    playerStickyMs: 30_000,
    onChange: (c) => changes.push(c),
  });
  return { rooms, inbound, changes, att };
}

describe('SectorAttention', () => {
  it('a sector with a present player is awake for "players"', () => {
    const { rooms, att } = setup();
    rooms.get('a')!.players = 1;
    att.tick(0);
    expect(att.reasonOf('a')).toBe('players');
    expect(att.reasonOf('b')).toBeNull();
  });

  it('stays awake for the playerStickyMs window after the player leaves (reconnect flap)', () => {
    const { rooms, att } = setup();
    rooms.get('a')!.players = 1;
    att.tick(0);
    rooms.get('a')!.players = 0;
    att.tick(29_999);
    expect(att.reasonOf('a')).toBe('recent-players');
    att.tick(30_000);
    expect(att.reasonOf('a')).toBeNull();
  });

  it('an inbound player keeps the destination awake', () => {
    const { inbound, att } = setup();
    inbound.push('b', 'b');
    att.tick(0);
    expect(att.reasonOf('b')).toBe('inbound');
    inbound.length = 0;
    att.tick(1);
    expect(att.reasonOf('b')).toBeNull();
  });

  it('a recent fight with no player there lets the sector sleep: the dice settle it (C10d)', () => {
    const rooms = new Map([['c', { playerCount: () => 0, recentCombat: () => ({ shipsDestroyed: 1 }) as never }]]);
    const att = new SectorAttention({ rooms, forEachInboundSector: () => {}, playerStickyMs: 30_000 });
    att.tick(0);
    expect(att.reasonOf('c')).toBeNull();
  });

  it('an unknown sector is never asleep', () => {
    const { att } = setup();
    expect(att.isAwake('nowhere')).toBe(true);
  });

  it('reports sleepers at boot, then only state changes, with the awake count', () => {
    const { rooms, changes, att } = setup();
    rooms.get('a')!.players = 1;
    att.tick(0);
    expect(changes.map((c) => c.sectorKey)).toEqual(['b', 'c']);
    expect(changes[0]).toMatchObject({ awake: false, reason: null, awakeCount: 1, total: 3 });
    changes.length = 0;
    att.tick(1); // nothing changed
    expect(changes).toHaveLength(0);
    rooms.get('b')!.players = 2;
    att.tick(2);
    expect(changes).toEqual([{ sectorKey: 'b', awake: true, reason: 'players', awakeCount: 2, total: 3 }]);
    changes.length = 0;
    rooms.get('a')!.players = 0;
    att.tick(3); // players → recent-players: still awake, no report
    expect(changes).toHaveLength(0);
  });
});
