/**
 * Sensors S12: the galaxy feed by side. A sector whose room has the `sensors`
 * switch on shows each viewer only what the viewer's side knows (the room's
 * picture; own and allied always); an unloaded one shows only that side's own
 * buildings and the broadcasting bases. Sectors with the switch off are exactly
 * today's shared body, byte for byte. Each side's view is built at most once per
 * feed window. The side comes only from the login token, never from the request.
 * Guide: docs/architecture/sensors.md "S12 galaxy feed by side".
 */
import { describe, expect, it } from 'vitest';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { GALAXY_FEED_INTERVAL_MS, GalaxySnapshotResponseSchema, type SectorLiveState } from '../../shared-types/galaxySnapshot.js';
import { BASE_MAIN_BUILDING_KIND } from '../../shared-types/sensors/baseBroadcast.js';
import { SectorRoomList } from '../rooms/SectorRoomList.js';
import type { ListedSectorRoom } from '../rooms/sectorRooms.js';
import { NO_SIDE, type SideSectorCounts } from '../sensors/sideCounts.js';
import { ColdSectorSummary } from './director/coldSectorSummary.js';
import { GalaxyStatsView } from './director/GalaxyStatsView.js';
import type { HunterBotPool } from './director/HunterBotPool.js';
import type { SquadPool } from './director/SquadPool.js';
import { GalaxyFeed } from './galaxyFeed.js';
import { feedSideOf } from './galaxyFeedSide.js';
import type { LivingWorldRoom } from './LivingWorldRoom.js';

const OFF = GALAXY_SECTORS[3]!.key;
const ON = GALAXY_SECTORS[4]!.key;
const COLD = GALAXY_SECTORS[5]!.key;
const COMBAT = { shipsDestroyed: 2, structuresDestroyed: 0, lastEventMs: 1 };

/** A room with live counts 3 players / 5 drones / 7 structures, recent combat,
 *  and (when `sided`) the sensors switch on with fixed per-side answers. */
function room(sided: Record<string, SideSectorCounts> | null, calls: string[]): LivingWorldRoom {
  return {
    playerCount: () => 3,
    liveCounts: () => ({ players: 3, enemies: 0, neutrals: 5, structures: 7 }),
    recentCombat: () => COMBAT,
    sensors: {
      enabled: sided !== null,
      sideCounts: (side: string) => {
        if (sided === null) return null;
        calls.push(side);
        return sided[side] ?? { players: 0, drones: 0, structures: 0, here: false };
      },
    },
  } as unknown as LivingWorldRoom;
}

function setup(opts: { sided: boolean; capital?: boolean; cold?: boolean; coldOff?: boolean }) {
  const calls: string[] = [];
  const rooms = new Map<string, LivingWorldRoom>();
  rooms.set(OFF, room(null, calls));
  if (opts.sided) {
    rooms.set(ON, room({ alice: { players: 2, drones: 1, structures: 4, here: true }, bob: { players: 1, drones: 0, structures: 1, here: false } }, calls));
  }
  const list = new SectorRoomList<ListedSectorRoom>();
  const cold = new ColdSectorSummary(list);
  if (opts.cold) {
    // An unloaded sector with the switch on: alice owns 2, carol 3 with a broadcasting capital.
    const structs = [
      { id: 'a1', owner: 'alice', kind: 'cargo_bay', isConstructed: true },
      { id: 'a2', owner: 'alice', kind: 'cargo_bay', isConstructed: true },
      { id: 'c0', owner: 'carol', kind: BASE_MAIN_BUILDING_KIND, isConstructed: true },
      { id: 'c1', owner: 'carol', kind: 'cargo_bay', isConstructed: true },
      { id: 'c2', owner: 'carol', kind: 'cargo_bay', isConstructed: true },
    ];
    const r = { teleportRoom: { structures: () => structs } } as unknown as ListedSectorRoom;
    list.add(COLD, r);
    list.remove(COLD, r);
  }
  const view = new GalaxyStatsView({
    rooms,
    pool: { get: () => undefined } as unknown as HunterBotPool,
    squadPool: { all: () => [] } as unknown as SquadPool,
    hooks: { sectorCapital: () => (opts.capital ? { name: 'Hammer', kind: 'battleship' } : null) },
    cold,
    sensorsOn: (key) => opts.coldOff !== true && key === COLD,
  });
  view.recompute();
  const t = { now: 0 };
  const feed = new GalaxyFeed({ provider: () => view, control: () => null, nowMs: () => t.now });
  return { feed, view, calls, t };
}

const sectorOf = (body: string, key: string): SectorLiveState | undefined => {
  const parsed = GalaxySnapshotResponseSchema.parse(JSON.parse(body));
  return parsed.sectors.find((s) => s.key === key);
};

describe('sensors S12: switch off everywhere: today\'s feed, byte for byte', () => {
  it('one shared body for every viewer; no side view is built', () => {
    const { feed, view, calls } = setup({ sided: false });
    const today = JSON.stringify({ sectors: view.galaxySnapshot() });
    expect(feed.isUniform()).toBe(true);
    expect(feed.json()).toBe(today);
    expect(feed.json('alice')).toBe(today);
    expect(feed.json(NO_SIDE)).toBe(today);
    expect(calls.length).toBe(0);
    expect(feed.sideBuildCount()).toBe(0);
  });

  it('an unloaded sector with the switch off keeps its saved counts for everyone', () => {
    const { feed, view } = setup({ sided: false, cold: true, coldOff: true });
    expect(feed.isUniform()).toBe(true);
    expect(feed.json('alice')).toBe(JSON.stringify({ sectors: view.galaxySnapshot() }));
    expect(sectorOf(feed.json(NO_SIDE), COLD)!.structures).toBe(5);
  });
});

describe('sensors S12: a sector with the switch on, by side', () => {
  it('each side sees its own counts there; the switch-off sector is unchanged for all', () => {
    const { feed, view } = setup({ sided: true });
    expect(feed.isUniform()).toBe(false);
    const shared = view.galaxySnapshot().find((s) => s.key === OFF)!;
    for (const side of ['alice', 'bob', NO_SIDE]) expect(sectorOf(feed.json(side), OFF)).toEqual(shared);
    const a = sectorOf(feed.json('alice'), ON)!;
    expect([a.players, a.enemies + a.neutrals, a.structures]).toEqual([2, 1, 4]);
    expect(a.recentCombat).toEqual(COMBAT); // alice has an eye there
    const b = sectorOf(feed.json('bob'), ON)!;
    expect([b.players, b.enemies + b.neutrals, b.structures]).toEqual([1, 0, 1]);
    expect(b.recentCombat).toBeNull(); // nothing of bob's there: he did not see the fight
    const anon = sectorOf(feed.json(NO_SIDE), ON)!;
    expect([anon.players, anon.enemies + anon.neutrals, anon.structures]).toEqual([0, 0, 0]);
    expect(GalaxySnapshotResponseSchema.parse(JSON.parse(feed.json('bob'))).sectors.map((s) => s.key).sort()).toEqual([OFF, ON].sort());
  });

  it('a capital sighted there shows only to a side with an eye in the sector', () => {
    const { feed } = setup({ sided: true, capital: true });
    expect(sectorOf(feed.json('alice'), ON)!.capital).toEqual({ name: 'Hammer', kind: 'battleship' });
    expect(sectorOf(feed.json('bob'), ON)!.capital).toBeNull();
    expect(sectorOf(feed.json('bob'), OFF)!.capital).toEqual({ name: 'Hammer', kind: 'battleship' });
  });

  it('each side\'s view is built once per window, then rebuilt in the next', () => {
    const { feed, calls, t } = setup({ sided: true });
    for (let i = 0; i < 5; i++) { feed.json('alice'); feed.json('bob'); feed.json('alice'); }
    expect(calls).toEqual(['alice', 'bob']);
    expect(feed.sideBuildCount()).toBe(2);
    t.now += GALAXY_FEED_INTERVAL_MS;
    feed.json('alice');
    expect(feed.sideBuildCount()).toBe(3);
  });
});

describe('sensors S12: an unloaded sector with the switch on', () => {
  it('a side sees only its own buildings and the broadcasting bases, not the saved counts', () => {
    const { feed, view } = setup({ sided: false, cold: true });
    expect(view.galaxySnapshot().find((s) => s.key === COLD)!.structures).toBe(5);
    expect(feed.isUniform()).toBe(false);
    const alice = JSON.parse(feed.json('alice')).sectors.find((s: SectorLiveState) => s.key === COLD) as SectorLiveState;
    expect(alice.structures).toBe(3); // her 2 + carol's broadcasting capital
    expect(alice.bases?.length).toBe(1); // the S9b marker stays KNOWN
    const carol = JSON.parse(feed.json('carol')).sectors.find((s: SectorLiveState) => s.key === COLD) as SectorLiveState;
    expect(carol.structures).toBe(3);
    const anon = JSON.parse(feed.json(NO_SIDE)).sectors.find((s: SectorLiveState) => s.key === COLD) as SectorLiveState;
    expect(anon.structures).toBe(1);
    expect(anon.bases?.length).toBe(1);
  });
});

describe('sensors S12: the side comes from the login token only', () => {
  const deps = {
    validate: async (t: string) => (t === 'good' ? 'user-1' : null),
    playerOf: (u: string) => (u === 'user-1' ? 'alice' : null),
  };
  it('a valid token: the account\'s side; anything else: no side', async () => {
    expect(await feedSideOf('Bearer good', deps)).toBe('alice');
    expect(await feedSideOf('Bearer forged', deps)).toBe(NO_SIDE);
    expect(await feedSideOf(undefined, deps)).toBe(NO_SIDE);
    expect(await feedSideOf('alice', deps)).toBe(NO_SIDE);
    expect(await feedSideOf('Bearer good', { ...deps, playerOf: () => null })).toBe(NO_SIDE);
    expect(await feedSideOf('Bearer x', { ...deps, validate: async () => { throw new Error('bad'); } })).toBe(NO_SIDE);
  });
});
