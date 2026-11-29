/**
 * Cold sectors C8 (found measuring C9): a squad hop into a cold sector builds
 * that sector during the spool. Before, the commit found no room, the hop
 * failed and the squad retried every control tick forever.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const warmed: string[] = [];
vi.mock('../../teleport/TeleportBroker.js', () => ({
  getTeleportBroker: () => ({ warm: (k: string) => warmed.push(k) }),
}));

import { SquadTraversal } from './SquadTraversal.js';
import type { BotRecord, HunterBotPool } from './HunterBotPool.js';
import type { LivingWorldRoom } from '../LivingWorldRoom.js';
import { GALAXY_SECTORS } from '../../../core/galaxy/galaxy.js';
import { nextHopToward } from '../population.js';
import { IncomingBanners, type IncomingBannersDeps } from './IncomingBanners.js';

const bus = { emit: () => {}, on: () => {}, off: () => {} };
const liveRoom = { eventBus: () => bus } as unknown as LivingWorldRoom;

function traversal(rooms: Map<string, LivingWorldRoom>, rec: BotRecord) {
  const pool = { get: (id: string) => (id === rec.botId ? rec : undefined) } as unknown as HunterBotPool;
  return new SquadTraversal({
    rooms,
    pool,
    warp: { depart: () => false, onTransitOutcome: () => {} },
    incoming: { announceHop: () => {} },
    opts: { spoolMs: 60_000, waveApproachSpoolMs: 60_000, rallyMaxMs: 0 },
    nowMs: () => 0,
  });
}

describe('cold sectors C8: a squad hop into a cold sector', () => {
  beforeEach(() => { warmed.length = 0; });

  const from = GALAXY_SECTORS[0]!.key;
  const goal = GALAXY_SECTORS[GALAXY_SECTORS.length - 1]!.key;
  const hop = nextHopToward(from, goal)!;
  const rec = (): BotRecord => ({ botId: 'b1', kind: 'fighter', sectorKey: from, state: 'active', respawnAtMs: 0, arrivedAtMs: 0, controller: null } as BotRecord);

  it('starts the far sector building while the spool runs', () => {
    expect(hop).toBeTruthy();
    const r = rec();
    const t = traversal(new Map([[from, liveRoom]]), r);
    t.advanceMembersTowardGoal({ botIds: ['b1'], sectorKey: goal });
    expect(r.state).toBe('in-transit');
    expect(warmed).toEqual([hop]);
    r.controller?.dispose();
  });

  it('a live far sector is not rebuilt; a cold source starts no hop', () => {
    const r = rec();
    traversal(new Map([[from, liveRoom], [hop, liveRoom]]), r).advanceMembersTowardGoal({ botIds: ['b1'], sectorKey: goal });
    expect(warmed).toEqual([]);
    r.controller?.dispose();
    const parked = rec();
    traversal(new Map(), parked).advanceMembersTowardGoal({ botIds: ['b1'], sectorKey: goal });
    expect(parked.state).toBe('active');
    expect(warmed).toEqual([]);
  });
});

describe('cold sectors C8: every hop in flight keeps both ends warm', () => {
  it('two members of one squad hopping to different sectors: both far ends and both near ends count', () => {
    const a: BotRecord = { botId: 'a', kind: 'fighter', sectorKey: 'x', state: 'active', respawnAtMs: 0, arrivedAtMs: 0, controller: null };
    const b: BotRecord = { ...a, botId: 'b', sectorKey: 'y' };
    const squad = { squadId: 'sq', kind: 'fighter', botIds: ['a', 'b'], sectorKey: 'goal', targetFactionId: null };
    const pool = { get: (id: string) => (id === 'a' ? a : id === 'b' ? b : undefined), values: () => [a, b].values() } as unknown as HunterBotPool;
    const banners = new IncomingBanners({
      rooms: new Map(),
      pool,
      squadPool: { squadOf: () => squad, get: () => squad } as unknown as IncomingBannersDeps['squadPool'],
      herding: { squadGatheredAt: () => false },
      opts: { allegiance: 'drones', hopTravelMs: 1000 },
    });
    for (const [r, to] of [[a, 'p'], [b, 'q']] as const) {
      r.state = 'in-transit';
      r.hopTo = to;
      banners.announceHop(r, r.sectorKey, to, 1000);
    }
    const seen = new Set<string>();
    banners.forEachInboundSector((k) => seen.add(k));
    expect([...seen].sort()).toEqual(['p', 'q', 'x', 'y']);
    a.state = 'active';
    b.state = 'active';
    seen.clear();
    banners.forEachInboundSector((k) => seen.add(k));
    expect(seen.has('p') || seen.has('x') || seen.has('y')).toBe(false); // landed: only the registry's entry is left
  });
});
