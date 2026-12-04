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
import { OFFSCREEN_FIGHT_OPTIONS } from '../livingworld/OffscreenFightOptions.js';
import { clearConvoyHaulers, registerConvoyHauler } from '../economy/convoyCarriers.js';
import { CONVOY_HAULER_ID_PREFIX } from '../livingworld/directorBotIds.js';
import { MINOR_FACTIONS } from '../../shared-types/factions.js';
import { isCompanyFaction } from '../economy/factionTurn.js';

const KEY = GALAXY_SECTORS[5]!.key;
const SINK: IPersistenceSink = {
  enqueueCritical: () => {}, enqueueVolatile: () => {},
  enqueueCriticalAwaitable: () => Promise.resolve({}), shutdown: () => Promise.resolve({ drained: 0 }),
};

function carry(kind: string, health?: number): BotCarry {
  return { kind: kind as BotCarry['kind'], health: health ?? getShipKind(kind).maxHealth, x: 10, y: 20, vx: 0, vy: 0, angle: 0, angvel: 0 };
}

/** D2 — a stand-in settles at the end of the task (`settleSoon`). */
const settled = (): Promise<void> => new Promise((r) => { queueMicrotask(r); });

function setup() {
  let clock = 5000;
  const queue: { at: number; fn: () => void }[] = [];
  const timers = {
    set: (fn: () => void, ms: number): unknown => { const e = { at: clock + ms, fn }; queue.push(e); return e; },
    clear: (e: unknown): void => { const i = queue.indexOf(e as never); if (i >= 0) queue.splice(i, 1); },
  };
  const holds = new HoldStore({ persistence: () => SINK });
  const room = new ColdSectorRoom(KEY, { structures: [], nets: new Map() }, holds, () => clock, timers);
  const dead: string[] = [];
  const diedAt: number[] = [];
  room.eventBus().on('ENTITY_DESTROYED', (e) => { dead.push(e.entityId); diedAt.push(clock); });
  /** D3 — the end of this task, then every queued fight played out on game time. */
  const played = async (): Promise<void> => {
    await settled();
    while (queue.length > 0) {
      queue.sort((a, b) => a.at - b.at);
      const e = queue.shift()!;
      clock = Math.max(clock, e.at);
      e.fn();
    }
  };
  return { holds, room, dead, diedAt, played, queue, now: () => clock };
}

describe('cold sectors C10c-2: dice fights in an unloaded sector', () => {
  afterEach(() => { takeParkedBots(KEY); });

  it('a robot arriving among drones fights them: the dead leave the park, each said once', async () => {
    const t = setup();
    for (let i = 0; i < 4; i++) parkBot(KEY, { botId: `lwbot-${i}`, carry: carry('fighter') });
    t.room.spawnLivingWorldBot({ botId: 'rbot-1', kind: 'robot-square', x: 0, y: 0 });
    await t.played();
    expect(t.dead.length).toBeGreaterThan(0);
    expect(new Set(t.dead).size).toBe(t.dead.length);
    for (const id of t.dead) expect(parkedBot(KEY, id)).toBeUndefined();
    for (const b of parkedBots(KEY)) expect(b.carry.health).toBeGreaterThan(0);
    // One side is gone: a second settle finds nothing to fight.
    const before = t.dead.length;
    t.room.spawnLivingWorldBot({ botId: 'lwbot-late', kind: 'fighter', x: 0, y: 0 });
    await t.played();
    const sides = new Set(parkedBots(KEY).map((b) => getShipKind(b.carry.kind).allegiance ?? 'drones'));
    expect(sides.size === 1 || t.dead.length > before).toBe(true);
  });

  it('the same ships and time give the same fight', async () => {
    const run = async (): Promise<string[]> => {
      const t = setup();
      for (let i = 0; i < 3; i++) parkBot(KEY, { botId: `lwbot-${i}`, carry: carry('fighter') });
      t.room.spawnLivingWorldBot({ botId: 'rbot-1', kind: 'robot-square', x: 0, y: 0 });
      await t.played();
      const out = [...t.dead, ...parkedBots(KEY).map((b) => `${b.botId}:${b.carry.health}`)];
      takeParkedBots(KEY);
      return out;
    };
    expect(await run()).toEqual(await run());
  });

  it('drones and a drone arriving never fight (same side)', async () => {
    const t = setup();
    parkBot(KEY, { botId: 'lwbot-0', carry: carry('fighter', 7) });
    t.room.spawnLivingWorldBot({ botId: 'lwbot-1', kind: 'fighter', x: 0, y: 0 });
    await t.played();
    expect(t.dead).toEqual([]);
    expect(parkedBot(KEY, 'lwbot-0')?.carry.health).toBe(7);
  });

  it('D2: an elite and a flagship escort fight too, the elite on its boosted hull', async () => {
    const t = setup();
    parkBot(KEY, { botId: 'elite-0', carry: carry('fighter', 400), elite: { name: 'X', maxHealth: 400, bounty: 1 } });
    parkBot(KEY, { botId: 'flagship-0-e0', carry: carry('fighter'), factionId: 'core' });
    t.room.spawnLivingWorldBot({ botId: 'rbot-1', kind: 'robot-square', x: 0, y: 0 });
    await t.played();
    const touched = (id: string, hull: number): boolean => t.dead.includes(id) || (parkedBot(KEY, id)?.carry.health ?? 0) < hull;
    expect(touched('elite-0', 400) || touched('flagship-0-e0', getShipKind('fighter').maxHealth) || t.dead.includes('rbot-1')).toBe(true);
  });

  it('D2: a spawn group fights once, after its director has tagged it', async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) parkBot(KEY, { botId: `rbot-${i}`, carry: carry('robot-square') });
    t.room.spawnLivingWorldBot({ botId: 'event-0-boss', kind: 'fighter', x: 0, y: 0 });
    expect(t.room.markElite('event-0-boss', 'Boss', 50)).toBe(true);
    expect(t.dead).toEqual([]); // nothing until the task ends
    await t.played();
    expect(t.dead).not.toContain('event-0-boss');
  });

  it('a retired stand-in rolls no dice', async () => {
    const t = setup();
    for (let i = 0; i < 4; i++) parkBot(KEY, { botId: `lwbot-${i}`, carry: carry('fighter') });
    t.room.spawnLivingWorldBot({ botId: 'rbot-1', kind: 'robot-square', x: 0, y: 0 });
    t.room.retire();
    await t.played();
    expect(t.dead).toEqual([]);
  });

  it('D3: a fight takes its paced time; nobody dies at the first shot', async () => {
    const t = setup();
    for (let i = 0; i < 4; i++) parkBot(KEY, { botId: `lwbot-${i}`, carry: carry('fighter') });
    const start = t.now();
    t.room.spawnLivingWorldBot({ botId: 'rbot-1', kind: 'robot-square', x: 0, y: 0 });
    await settled();
    expect(t.dead).toEqual([]);
    expect(t.queue.length).toBe(1);
    await t.played();
    expect(t.dead.length).toBeGreaterThan(0);
    for (const at of t.diedAt) expect(at).toBeGreaterThan(start);
    expect(t.now() - start).toBeGreaterThanOrEqual(OFFSCREEN_FIGHT_OPTIONS.minFightMs);
    expect([...t.diedAt].sort((a, b) => a - b)).toEqual(t.diedAt);
  });

  it('D3: a ship that hops out mid-fight is not killed later', async () => {
    const t = setup();
    for (let i = 0; i < 4; i++) parkBot(KEY, { botId: `lwbot-${i}`, carry: carry('fighter', 5) });
    t.room.spawnLivingWorldBot({ botId: 'rbot-1', kind: 'robot-square', x: 0, y: 0 });
    await settled();
    for (let i = 0; i < 4; i++) t.room.despawnLivingWorldBot(`lwbot-${i}`);
    await t.played();
    expect(t.dead.filter((id) => id.startsWith('lwbot-'))).toEqual([]);
  });

  it('a hauler killed by a robot spills its cargo as one pod row: cargo plus its loot roll, as a live kill', async () => {
    const t = setup();
    t.holds.put({ holderUid: 'hauler-convoy-1', holderType: 'hauler', ownerId: null, sectorKey: KEY, x: null, y: null, hold: { goods: { alloy: 40 }, blueprints: [] }, expiresAt: null });
    parkBot(KEY, { botId: 'hauler-convoy-1', carry: carry('hauler', 1) });
    for (let i = 0; i < 3; i++) t.room.spawnLivingWorldBot({ botId: `rbot-${i}`, kind: 'robot-square', x: 0, y: 0 });
    await t.played();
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

  it('a director subscribed over the merged map hears a dice kill once', async () => {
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
    await t.played();
    expect(heard).toEqual(t.dead);
    subs.stop();
  });
});

describe('F6 R5: a raid party lying in wait in an unloaded sector', () => {
  afterEach(() => { takeParkedBots(KEY); clearConvoyHaulers(); });
  const band = MINOR_FACTIONS.find((f) => f.specialty === 'raider')!.id;
  const company = MINOR_FACTIONS.find((f) => isCompanyFaction(f.id))!.id;
  const hauler = (n: string, owner: string, carrier = owner): string => {
    const id = `${CONVOY_HAULER_ID_PREFIX}${n}`;
    registerConvoyHauler(id, { owner, carrier });
    parkBot(KEY, { botId: id, carry: carry('trader-hauler') });
    return id;
  };

  it('fights the company convoy haulers parked there with the dice (not the guild, not its own cargo)', async () => {
    const t = setup();
    const prey = hauler('c1', company);
    const guild = hauler('c2', 'traders');
    const own = hauler('c3', band);
    t.room.spawnLivingWorldBot({ botId: 'flagship-raid-x-0-0', kind: 'gunship', x: 0, y: 0, factionId: band });
    t.room.spawnLivingWorldBot({ botId: 'flagship-raid-x-0-1', kind: 'gunship', x: 0, y: 0, factionId: band });
    await t.played();
    const full = getShipKind('trader-hauler').maxHealth;
    const fought = t.dead.includes(prey) || (parkedBot(KEY, prey)?.carry.health ?? full) < full;
    expect(fought, 'the company hauler was fought (killed, or hurt and fled: the dice)').toBe(true);
    for (const id of [guild, own]) {
      expect(t.dead).not.toContain(id);
      expect(parkedBot(KEY, id)?.carry.health, `${id} left alone`).toBe(full);
    }
  });

  it('with no prey parked there, nothing fights', async () => {
    const t = setup();
    hauler('c2', 'traders');
    t.room.spawnLivingWorldBot({ botId: 'flagship-raid-x-0-0', kind: 'gunship', x: 0, y: 0, factionId: band });
    await t.played();
    expect(t.dead).toEqual([]);
  });
});
