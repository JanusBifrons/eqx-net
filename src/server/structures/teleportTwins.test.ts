/**
 * Cold sectors C8: a teleporter builds its far end's cold sector only when it
 * is used. An empty alien gate on its timetable never keeps a neighbour warm.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const warmed: string[] = [];
vi.mock('../teleport/TeleportBroker.js', () => ({
  getTeleportBroker: () => ({ warm: (k: string) => warmed.push(k) }),
}));

import { warmColdTwin } from './teleportTwins.js';
import { spawnRoom } from '../livingworld/spawnRoom.js';
import type { StructureRecord } from './StructureRegistry.js';

const rec = (r: Partial<StructureRecord>) => r as StructureRecord;

describe('cold sectors C8: warming a teleporter far end', () => {
  beforeEach(() => { warmed.length = 0; });

  it('an alien gate with nobody aboard warms nothing; with a ship it warms its neighbour', () => {
    const gate = rec({ kind: 'alien_gate', alienNeighbour: 'b' });
    warmColdTwin(gate, 'a', 0);
    expect(warmed).toEqual([]);
    warmColdTwin(gate, 'a', 2);
    expect(warmed).toEqual(['b']);
  });

  it('a built pad warms its partner sector when it fires, ships aboard or not', () => {
    warmColdTwin(rec({ kind: 'teleporter', tpPartner: { sectorKey: 'c', uid: 'u' } as StructureRecord['tpPartner'] }), 'a', 0);
    expect(warmed).toEqual(['c']);
  });

  it('a pad paired inside its own sector, or with no far end, warms nothing', () => {
    warmColdTwin(rec({ kind: 'teleporter', tpPartner: { sectorKey: 'a', uid: 'u' } as StructureRecord['tpPartner'] }), 'a', 1);
    warmColdTwin(rec({ kind: 'teleporter' }), 'a', 1);
    expect(warmed).toEqual([]);
  });
});

describe('cold sectors C8: a director spawn into a cold sector', () => {
  beforeEach(() => { warmed.length = 0; });

  it('a missing room starts its build and returns nothing (the spawn retries)', () => {
    const rooms = new Map([['live', 1]]);
    expect(spawnRoom(rooms, 'live')).toBe(1);
    expect(warmed).toEqual([]);
    expect(spawnRoom(rooms, 'cold')).toBeUndefined();
    expect(warmed).toEqual(['cold']);
  });
});
