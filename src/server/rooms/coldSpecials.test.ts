/**
 * Cold sectors D1 — elites, world events and flagship fleets spawn into an
 * unloaded sector (owner pick, 2026-11-30): the directors see the stand-in
 * through `withColdRooms`, and it parks each ship with its elite tag and side,
 * so a rebuild gives them back as they were (`unparkBots`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ColdSectorRoom, withColdRooms } from './coldSectorRoom.js';
import { parkedBot, parkedBots, takeParkedBots } from './coldBotPark.js';
import { HoldStore, type HoldRecord } from '../cargo/HoldStore.js';
import type { IPersistenceSink } from '../../core/contracts/IPersistenceSink.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { ELITE_HEALTH_MUL } from '../../shared-types/elites.js';
import { getDroneMaxHealth } from './droneKindHelpers.js';
import { EliteDirector } from '../livingworld/EliteDirector.js';
import { EventDirector } from '../livingworld/EventDirector.js';
import { FlagshipDirector } from '../livingworld/FlagshipDirector.js';

const KEY = GALAXY_SECTORS[5]!.key;
const SINK: IPersistenceSink = {
  enqueueCritical: () => {}, enqueueVolatile: () => {},
  enqueueCriticalAwaitable: () => Promise.resolve({}), shutdown: () => Promise.resolve({ drained: 0 }),
};

function setup() {
  let t = 10_000;
  const holds = new HoldStore({ persistence: () => SINK });
  const pods: HoldRecord[] = [];
  const commit = holds.commit.bind(holds);
  holds.commit = (puts, dels, crit) => { pods.push(...puts.filter((r) => r.holderType === 'pod')); return commit(puts, dels, crit); };
  const room = new ColdSectorRoom(KEY, { structures: [], nets: new Map() }, holds, () => t);
  // No live room anywhere: every sector is unloaded.
  const rooms = withColdRooms(new Map<string, ColdSectorRoom>(), new Map([[KEY, room]]));
  return { room, rooms, pods, clock: (ms: number) => { t += ms; }, now: () => t };
}

describe('cold sectors D1: specials spawn into an unloaded sector', () => {
  afterEach(() => { takeParkedBots(KEY); });

  it('an elite parks with its tag and boosted hull, and roams', () => {
    const s = setup();
    const d = new EliteDirector(s.rooms, { rng: () => 0.4, nowMs: s.now, maxElites: 1, firstSector: KEY, kind: 'gunship' });
    d.start();
    const [e] = d.elites();
    expect(e?.sectorKey).toBe(KEY);
    const p = parkedBot(KEY, e!.id)!;
    const max = (getDroneMaxHealth('gunship') ?? 40) * ELITE_HEALTH_MUL;
    expect(p.elite).toEqual(expect.objectContaining({ name: e!.name, maxHealth: max }));
    expect(p.carry.health).toBe(max);
    const before = { x: p.carry.x, y: p.carry.y };
    s.clock(30_000);
    d.tick(s.now());
    s.clock(30_000);
    s.room.getBotPose(e!.id);
    expect(p.carry.x !== before.x || p.carry.y !== before.y).toBe(true);
    // A dice kill on the stand-in's bus frees the slot.
    s.room.eventBus().emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: e!.id });
    expect(d.elites()).toEqual([]);
    d.stop();
  });

  it('a mothership event parks its tagged boss and escort; a salvage field drops pod rows', () => {
    const s = setup();
    const d = new EventDirector(s.rooms, { rng: () => 0.2, nowMs: s.now });
    d.start();
    expect(d.startEvent('mothership', KEY)).toBe(true);
    const boss = parkedBots(KEY).find((b) => b.botId.endsWith('-boss'));
    expect(boss?.elite).toBeDefined();
    expect(parkedBots(KEY).length).toBeGreaterThan(1);
    s.clock(24 * 60 * 60_000);
    d.tick(s.now()); // faded: the survivors leave
    expect(parkedBots(KEY)).toEqual([]);
    s.clock(24 * 60 * 60_000);
    expect(d.startEvent('salvage', KEY)).toBe(true);
    expect(s.pods.length).toBeGreaterThan(0);
    expect(s.pods.every((r) => r.sectorKey === KEY)).toBe(true);
    d.stop();
  });

  it('a flagship fleet parks with its side, tagged, and warps between pockets', () => {
    const s = setup();
    const d = new FlagshipDirector(s.rooms, { rng: () => 0.3, nowMs: s.now, powers: ['core'], holderOf: () => 'core', dwellMs: 1000, respawnMs: 5000 });
    d.start();
    const ships = parkedBots(KEY);
    expect(ships.length).toBeGreaterThan(1);
    for (const b of ships) expect(b.factionId).toBe('core');
    const lead = ships.find((b) => b.elite !== undefined)!;
    expect(lead).toBeDefined();
    const at = { x: lead.carry.x, y: lead.carry.y };
    for (let i = 0; i < 6; i++) { s.clock(30_000); d.tick(s.now()); }
    const now = parkedBot(KEY, lead.botId)!;
    expect(now.carry.x !== at.x || now.carry.y !== at.y).toBe(true);
    d.stop();
  });
});
