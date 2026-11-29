/**
 * Cold sectors C10c-2 — ships that attack each other on sight, parked in the
 * same unloaded sector, fight with the off-screen dice: a kill leaves the
 * park, says `ENTITY_DESTROYED` once on that sector's own bus, and spills its
 * hold as one pod row; sides that do not attack on sight leave each other be.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ColdSectorRoom, withColdRooms } from './coldSectorRoom.js';
import { parkBot, parkedBot, parkedBots, takeParkedBots } from './coldBotPark.js';
import { RoomBusSubs } from './RoomBusSubs.js';
import { HoldStore } from '../cargo/HoldStore.js';
import type { IPersistenceSink } from '../../core/contracts/IPersistenceSink.js';
import type { BotCarry } from '../livingworld/botTypes.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { rollHullLoot } from '../cargo/hullLoot.js';

const KEY = GALAXY_SECTORS[5]!.key;
const SINK: IPersistenceSink = {
  enqueueCritical: () => {}, enqueueVolatile: () => {},
  enqueueCriticalAwaitable: () => Promise.resolve({}), shutdown: () => Promise.resolve({ drained: 0 }),
};

function carry(kind: string, health?: number): BotCarry {
  return { kind: kind as BotCarry['kind'], health: health ?? getShipKind(kind).maxHealth, x: 10, y: 20, vx: 0, vy: 0, angle: 0, angvel: 0 };
}

function setup() {
  const holds = new HoldStore({ persistence: () => SINK });
  const room = new ColdSectorRoom(KEY, { structures: [], nets: new Map() }, holds, () => 5000);
  const dead: string[] = [];
  room.eventBus().on('ENTITY_DESTROYED', (e) => dead.push(e.entityId));
  return { holds, room, dead };
}

describe('cold sectors C10c-2: dice fights in an unloaded sector', () => {
  afterEach(() => { takeParkedBots(KEY); });

  it('a robot arriving among drones fights them: the dead leave the park, each said once', () => {
    const t = setup();
    for (let i = 0; i < 4; i++) parkBot(KEY, { botId: `lwbot-${i}`, carry: carry('fighter') });
    t.room.spawnLivingWorldBot({ botId: 'rbot-1', kind: 'robot-square', x: 0, y: 0 });
    expect(t.dead.length).toBeGreaterThan(0);
    expect(new Set(t.dead).size).toBe(t.dead.length);
    for (const id of t.dead) expect(parkedBot(KEY, id)).toBeUndefined();
    for (const b of parkedBots(KEY)) expect(b.carry.health).toBeGreaterThan(0);
    // One side is gone: a second settle finds nothing to fight.
    const before = t.dead.length;
    t.room.spawnLivingWorldBot({ botId: 'lwbot-late', kind: 'fighter', x: 0, y: 0 });
    const sides = new Set(parkedBots(KEY).map((b) => getShipKind(b.carry.kind).allegiance ?? 'drones'));
    expect(sides.size === 1 || t.dead.length > before).toBe(true);
  });

  it('the same ships and time give the same fight', () => {
    const run = (): string[] => {
      const t = setup();
      for (let i = 0; i < 3; i++) parkBot(KEY, { botId: `lwbot-${i}`, carry: carry('fighter') });
      t.room.spawnLivingWorldBot({ botId: 'rbot-1', kind: 'robot-square', x: 0, y: 0 });
      const out = [...t.dead, ...parkedBots(KEY).map((b) => `${b.botId}:${b.carry.health}`)];
      takeParkedBots(KEY);
      return out;
    };
    expect(run()).toEqual(run());
  });

  it('drones and a drone arriving never fight (same side)', () => {
    const t = setup();
    parkBot(KEY, { botId: 'lwbot-0', carry: carry('fighter', 7) });
    t.room.spawnLivingWorldBot({ botId: 'lwbot-1', kind: 'fighter', x: 0, y: 0 });
    expect(t.dead).toEqual([]);
    expect(parkedBot(KEY, 'lwbot-0')?.carry.health).toBe(7);
  });

  it('an elite sits the fight out until its director watches stand-ins', () => {
    const t = setup();
    parkBot(KEY, { botId: 'elite-0', carry: carry('fighter'), elite: { name: 'X', maxHealth: 999, bounty: 1 } });
    t.room.spawnLivingWorldBot({ botId: 'rbot-1', kind: 'robot-square', x: 0, y: 0 });
    expect(t.dead).toEqual([]);
    expect(parkedBot(KEY, 'elite-0')).toBeDefined();
  });

  it('a hauler killed by a robot spills its cargo as one pod row: cargo plus its loot roll, as a live kill', () => {
    const t = setup();
    t.holds.put({ holderUid: 'hauler-convoy-1', holderType: 'hauler', ownerId: null, sectorKey: KEY, x: null, y: null, hold: { goods: { alloy: 40 }, blueprints: [] }, expiresAt: null });
    parkBot(KEY, { botId: 'hauler-convoy-1', carry: carry('hauler', 1) });
    for (let i = 0; i < 3; i++) t.room.spawnLivingWorldBot({ botId: `rbot-${i}`, kind: 'robot-square', x: 0, y: 0 });
    expect(t.dead).toContain('hauler-convoy-1');
    expect(t.holds.get('hauler-convoy-1')).toBeUndefined();
    const pods = t.holds.inSector(KEY, 'pod');
    expect(pods.length).toBeLessThanOrEqual(1);
    for (const p of pods) {
      expect(p).toMatchObject({ x: 10, y: 20, ownerId: null });
      // Whole or lost whole (the death coin flip): cargo plus its loot roll.
      const roll = rollHullLoot('hauler-convoy-1:cold', 'hauler', false).goods.alloy ?? 0;
      expect([0, 40 + roll]).toContain(p.hold.goods.alloy ?? 0);
    }
  });

  it('a director subscribed over the merged map hears a dice kill once', () => {
    const t = setup();
    const heard: string[] = [];
    const subs = new RoomBusSubs((bus) => {
      const fn = (e: { entityId: string }): void => { heard.push(e.entityId); };
      bus.on('ENTITY_DESTROYED', fn);
      return () => bus.off('ENTITY_DESTROYED', fn);
    });
    const other = new ColdSectorRoom(GALAXY_SECTORS[6]!.key, { structures: [], nets: new Map() }, t.holds);
    subs.start(withColdRooms(new Map(), new Map([[KEY, t.room], [other.sectorKey, other]])));
    for (let i = 0; i < 4; i++) parkBot(KEY, { botId: `lwbot-${i}`, carry: carry('fighter') });
    t.room.spawnLivingWorldBot({ botId: 'rbot-1', kind: 'robot-square', x: 0, y: 0 });
    expect(heard).toEqual(t.dead);
    subs.stop();
  });
});
