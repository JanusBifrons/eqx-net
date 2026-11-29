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
