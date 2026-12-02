/**
 * Living World P3 (plan peppy-jumping-pinwheel) — the robot NEXUS + territory
 * over real SectorRooms with the robot director.
 *
 *  1. the nexus spawns as a real `robot-nexus` swarm entity;
 *  2. a killed robot respawns AT the nexus (the robots-only ingress exception),
 *     not at the galaxy edge;
 *  3. destroying the nexus drops its rich loot (cores) and it returns after
 *     its respawn delay;
 *  4. the nexus sector is CLAIMED by the robots (with hysteresis) and its
 *     owner reads `robots` — the value the drone director stamps on
 *     `/galaxy/snapshot`.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootLivingWorldTestServer, type LivingWorldTestHarness } from './harness.js';
import { entryRoute } from '../../../src/core/galaxy/galaxyRoutes.testutil.js';
import { ROBOT_DIRECTOR_OPTIONS, ROBOT_SQUAD_LAYOUT } from '../../../src/server/livingworld/robotDirector.js';
import { NEXUS_ID, RobotTerritory } from '../../../src/server/livingworld/RobotTerritory.js';
import { getHoldStore } from '../../../src/server/db/PersistenceWorker.js';
import type { LivingWorldRoom } from '../../../src/server/livingworld/LivingWorldRoom.js';
import { structureKindToIndex } from '../../../src/shared-types/structureKinds.js';

// Derived from the map: an ENTRY (edge) sector and the interior sector it
// leads into (both neutral ground), so the test survives a regenerated galaxy.
const { entry: ENTRY, inner: INNER } = entryRoute();

describe('SectorRoom integration — robot nexus + territory (P3)', () => {
  let h: LivingWorldTestHarness | undefined;
  let t: RobotTerritory | undefined;
  afterEach(async () => {
    t?.stop();
    if (h) await h.cleanup();
    h = undefined;
  }, 15_000);

  async function boot(): Promise<{ h: LivingWorldTestHarness; t: RobotTerritory; clock: { now: number } }> {
    const harness = await bootLivingWorldTestServer({
      sectors: [ENTRY, INNER],
      botCount: 6,
      seed: 21,
      keepAllOnDeath: true, // pins the nexus / harvester spills (no death coin flip)
      director: {
        ...ROBOT_DIRECTOR_OPTIONS,
        botCount: 6,
        squadLayout: { ...ROBOT_SQUAD_LAYOUT, squadCount: 1 },
      },
    });
    const clock = { now: 1_000_000 };
    const rooms = new Map<string, LivingWorldRoom>([
      [ENTRY, harness.getRoom(ENTRY) as unknown as LivingWorldRoom],
      [INNER, harness.getRoom(INNER) as unknown as LivingWorldRoom],
    ]);
    const territory = new RobotTerritory(rooms, () => harness.director.activeBotCountsBySector(), {
      nexusSector: ENTRY,
      nexusRespawnMs: 200,
      nowMs: () => clock.now,
    });
    harness.director.setHooks({ respawnAnchor: () => territory.respawnAnchor() });
    territory.start();
    return { h: harness, t: territory, clock };
  }

  it('spawns the nexus, and killed robots reinforce AT it', async () => {
    ({ h, t } = await boot());
    const room = h.getRoom(ENTRY);
    const nexus = room._internals.swarmRegistry.get(NEXUS_ID);
    expect(nexus?.shipKind).toBe('robot-nexus');
    const anchor = t.respawnAnchor()!;
    expect(anchor.sectorKey).toBe(ENTRY);

    await h.waitUntil(() => h!.director.snapshot().active === 6, 8000, 'robots in');
    // Faithful kill of one robot → it must come back next to the nexus.
    room.despawnLivingWorldBot('rbot-3');
    room.eventBus().emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: 'rbot-3' });
    await h.waitUntil(() => h!.director.snapshot().active === 5, 3000, 'kill observed');
    await h.waitUntil(() => h!.director.snapshot().active === 6, 6000, 'reinforced');
    const spawn = h.events.all({ tag: 'bot_spawn' }).filter((e) => e.data['botId'] === 'rbot-3').at(-1)!;
    expect(spawn.data['anchor']).toBe(true);
    const pose = room.getBotPose('rbot-3')!;
    expect(Math.hypot(pose.x - anchor.x, pose.y - anchor.y)).toBeLessThan(400);
  }, 30_000);

  it('a destroyed nexus drops cores and comes back after its respawn delay', async () => {
    let clock: { now: number };
    ({ h, t, clock } = await boot());
    const room = h.getRoom(ENTRY);
    for (let i = 0; i < 6 && room._internals.swarmRegistry.get(NEXUS_ID); i++) {
      room._internals.applyDamage(NEXUS_ID, 'some-player', 50_000);
    }
    expect(room._internals.swarmRegistry.get(NEXUS_ID)).toBeFalsy();
    expect(t.nexusState()!.alive).toBe(false);
    expect(t.respawnAnchor()).toBeNull(); // robots fall back to edge ingress
    const pods = getHoldStore().inSector(ENTRY, 'pod');
    expect(pods.some((p) => (p.hold.goods.core ?? 0) >= 2)).toBe(true);

    clock.now += 1000; // past nexusRespawnMs
    t.tick(clock.now);
    expect(t.nexusState()!.alive).toBe(true);
  }, 30_000);

  /**
   * P3b — harvesters: spawn at the nexus, scoop a loot pod, bank the cargo into
   * the nexus; destroying the nexus spills the hoard (its hold + its table).
   */
  it('harvesters collect a pod, bank it into the nexus, and the hoard spills when the nexus dies', async () => {
    let clock: { now: number };
    ({ h, t, clock } = await boot());
    const room = h.getRoom(ENTRY);
    clock.now += 1000;
    t.tick(clock.now);
    expect(t.liveHarvesters()).toHaveLength(2);
    const hid = t.liveHarvesters()[0]!;
    expect(room._internals.swarmRegistry.get(hid)?.shipKind).toBe('robot-harvester');

    // A pod right under the harvester — the room's collector picks it up.
    const pose = room.getBotPose(hid)!;
    room.tradeDropAt({ goods: { alloy: 10 }, blueprints: [] }, pose.x, pose.y);
    await h.waitUntil(() => room.holdWeight(hid) > 0, 4000, 'harvester scooped the pod');

    // Nothing left to chase + cargo aboard ⇒ it banks at the (adjacent) nexus.
    for (let i = 0; i < 3 && room.holdWeight(hid) > 0; i++) { clock.now += 1000; t.tick(clock.now); }
    expect(room.holdWeight(hid)).toBe(0);
    expect(getHoldStore().get(NEXUS_ID)?.hold.goods.alloy).toBe(10);

    // Destroy the nexus: the hoard spills alongside its loot table.
    for (let i = 0; i < 6 && room._internals.swarmRegistry.get(NEXUS_ID); i++) {
      room._internals.applyDamage(NEXUS_ID, 'some-player', 50_000);
    }
    const alloy = getHoldStore().inSector(ENTRY, 'pod').reduce((s, p) => s + (p.hold.goods.alloy ?? 0), 0);
    expect(alloy).toBeGreaterThanOrEqual(10 + 20); // the hoard + the table's 20-40 alloy
    expect(getHoldStore().get(NEXUS_ID)).toBeUndefined();
  }, 30_000);

  it('a killed harvester spills what it carries', async () => {
    let clock: { now: number };
    ({ h, t, clock } = await boot());
    const room = h.getRoom(ENTRY);
    clock.now += 1000;
    t.tick(clock.now);
    const hid = t.liveHarvesters()[0]!;
    const pose = room.getBotPose(hid)!;
    room.tradeDropAt({ goods: { core: 3 }, blueprints: [] }, pose.x, pose.y);
    await h.waitUntil(() => room.holdWeight(hid) > 0, 4000, 'scooped');
    for (let i = 0; i < 6 && room._internals.swarmRegistry.get(hid); i++) {
      room._internals.applyDamage(hid, 'some-player', 5_000);
    }
    expect(getHoldStore().get(hid)).toBeUndefined();
    const cores = getHoldStore().inSector(ENTRY, 'pod').reduce((s, p) => s + (p.hold.goods.core ?? 0), 0);
    expect(cores).toBeGreaterThanOrEqual(3);
    expect(t.liveHarvesters()).not.toContain(hid);
  }, 30_000);

  /**
   * P3c — raids: with no pod to chase, a harvester flies to the nearest player
   * storage near its nexus and steals from it (rarest goods first, plus some
   * never credits — they're virtual) in atomic steps; the loot sits ownerless.
   */
  it('a harvester with nothing to scoop raids nearby player storage', async () => {
    let clock: { now: number };
    ({ h, t, clock } = await boot());
    const room = h.getRoom(ENTRY);
    clock.now += 1000;
    t.tick(clock.now);
    const hid = t.liveHarvesters()[0]!;
    const pose = room.getBotPose(hid)!;
    // A built Cargo Bay right beside the harvester (well inside RAID_RANGE of the nexus).
    room._internals.structureRegistry.add({
      id: 'test-raid-bay', uid: 'test-raid-bay-uid', owner: 'victim', kind: 'cargo_bay',
      subtypeIndex: structureKindToIndex('cargo_bay'), x: pose.x + 40, y: pose.y, radius: 40,
      isConstructed: true, constructionProgress: 0, constructionCost: 0, isDeconstructing: false,
      minerals: 0, storedPower: 0, level: 1,
      hold: { goods: { core: 2, salvage: 100 }, blueprints: [] },
    });

    clock.now += 1000;
    t.tick(clock.now);
    // Step 1 (30 weight): both cores (10) + 20 salvage. No credits (virtual).
    const loot = getHoldStore().get(hid)?.hold;
    expect(loot?.goods.core).toBe(2);
    expect(loot?.goods.salvage).toBe(20);
    expect(loot !== undefined && 'credits' in loot).toBe(false);
    expect(getHoldStore().get(hid)?.ownerId).toBeNull();
    const bay = room._internals.structureRegistry.get('test-raid-bay')!;
    expect(bay.hold?.goods.core ?? 0).toBe(0);
    expect(bay.hold?.goods.salvage).toBe(80);

    // It keeps raiding on later ticks.
    clock.now += 1000;
    t.tick(clock.now);
    expect(getHoldStore().get(hid)?.hold.goods.salvage).toBe(50);
  }, 30_000);

  /**
   * W6 (wrap-up plan) — with no pod, hauler or storage to raid, a harvester
   * mines the nearest rock with ore. The ore comes from the SAME finite pool a
   * Miner draws from and splits by the SAME yield (crystal-veined rock: 8
   * minerals + 2 crystal per 10), into the harvester's ownerless hold.
   */
  it('a harvester with nothing else to do mines a rock, from its finite ore', async () => {
    let clock: { now: number };
    ({ h, t, clock } = await boot());
    const room = h.getRoom(ENTRY);
    clock.now += 1000;
    t.tick(clock.now);
    const hid = t.liveHarvesters()[0]!;
    const pose = room.getBotPose(hid)!;
    expect(room._internals.spawnTestAsteroid('test-ore-rock', pose.x + 60, pose.y, 30, 'crystal')).toBe(true);
    const rock = room._internals.swarmRegistry.get('test-ore-rock')!;
    rock.resources = 45; // 30 this tick, the last 15 the next

    clock.now += 1000;
    t.tick(clock.now);
    expect(getHoldStore().get(hid)?.hold.goods).toEqual({ minerals: 24, crystal: 6 });
    expect(getHoldStore().get(hid)?.ownerId).toBeNull();
    expect(rock.resources).toBe(15);

    clock.now += 1000;
    t.tick(clock.now);
    expect(getHoldStore().get(hid)?.hold.goods).toEqual({ minerals: 36, crystal: 9 });
    expect(rock.resources).toBe(0);
  }, 30_000);

  it('mining never burns ore into a full hold', async () => {
    let clock: { now: number };
    ({ h, t, clock } = await boot());
    const room = h.getRoom(ENTRY);
    clock.now += 1000;
    t.tick(clock.now);
    const hid = t.liveHarvesters()[0]!;
    const pose = room.getBotPose(hid)!;
    room._internals.spawnTestAsteroid('test-ore-rock-2', pose.x + 2000, pose.y, 30, 'rock');
    const rock = room._internals.swarmRegistry.get('test-ore-rock-2')!;
    rock.resources = 100;
    // Room for 0.5 weight: 5 minerals (0.1 each), however much is asked for.
    const added = room.mineAsteroid(hid, rock.entityId, 30, room.holdWeight(hid) + 0.5);
    expect(added).toBeCloseTo(0.5);
    expect(rock.resources).toBe(95);
    expect(room.mineAsteroid(hid, rock.entityId, 30, room.holdWeight(hid))).toBe(0);
    expect(rock.resources).toBe(95);
  }, 30_000);

  /**
   * Harvesters hunt haulers: with no pod to scoop, a harvester goes after a
   * trade/convoy hauler nearby BEFORE raiding storage (robots are hostile to
   * traders on sight, so closing in starts the attack; the killed hauler's
   * cargo spills as a pod it then scoops). Out of range, it raids as before.
   */
  it('a harvester with nothing to scoop hunts a nearby hauler before raiding storage', async () => {
    let clock: { now: number };
    ({ h, t, clock } = await boot());
    const room = h.getRoom(ENTRY);
    clock.now += 1000;
    t.tick(clock.now);
    const hid = t.liveHarvesters()[0]!;
    const pose = room.getBotPose(hid)!;
    const targets: Array<{ id: string; x: number; y: number }> = [];
    const orig = room.setBotMoveTarget.bind(room);
    room.setBotMoveTarget = (id: string, x: number, y: number): void => { targets.push({ id, x, y }); orig(id, x, y); };
    // A raidable Cargo Bay right beside it AND a hauler in hunting range.
    room._internals.structureRegistry.add({
      id: 'test-raid-bay', uid: 'test-raid-bay-uid', owner: 'victim', kind: 'cargo_bay',
      subtypeIndex: structureKindToIndex('cargo_bay'), x: pose.x + 40, y: pose.y, radius: 40,
      isConstructed: true, constructionProgress: 0, constructionCost: 0, isDeconstructing: false,
      minerals: 0, storedPower: 0, level: 1,
      hold: { goods: { core: 2, salvage: 100 }, blueprints: [] },
    });
    expect(room.spawnLivingWorldBot({ botId: 'hauler-test-1', kind: 'trader-hauler', x: pose.x + 900, y: pose.y })).toBe(true);
    clock.now += 1000;
    t.tick(clock.now);
    const last = targets.filter((c) => c.id === hid).pop()!;
    const hauler = room.getBotPose('hauler-test-1')!;
    expect(Math.hypot(last.x - hauler.x, last.y - hauler.y)).toBeLessThan(1);
    expect(room._internals.structureRegistry.get('test-raid-bay')!.hold?.goods.core).toBe(2); // not raided

    // The hauler leaves the hunting range ⇒ back to raiding.
    room.despawnLivingWorldBot('hauler-test-1');
    clock.now += 1000;
    t.tick(clock.now);
    expect(room._internals.structureRegistry.get('test-raid-bay')!.hold?.goods.core ?? 0).toBe(0);
  }, 30_000);

  it('the nexus sector is claimed by the robots (and held through a dip)', async () => {
    let clock: { now: number };
    ({ h, t, clock } = await boot());
    expect(t.sectorOwner(ENTRY)).toBeNull();
    for (let s = 0; s < 120; s++) { clock.now += 1000; t.tick(clock.now); }
    expect(t.sectorOwner(ENTRY)).toEqual({ factionId: 'robots', contested: false });
    expect(t.heldSectors()).toContain(ENTRY);
    // The neighbour (no robots once they've gathered at home, no nexus) stays free.
    expect(t.sectorOwner(INNER)).toBeNull();
  }, 30_000);
});
