/**
 * Cold sectors C8/C10d: a teleporter builds its far end's cold sector only
 * when a player's ship is aboard. An empty pad or gate never keeps a neighbour warm.
 * Teleporter roles R4: a link twin of the wrong reach is never linked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const warmed: string[] = [];
/** Structures of the far rooms `findLinkTwin` looks in (by sector key). */
const farRooms = new Map<string, StructureRecord[]>();
vi.mock('../teleport/TeleportBroker.js', () => ({
  getTeleportBroker: () => ({
    warm: (k: string) => warmed.push(k),
    room: (k: string) => { const s = farRooms.get(k); return s === undefined ? null : { structures: () => s }; },
  }),
}));

import { findLinkTwin, warmColdTwin } from './teleportTwins.js';
import { transitNetwork } from '../../core/bases/galaxyBases.js';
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

describe('teleporter roles R4: link twins keep the reach rule', () => {
  const link = transitNetwork().links[0]!;
  const here = link.a.sector, there = link.b.sector;
  const host = { sectorKey: () => here, structureRegistry: () => ({ all: () => [] }) } as unknown as Parameters<typeof findLinkTwin>[0];
  const pad = (kind: string, uid: string) => rec({ kind, uid, npcLink: link.id, isConstructed: true });

  it('two Large Teleporters across sectors link', () => {
    farRooms.set(there, [pad('teleporter_large', 'far')]);
    expect(findLinkTwin(host, pad('teleporter_large', 'near'))).toEqual({ sectorKey: there, uid: 'far' });
  });

  it('a mismatched twin (small far end, or a small pad across sectors) is never linked', () => {
    farRooms.set(there, [pad('teleporter', 'far')]);
    expect(findLinkTwin(host, pad('teleporter_large', 'near'))).toBeNull();
    expect(findLinkTwin(host, pad('teleporter', 'near'))).toBeNull();
  });

  it('a matching twin is found past a mismatched one carrying the same link', () => {
    farRooms.set(there, [pad('teleporter', 'old'), pad('teleporter_large', 'far')]);
    expect(findLinkTwin(host, pad('teleporter_large', 'near'))).toEqual({ sectorKey: there, uid: 'far' });
  });
});
