/**
 * Structures plan, Phase 5 — defensive turrets, through the real SectorRoom.
 * A built + powered turret near a drone aims at it and damages it through the
 * standard `applyDamage` path. Turret ticks driven deterministically.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { STARTER_STRUCTURE_KINDS } from '../../../src/shared-types/blueprints.js';
import { deckSpot, siteAnchor, siteHex } from '../../../src/server/structures/deckScene.testutil.js';

/** Every room is a deck room: the Capital fills plate (0, 0), a relay
 *  connector anchors the next plate (1, 0) and the leaves stand on its hexes.
 *  A turret snaps to the top third of its hex; the drone sits 500 u above it
 *  (open space, nothing on the line). */
const CAP = deckSpot(0, 0), RELAY = siteAnchor();
const SOLAR = siteHex(3), SOLAR2 = siteHex(2), TURRET = siteHex(1), MINER = siteHex(3);
/** The hex of plate (1, 0) facing the Capital: a small turret fits there, its
 *  top-third slot ~75 u off the Capital's box. */
const NEAR_CAP = deckSpot(1, 0, 2);

/** Turrets lock before they fire (root invariant #19); these tests check what
 *  a turret fires, so the room's structure locks complete at once (testMode
 *  `instantLock`, honoured room-wide for structure turrets). */
const INSTANT_LOCK = { instantLock: true };

/** Room-PRIVATE collaborators the WS-8 shot tests observe — `missileSim` +
 *  `projectiles.liveProjectiles` are private fields (not on the `_internals`
 *  surface), reached by the same room-cast the missileLifecycle test uses. */
interface RoomShotPrivates {
  missileSim: { size(): number };
  projectiles: { liveProjectiles: Map<string, { ownerId: string }> };
}

async function placeAndWait(
  harness: SectorTestHarness,
  room: Awaited<ReturnType<SectorTestHarness['connectAs']>>,
  kind: string,
  x: number,
  y: number,
  rot?: number,
): Promise<string> {
  const internals = harness.getServerRoom()!._internals;
  const before = new Set<string>();
  for (const r of internals.structureRegistry.all()) before.add(r.id);
  // Economy v2 W4b — a non-starter kind is placed from a PACKED item: stock
  // one in the Capital first (this test is about turrets, not packing).
  if (!STARTER_STRUCTURE_KINDS.includes(kind)) {
    const cap = [...internals.structureRegistry.all()].find((r) => r.kind === 'capital');
    if (cap) {
      cap.hold ??= { goods: {}, blueprints: [] };
      (cap.hold.packed ??= []).push({ product: `structure:${kind}`, quality: 50 });
    }
  }
  room.send('place_structure', { type: 'place_structure', kind, x, y, rot });
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    for (const r of internals.structureRegistry.all()) {
      if (!before.has(r.id)) return r.id;
    }
    await harness.advance(40);
  }
  throw new Error(`structure ${kind} never placed`);
}

describe('SectorRoom integration — turret (Phase 5)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => { if (harness) await harness.cleanup(); });

  it('a powered turret damages a drone in range; an idle one (no drone) does not', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1', INSTANT_LOCK);
    const internals = harness.getServerRoom()!._internals;

    await placeAndWait(harness, room, 'capital', CAP.x, CAP.y, 180); // crane bay pad south
    // WS-5: leaves route via a Connector relay (the plate's anchor).
    await placeAndWait(harness, room, 'connector', RELAY.x, RELAY.y);
    const sol = await placeAndWait(harness, room, 'solar', SOLAR.x, SOLAR.y); // offsets turret draw
    const turret = await placeAndWait(harness, room, 'turret', TURRET.x, TURRET.y);
    // Idle drone parked in range of the turret.
    const t1 = internals.structureRegistry.get(turret)!;
    expect(internals.spawnTestDrone('mob-1', t1.x, t1.y + 500)).toBe(true);
    for (let i = 0; i < 120; i++) internals.pulseStructureGrid();
    expect(internals.structureRegistry.get(sol)!.isConstructed).toBe(true);
    expect(internals.structureRegistry.get(turret)!.isConstructed).toBe(true);

    const before = internals.swarmHealth.get('mob-1')!;
    expect(before).toBeGreaterThan(0);

    // Fire once → the drone takes turret damage.
    internals.tickStructureTurrets();
    const after = internals.swarmHealth.get('mob-1');
    // Either it lost health, or one shot already overkilled it (evicted).
    if (after !== undefined) {
      expect(after).toBeLessThan(before);
    } else {
      expect(internals.swarmRegistry.get('mob-1') ?? null).toBeNull();
    }
    // The turret locked onto the drone (aim line target set).
    expect(internals.structureRegistry.get(turret)!.turretTargetEntityId).toBeDefined();
  }, 25_000);

  it('a Bolt Turret SPAWNS a travelling projectile owned by the turret (WS-8, real room)', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1', INSTANT_LOCK);
    const serverRoom = harness.getServerRoom()!;
    const internals = serverRoom._internals;
    const priv = serverRoom as unknown as RoomShotPrivates;
    await placeAndWait(harness, room, 'capital', CAP.x, CAP.y, 180); // crane bay pad south
    await placeAndWait(harness, room, 'connector', RELAY.x, RELAY.y);
    await placeAndWait(harness, room, 'solar', SOLAR.x, SOLAR.y);
    const bolt = await placeAndWait(harness, room, 'laser_bolt_turret', TURRET.x, TURRET.y);
    const b1 = internals.structureRegistry.get(bolt)!;
    internals.spawnTestDrone('mob-bolt', b1.x, b1.y + 500);
    for (let i = 0; i < 150; i++) internals.pulseStructureGrid();
    expect(internals.structureRegistry.get(bolt)!.isConstructed).toBe(true);

    // A Bolt Turret SPAWNS a travelling projectile owned by the turret (NOT the
    // existing turret's instant hitscan damage). Observe the spawn directly off
    // the projectile pipeline — robust, no flight-timing dependency.
    const before = priv.projectiles.liveProjectiles.size;
    internals.tickStructureTurrets();
    expect(priv.projectiles.liveProjectiles.size).toBe(before + 1);
    let ownedByTurret = false;
    for (const p of priv.projectiles.liveProjectiles.values()) if (p.ownerId === bolt) ownedByTurret = true;
    expect(ownedByTurret).toBe(true);
    expect(internals.structureRegistry.get(bolt)!.turretTargetEntityId).toBeDefined();
  }, 25_000);

  it('a Missile Turret LAUNCHES a homing missile; it never targets the friendly Capital (WS-8 drones-only)', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1', INSTANT_LOCK);
    const serverRoom = harness.getServerRoom()!;
    const internals = serverRoom._internals;
    const priv = serverRoom as unknown as RoomShotPrivates;
    const cap = await placeAndWait(harness, room, 'capital', CAP.x, CAP.y, 180); // crane bay pad south
    await placeAndWait(harness, room, 'connector', RELAY.x, RELAY.y);
    await placeAndWait(harness, room, 'solar', SOLAR.x, SOLAR.y);
    // Extra power (missile draws 30), below the turret's line to the drone: a
    // turret holds fire over its own structure (NPC line of fire, friendly fire slice 2).
    await placeAndWait(harness, room, 'solar', SOLAR2.x, SOLAR2.y);
    const mt = await placeAndWait(harness, room, 'missile_turret', NEAR_CAP.x, NEAR_CAP.y);
    const m1 = internals.structureRegistry.get(mt)!;
    internals.spawnTestDrone('mob-msl', m1.x, m1.y + 500);
    for (let i = 0; i < 250; i++) internals.pulseStructureGrid();
    expect(internals.structureRegistry.get(mt)!.isConstructed).toBe(true);
    // P2d — missiles spend munitions: stock the Capital with one unit.
    internals.structureRegistry.get(cap)!.hold = { goods: { munitions: 1 }, blueprints: [] };

    const capBefore = internals.swarmHealth.get(cap)!;
    const before = priv.missileSim.size();
    internals.tickStructureTurrets();
    // The turret LAUNCHES a homing missile (not a beam/bolt) + locks onto the drone.
    expect(priv.missileSim.size()).toBe(before + 1);
    expect(internals.structureRegistry.get(mt)!.turretTargetEntityId).toBeDefined();
    // Let it fly. The Capital's hull is CLOSER to the turret (~75 u) than the
    // drone (500 u): a broken "any-non-owner" missile would home on the Capital.
    // With drones-only it flies AWAY toward the drone, so the Capital stays untouched.
    await harness.advance(1500);
    expect(internals.swarmHealth.get(cap)).toBe(capBefore);
  }, 30_000);

  it('P2d: a Missile Turret with no munitions in storage does not fire, and says so', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1', INSTANT_LOCK);
    const serverRoom = harness.getServerRoom()!;
    const internals = serverRoom._internals;
    const priv = serverRoom as unknown as RoomShotPrivates;
    const cap = await placeAndWait(harness, room, 'capital', CAP.x, CAP.y, 180); // crane bay pad south
    await placeAndWait(harness, room, 'connector', RELAY.x, RELAY.y);
    await placeAndWait(harness, room, 'solar', SOLAR.x, SOLAR.y);
    await placeAndWait(harness, room, 'solar', SOLAR2.x, SOLAR2.y); // off the line (see above)
    const mt = await placeAndWait(harness, room, 'missile_turret', NEAR_CAP.x, NEAR_CAP.y);
    const m2 = internals.structureRegistry.get(mt)!;
    internals.spawnTestDrone('mob-msl2', m2.x, m2.y + 500);
    for (let i = 0; i < 250; i++) internals.pulseStructureGrid();
    internals.structureRegistry.get(cap)!.hold = { goods: {}, blueprints: [] };
    const before = priv.missileSim.size();
    internals.tickStructureTurrets();
    expect(priv.missileSim.size()).toBe(before);
    expect(internals.structureRegistry.get(mt)!.noAmmo).toBe(true);
    // One unit of munitions loads a magazine and it fires.
    internals.structureRegistry.get(cap)!.hold = { goods: { munitions: 1 }, blueprints: [] };
    internals.tickStructureTurrets();
    expect(priv.missileSim.size()).toBe(before + 1);
    expect(internals.structureRegistry.get(mt)!.noAmmo).toBe(false);
    expect(internals.structureRegistry.get(cap)!.hold!.goods.munitions ?? 0).toBe(0);
  }, 30_000);

  it('an unpowered turret (grid overdrawn by a DRILLING miner) does not fire', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1', INSTANT_LOCK);
    const internals = harness.getServerRoom()!._internals;
    await placeAndWait(harness, room, 'capital', CAP.x, CAP.y, 180); // crane bay pad south
    // WS-5: leaves route via the plate's relay connector.
    await placeAndWait(harness, room, 'connector', RELAY.x, RELAY.y);
    const turret = await placeAndWait(harness, room, 'turret', TURRET.x, TURRET.y);
    // A miner on another hex of the plate, to push the grid negative.
    const miner = await placeAndWait(harness, room, 'miner', MINER.x, MINER.y);
    const tr = internals.structureRegistry.get(turret)!, mr = internals.structureRegistry.get(miner)!;
    internals.spawnTestDrone('mob-2', tr.x, tr.y + 500);
    // Active power: an idle miner only trickles, so give it a rock to drill
    // (below the plate, in mining range); its full draw is what overdraws the grid.
    internals.spawnTestAsteroid('drill-rock', mr.x, mr.y - 700, 30);
    for (let i = 0; i < 400; i++) internals.pulseStructureGrid();
    expect(internals.structureRegistry.get(turret)!.isConstructed).toBe(true);
    expect(internals.structureRegistry.get(miner)!.isConstructed).toBe(true);

    const minerRec = internals.structureRegistry.get(miner)!;
    // Brown-out alternates; stop on a pulse where the miner is drilling.
    for (let i = 0; i < 3 && minerRec.drawFull !== true; i++) internals.pulseStructureGrid();
    expect(minerRec.drawFull).toBe(true);
    const before = internals.swarmHealth.get('mob-2')!;
    internals.tickStructureTurrets();
    // capital 50 − turret idle 3 − drilling miner 60 = −13 → unpowered → no shot.
    expect(internals.swarmHealth.get('mob-2')).toBe(before);
    expect(internals.structureRegistry.get(turret)!.turretTargetEntityId).toBeUndefined();
  }, 25_000);
});
