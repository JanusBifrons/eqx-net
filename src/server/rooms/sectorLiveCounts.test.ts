/**
 * Cold-sectors C2: an asleep sector's live counts are reused until something
 * joins or leaves it; an awake one (or one with a player present) is counted
 * fresh every call.
 */
import { describe, it, expect } from 'vitest';
import { sectorLiveCountsCached, type SectorLiveCountsHost } from './sectorLiveCounts.js';

function host(over: { asleep: boolean; players?: string[] }) {
  let scans = 0;
  const swarm = {
    version: 0,
    all: function* () { scans++; yield* []; },
  };
  const structures: { id: string; owner: string; kind: number; isConstructed: boolean }[] = [];
  const h = {
    playerToSlot: () => new Map((over.players ?? []).map((p, i) => [p, i] as [string, number])),
    getActiveShip: () => ({ alive: true, isActive: true }),
    swarmRegistry: swarm,
    structureRegistry: { all: () => structures.values(), get size() { return structures.length; } },
    patrols: { count: 0, factionOf: () => undefined },
    npcHostileTo: () => false,
    isAsleep: () => over.asleep,
  } as unknown as SectorLiveCountsHost;
  return { h, swarm, structures, scans: () => scans, over };
}

describe('sectorLiveCountsCached (cold-sectors C2)', () => {
  it('counts an asleep, empty sector once until something changes', () => {
    const t = host({ asleep: true });
    const a = sectorLiveCountsCached(t.h);
    expect(sectorLiveCountsCached(t.h)).toBe(a);
    expect(t.scans()).toBe(1);
    t.swarm.version++;
    sectorLiveCountsCached(t.h);
    expect(t.scans()).toBe(2);
    t.structures.push({ id: 's', owner: 'player:p', kind: 0, isConstructed: true });
    expect(sectorLiveCountsCached(t.h).structures).toBe(1);
    expect(t.scans()).toBe(3);
  });

  it('counts fresh while awake or while a player is present', () => {
    const awake = host({ asleep: false });
    sectorLiveCountsCached(awake.h);
    sectorLiveCountsCached(awake.h);
    expect(awake.scans()).toBe(2);
    const present = host({ asleep: true, players: ['p1'] });
    sectorLiveCountsCached(present.h);
    sectorLiveCountsCached(present.h);
    expect(present.scans()).toBe(2);
  });

  it('a woken sector drops its cached counts', () => {
    const t = host({ asleep: true });
    const a = sectorLiveCountsCached(t.h);
    t.over.asleep = false;
    expect(sectorLiveCountsCached(t.h)).not.toBe(a);
    t.over.asleep = true;
    sectorLiveCountsCached(t.h);
    expect(t.scans()).toBe(3);
  });
});
