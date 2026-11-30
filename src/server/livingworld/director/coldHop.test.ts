/**
 * Cold sectors C10c — an AI hop into an unloaded sector lands as a parked
 * ship on that sector's stand-in, and a hop out of one leaves from the park.
 * Neither end is rebuilt: only a player brings a room back (owner, 2026-11-29).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const warmed: string[] = [];
vi.mock('../../teleport/TeleportBroker.js', () => ({
  getTeleportBroker: () => ({ warm: (k: string) => warmed.push(k) }),
}));

import { HunterBotWarpController, type HopRoom } from './HunterBotWarpController.js';
import { HunterBotPool, type BotRecord } from './HunterBotPool.js';
import { SquadTraversal } from './SquadTraversal.js';
import { ColdSectorRoom, withColdRooms } from '../../rooms/coldSectorRoom.js';
import { parkedBot, takeParkedBots } from '../../rooms/coldBotPark.js';
import { HoldStore } from '../../cargo/HoldStore.js';
import type { IPersistenceSink } from '../../../core/contracts/IPersistenceSink.js';
import type { BotCarry } from '../botTypes.js';
import { GALAXY_SECTORS } from '../../../core/galaxy/galaxy.js';
import { nextHopToward } from '../population.js';

const SINK: IPersistenceSink = {
  enqueueCritical: () => {}, enqueueVolatile: () => {},
  enqueueCriticalAwaitable: () => Promise.resolve({}), shutdown: () => Promise.resolve({ drained: 0 }),
};

const FROM = GALAXY_SECTORS[0]!.key;
const GOAL = GALAXY_SECTORS[GALAXY_SECTORS.length - 1]!.key;
const HOP = nextHopToward(FROM, GOAL)!;

const bus = { emit: () => {}, on: () => {}, off: () => {} };
const CARRY: BotCarry = { kind: 'fighter', health: 17, x: 120, y: -40, vx: 3, vy: 4, angle: 0, angvel: 0 };

function liveRoom(): HopRoom & { spawned: string[] } {
  const spawned: string[] = [];
  return {
    spawned,
    eventBus: () => bus as never,
    hasFreeSlot: () => true,
    spawnLivingWorldBot: (s) => { spawned.push(s.botId); return true; },
    despawnLivingWorldBot: () => ({ ...CARRY }),
  };
}

function standIn(key: string): ColdSectorRoom {
  return new ColdSectorRoom(key, { structures: [], nets: new Map() }, new HoldStore({ persistence: () => SINK }));
}

function rec(sectorKey: string): BotRecord {
  return { botId: 'b1', kind: 'fighter', sectorKey, state: 'in-transit', respawnAtMs: 0, arrivedAtMs: 0, controller: null };
}

function setup(live: Map<string, HopRoom>, cold: Map<string, ColdSectorRoom>) {
  const pool = new HunterBotPool({ botCount: 0, initialStaggerMs: 0, rng: () => 0, nowMs: () => 0 });
  const respawns: string[] = [];
  pool.scheduleRespawn = (r) => { respawns.push(r.botId); };
  const rooms = withColdRooms(live, cold);
  const warp = new HunterBotWarpController({ rooms, pool, rng: () => 0.5, respawnDelayMs: 0, hopTravelMs: 0 });
  return { pool, warp, rooms, respawns };
}

const flight = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('cold sectors C10c: AI hops through unloaded sectors', () => {
  beforeEach(() => { warmed.length = 0; });
  afterEach(() => { takeParkedBots(FROM); takeParkedBots(HOP); });

  it('a hop into an unloaded sector parks the ship there with its hull, never respawns it', async () => {
    const t = setup(new Map([[FROM, liveRoom()]]), new Map([[HOP, standIn(HOP)]]));
    const r = rec(FROM);
    expect(t.warp.depart(r, FROM, HOP)).toBe(true);
    await flight();
    expect(t.respawns).toEqual([]);
    expect(r.state).toBe('active');
    expect(r.sectorKey).toBe(HOP);
    expect(parkedBot(HOP, 'b1')?.carry).toMatchObject({ kind: 'fighter', health: 17 });
  });

  it('a hop out of an unloaded sector leaves from the park and lands in the live room', async () => {
    const dest = liveRoom();
    const from = standIn(FROM);
    from.spawnLivingWorldBot({ botId: 'b1', kind: 'fighter', x: 1, y: 2, health: 9 });
    const t = setup(new Map([[HOP, dest]]), new Map([[FROM, from]]));
    const r = rec(FROM);
    expect(t.warp.depart(r, FROM, HOP)).toBe(true);
    expect(parkedBot(FROM, 'b1')).toBeUndefined();
    await flight();
    expect(dest.spawned).toEqual(['b1']);
    expect(r.sectorKey).toBe(HOP);
  });

  it('a squad hop starts from and into stand-ins without building either sector', () => {
    const from = standIn(FROM);
    from.spawnLivingWorldBot({ botId: 'b1', kind: 'fighter', x: 1, y: 2 });
    const t = setup(new Map(), new Map([[FROM, from], [HOP, standIn(HOP)]]));
    const r = { ...rec(FROM), state: 'active' as const };
    const pool = { get: (id: string) => (id === r.botId ? r : undefined) } as unknown as HunterBotPool;
    const trav = new SquadTraversal({
      rooms: t.rooms, pool, warp: { depart: () => false, onTransitOutcome: () => {} },
      incoming: { announceHop: () => {} },
      opts: { spoolMs: 60_000, waveApproachSpoolMs: 60_000, rallyMaxMs: 0 }, nowMs: () => 0,
    });
    trav.advanceMembersTowardGoal({ botIds: ['b1'], sectorKey: GOAL });
    expect(r.state).toBe('in-transit');
    expect(r.hopTo).toBe(HOP);
    expect(warmed).toEqual([]);
    r.controller?.dispose();
  });
});
