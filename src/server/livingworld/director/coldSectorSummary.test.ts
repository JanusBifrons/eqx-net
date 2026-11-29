/**
 * Cold sectors C7 — a sector with no room stays on the galaxy map (its last
 * structure count, its parked ships) and in each player's "my structures".
 */
import { describe, it, expect } from 'vitest';
import { ColdSectorSummary } from './coldSectorSummary.js';
import { GalaxyStatsView } from './GalaxyStatsView.js';
import { SectorRoomList } from '../../rooms/SectorRoomList.js';
import { parkBots, takeParkedBots } from '../../rooms/coldBotPark.js';
import { GALAXY_SECTORS } from '../../../core/galaxy/galaxy.js';
import type { ListedSectorRoom } from '../../rooms/sectorRooms.js';
import type { LivingWorldRoom } from '../LivingWorldRoom.js';
import type { HunterBotPool } from './HunterBotPool.js';
import type { SquadPool } from './SquadPool.js';
import type { ParkedBot } from '../../rooms/coldBotPark.js';

const KEY = GALAXY_SECTORS[2]!.key;

function listed(owners: string[]): ListedSectorRoom {
  return { teleportRoom: { structures: () => owners.map((owner) => ({ owner })) } } as unknown as ListedSectorRoom;
}

function setup() {
  const list = new SectorRoomList<ListedSectorRoom>();
  const cold = new ColdSectorSummary(list);
  const rooms = new Map<string, LivingWorldRoom>();
  const view = new GalaxyStatsView({
    rooms,
    pool: { get: () => undefined } as unknown as HunterBotPool,
    squadPool: { all: () => [] } as unknown as SquadPool,
    hooks: {},
    cold,
  });
  return { list, cold, rooms, view };
}

describe('cold sectors C7: the galaxy map sees a cold sector', () => {
  it('a room that leaves keeps its structures and parked ships on the map', () => {
    const { list, view } = setup();
    const room = listed(['alice', 'alice', 'npc:x:1']);
    list.add(KEY, room);
    parkBots(KEY, [{ id: 'lwbot-1' }, { id: 'lwbot-2' }] as unknown as ParkedBot[]);
    list.remove(KEY, room);
    view.recompute();
    const e = view.galaxySnapshot().find((s) => s.key === KEY);
    expect(e).toMatchObject({ key: KEY, players: 0, enemies: 0, neutrals: 2, structures: 3, recentCombat: null });
    expect(view.playerStructurePresence('alice')).toEqual([{ key: KEY, structures: 2 }]);
    expect(view.playerStructurePresence('bob')).toEqual([]);
    takeParkedBots(KEY);
  });

  it('the cold record goes when the room comes back; a sealed or test key is never kept', () => {
    const { list, cold } = setup();
    const room = listed(['alice']);
    list.add(KEY, room);
    list.remove(KEY, room);
    expect(cold.sectors().has(KEY)).toBe(true);
    list.add(KEY, listed(['alice']));
    expect(cold.sectors().has(KEY)).toBe(false);
    const t = listed(['alice']);
    list.add('test-room-x', t);
    list.remove('test-room-x', t);
    expect(cold.sectors().size).toBe(0);
  });

  it('a live room wins over a stale cold record', () => {
    const { list, rooms, view } = setup();
    const room = listed(['alice']);
    list.add(KEY, room);
    list.remove(KEY, room);
    rooms.set(KEY, { playerCount: () => 1, ownedStructureCount: () => 5 } as unknown as LivingWorldRoom);
    view.recompute();
    expect(view.galaxySnapshot().filter((s) => s.key === KEY)).toHaveLength(1);
    expect(view.playerStructurePresence('alice')).toEqual([{ key: KEY, structures: 5 }]);
  });
});
