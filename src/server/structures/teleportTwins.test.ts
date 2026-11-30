/**
 * Cold sectors C8/C10d: a teleporter builds its far end's cold sector only
 * when a player's ship is aboard. An empty pad or gate never keeps a neighbour warm.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const warmed: string[] = [];
vi.mock('../teleport/TeleportBroker.js', () => ({
  getTeleportBroker: () => ({ warm: (k: string) => warmed.push(k) }),
}));

import { warmColdTwin } from './teleportTwins.js';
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

  it('a built pad warms its partner sector only with a player aboard (C10d)', () => {
    const pad = rec({ kind: 'teleporter', tpPartner: { sectorKey: 'c', uid: 'u' } as StructureRecord['tpPartner'] });
    warmColdTwin(pad, 'a', 0);
    expect(warmed).toEqual([]);
    warmColdTwin(pad, 'a', 1);
    expect(warmed).toEqual(['c']);
  });

  it('a pad paired inside its own sector, or with no far end, warms nothing', () => {
    warmColdTwin(rec({ kind: 'teleporter', tpPartner: { sectorKey: 'a', uid: 'u' } as StructureRecord['tpPartner'] }), 'a', 1);
    warmColdTwin(rec({ kind: 'teleporter' }), 'a', 1);
    expect(warmed).toEqual([]);
  });
});

