import { describe, it, expect, beforeEach } from 'vitest';
import { StructureRegistry } from './StructureRegistry.js';
import { StructurePlacementSubsystem } from './StructurePlacementSubsystem.js';
import { StructureGridSubsystem, resolveTurretBeam } from './StructureGridSubsystem.js';
import { AMMO_SHOTS_PER_UNIT } from '../../shared-types/ammo.js';
import { BUILD_STALL_NOT_CONNECTED } from '../../shared-types/structureStateWire.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { getWeapon } from '../../core/combat/WeaponCatalogue.js';
import {
  CONSTRUCTION_PULSE_AMOUNT,
  REPAIR_PULSE_AMOUNT,
  REPAIR_COST_PER_HP,
  MINING_BEAM_CADENCE_MS,
  TRANSFER_PULSE_MS,
} from '../../core/structures/structureGridConstants.js';
import { deckSpot, layDeckBase, siteAnchor, siteHex } from './deckScene.testutil.js';

/** Shared harness: a real registry + health map, with placement + grid wired
 *  over the same state (the way SectorRoom wires them). */
function makeHarness(
  asteroid?: { entityId: number; x: number; y: number; range?: number; resources?: number },
  drone?: { id: string; entityId: number; x: number; y: number },
  /** The room's grid pulse period (`structureGridPulseMs`); absent ⇒ 1 s. */
  pulseMs?: number,
) {
  const registry = new StructureRegistry();
  registry.deck = true; // every room is a deck room
  const health = new Map<string, number>();
  const despawned: string[] = [];
  const damage: Array<{ targetId: string; shooterId: string; amount: number }> = [];
  const beams: Array<{ shooterId: string; targetId: string; mountId?: string; fromX: number; fromY: number; toX: number; toY: number }> = [];
  const projectiles: Array<{ shooterId: string; x: number; y: number; vx: number; vy: number; damage: number; radius: number; maxTicks: number; weaponId: string }> = [];
  const missiles: Array<{ shooterId: string; x: number; y: number; dirX: number; dirY: number; weaponId: string }> = [];
  let counter = 0;
  /** The room's game tick the rig gate reads (`rigTick`). */
  const clock = { tick: 0 };

  const placement = new StructurePlacementSubsystem({
    spawnStructure: () => true,
    seedHealth: (id, hp) => health.set(id, hp),
    despawn: (id) => { despawned.push(id); health.delete(id); },
    clamp: (x, y) => ({ x, y }),
    nextId: () => `s${counter++}`,
    registry,
  });
  // Phase V (plan soft-leaping-truffle v2): structures grew ~3.5× (footprints)
  // while the 600 u connection range stayed fixed. Scaling every layout
  // coordinate by the same factor keeps each test's relationships (overlap,
  // in-range, line of sight) intact without re-deriving every pose by hand.
  // structure-restyle 3i gave the Capital a crane bay pad on its +y side, so
  // every test here turns the Capital 180° unless it asks for a rotation.
  // structure-shapes S9 removed the pad (hover drop); the turn is kept so the
  // layouts' socket picks stay as they were.
  const bound = placement.place.bind(placement);
  const origPlace: typeof bound = (owner, kind, x, y, opts) =>
    bound(owner, kind, x, y, kind === 'capital' && opts?.rot === undefined ? { ...opts, rot: 180 } : opts);
  placement.place =(owner, kind, x, y, opts) => origPlace(owner, kind, x * LAYOUT_SCALE, y * LAYOUT_SCALE, opts);
  /** Unscaled placement — for tests laid out directly in phase-V footprint units
   *  (the Solar's 360×150 aspect breaks a uniform scale's range + sightlines). */
  const placeRaw = origPlace;

  const grid = new StructureGridSubsystem({
    registry,
    getHealth: (id) => health.get(id) ?? 0,
    setHealth: (id, hp) => health.set(id, hp),
    despawn: (id) => { despawned.push(id); health.delete(id); },
    findNearestAsteroid: (x, y, range) => {
      if (!asteroid) return null;
      // WS-4: skip exhausted rocks (mirrors SectorRoom.findNearestAsteroid).
      if (asteroid.resources !== undefined && asteroid.resources <= 0) return null;
      if (Math.hypot(asteroid.x - x, asteroid.y - y) > range) return null;
      return { entityId: asteroid.entityId, x: asteroid.x, y: asteroid.y };
    },
    drawAsteroidResources: (entityId, amount) => {
      if (!asteroid || asteroid.entityId !== entityId || asteroid.resources === undefined) return amount;
      const drawn = Math.min(amount, asteroid.resources);
      asteroid.resources -= drawn;
      return drawn;
    },
    findNearestDrone: (x, y, range) => {
      if (!drone) return null;
      if (Math.hypot(drone.x - x, drone.y - y) > range) return null;
      return { id: drone.id, entityId: drone.entityId, x: drone.x, y: drone.y };
    },
    applyDamage: (targetId, shooterId, amount) => damage.push({ targetId, shooterId, amount }),
    broadcastBeam: (shooterId, fromX, fromY, toX, toY, targetId, mountId) =>
      beams.push({ shooterId, targetId, mountId, fromX, fromY, toX, toY }),
    spawnProjectile: (shooterId, x, y, vx, vy, dmg, radius, maxTicks, weaponId) =>
      projectiles.push({ shooterId, x, y, vx, vy, damage: dmg, radius, maxTicks, weaponId }),
    spawnMissile: (shooterId, x, y, dirX, dirY, def) =>
      missiles.push({ shooterId, x, y, dirX, dirY, weaponId: def.id }),
    rigTick: () => clock.tick,
    pulseMs,
  });
  // These tests cover cadence, weapon modes and ammo, not lock timing
  // (StructureMountTicker.test.ts locks that): opt into the testMode instant
  // lock so "the first tick fires" still holds.
  grid.setInstantTurretLocks(true);

  let now = 0;
  const pulse = () => { now += pulseMs ?? 1000; return grid.pulse(now); };
  return { registry, health, despawned, damage, beams, projectiles, missiles, placement, placeRaw, grid, pulse, asteroid, clock };
}

const OWNER = 'player-1';
/** See the placement wrapper in makeHarness. */
const LAYOUT_SCALE = 3.5;

/**
 * A deck base (`deckScene.testutil.ts`): the Capital on plate (0, 0) and a
 * connector anchoring the site plate beside it. Buildings stand on the site
 * plate's free hexes (`HEX`) and cable to the anchor (a deck link: any
 * range, no line of sight, never filling the anchor's cap). Returns the
 * Capital and the anchor, the anchor still a blueprint.
 */
function deckBase(h: ReturnType<typeof makeHarness>): { cap: string; con: string } {
  const { capital, anchors } = layDeckBase(h.registry, h.placeRaw, OWNER);
  return { cap: capital, con: anchors[0]! };
}

/** WS-5 (R2.10): a leaf never links to the Capital directly; it routes
 *  through a Connector. `deckBase` with the anchor force-built: the relay
 *  adds 0 net power, so it never perturbs a test's power math. */
function relayConnector(h: ReturnType<typeof makeHarness>): string {
  const { con: c } = deckBase(h);
  const rec = h.registry.get(c)!;
  rec.isConstructed = true;
  rec.constructionProgress = rec.constructionCost;
  h.health.set(c, getStructureKind('connector').maxHealth);
  h.registry.topologyDirty = true;
  return c;
}

/** The site plate's anchor spot and free hexes. */
const ANCHOR = siteAnchor();
const HEX = [0, 1, 2, 3, 4].map(siteHex);
/** A rock in a miner's reach: the miner on HEX[1], the rock just past it. */
const MINER_AT = HEX[1]!;
const ROCK = { x: MINER_AT.x - 80, y: MINER_AT.y + 180 };
/** A drone in a turret's reach, straight out from the turret on HEX[0]. */
const TURRET_AT = HEX[0]!;
const DRONE_AT = { x: TURRET_AT.x, y: TURRET_AT.y + 480 };

describe('StructureGridSubsystem — estimateBuildEtaMs (Phase-1 issue 1/2)', () => {
  let h: ReturnType<typeof makeHarness>;
  beforeEach(() => { h = makeHarness(); });

  const ratePerMs = CONSTRUCTION_PULSE_AMOUNT / TRANSFER_PULSE_MS;

  // Topology (the routing graph) is (re)built on pulse(), so estimates are
  // meaningful AFTER the first pulse — exactly the production order (the slice
  // is rebuilt after pulse()).
  it('estimates remaining ms at the steady delivery rate', () => {
    const { con: conn } = deckBase(h); // pre-built bank, plenty of minerals; blueprint anchor routes to it
    h.pulse(); // build topology + deliver one pulse
    const rec = h.registry.get(conn)!;
    expect(rec.constructionProgress).toBeGreaterThan(0);
    expect(h.grid.estimateBuildEtaMs(rec)).toBeCloseTo(
      (rec.constructionCost - rec.constructionProgress) / ratePerMs,
      3,
    );
  });

  it('shrinks as construction progresses', () => {
    const { con: conn } = deckBase(h);
    const rec = h.registry.get(conn)!;
    h.pulse(); // topology + first delivery
    const before = h.grid.estimateBuildEtaMs(rec)!;
    h.pulse(); // more progress
    const after = h.grid.estimateBuildEtaMs(rec)!;
    expect(after).toBeLessThan(before);
  });

  it('is null once built', () => {
    const { con: conn } = deckBase(h);
    const rec = h.registry.get(conn)!;
    rec.isConstructed = true;
    rec.constructionProgress = rec.constructionCost;
    expect(h.grid.estimateBuildEtaMs(rec)).toBeNull();
  });

  it('is null (stalled) when no Capital with minerals can route to it', () => {
    const { cap, con: conn } = deckBase(h);
    h.pulse(); // build topology
    h.registry.get(cap)!.minerals = 0; // bank dry → build stalled
    expect(h.grid.estimateBuildEtaMs(h.registry.get(conn)!)).toBeNull();
  });

  // Invariant 15 — the ETA the build bar shows must match how long the build
  // REALLY takes. Seen live (base-build-test, 100 ms pulse): a Solar built in
  // ~8 s while its label read 1m 7s — the estimate assumed a 1 s pulse.
  // Measures the real build by pulsing to completion, at several pulse periods.
  for (const pulseMs of [1000, 250, 100]) {
    it(`agrees with the real build time at a ${pulseMs} ms pulse`, () => {
      const hp = makeHarness(undefined, undefined, pulseMs);
      const { con: conn } = deckBase(hp);
      const rec = hp.registry.get(conn)!;
      hp.pulse(); // topology + first delivery
      const eta = hp.grid.estimateBuildEtaMs(rec)!;
      let pulses = 0;
      while (!rec.isConstructed && pulses < 10_000) { hp.pulse(); pulses++; }
      expect(rec.isConstructed).toBe(true);
      // Within one pulse (the last pulse may only part-fill).
      expect(Math.abs(eta - pulses * pulseMs)).toBeLessThanOrEqual(pulseMs);
    });
  }

  it('times a prepaid (packed) build, which needs no route or minerals', () => {
    const hp = makeHarness(undefined, undefined, 250);
    const conn = hp.placement.place(OWNER, 'connector', 0, 140)!; // no Capital at all
    const rec = hp.registry.get(conn)!;
    rec.prepaid = true;
    hp.pulse();
    const eta = hp.grid.estimateBuildEtaMs(rec);
    expect(eta).not.toBeNull();
    let pulses = 0;
    while (!rec.isConstructed && pulses < 10_000) { hp.pulse(); pulses++; }
    expect(rec.isConstructed).toBe(true);
    expect(Math.abs(eta! - pulses * 250)).toBeLessThanOrEqual(250);
  });
});

// Owner play-test: a fresh account's Shipyard stalled at 92% with no reason —
// the starting bank ran dry. The stall must say "needs minerals" and how many.
describe('StructureGridSubsystem — buildStallReason (stall reason)', () => {
  let h: ReturnType<typeof makeHarness>;
  beforeEach(() => { h = makeHarness(); });

  it('reports the minerals still owed when the bank is dry', () => {
    const { cap, con: conn } = deckBase(h);
    h.pulse(); // topology + a first delivery
    h.registry.get(cap)!.minerals = 0; // bank dry
    h.pulse(); // no progress this pulse
    const rec = h.registry.get(conn)!;
    expect(h.grid.estimateBuildEtaMs(rec)).toBeNull();
    expect(h.grid.buildStallReason(rec)).toBe(rec.constructionCost - rec.constructionProgress);
  });

  it('is null while the bank can still pay', () => {
    const { con: conn } = deckBase(h);
    h.pulse();
    expect(h.grid.buildStallReason(h.registry.get(conn)!)).toBeNull();
  });

  it('says not connected when no Capital routes to it', () => {
    const conn = h.placement.place(OWNER, 'connector', 0, 140)!;
    h.pulse();
    const rec = h.registry.get(conn)!;
    expect(h.grid.estimateBuildEtaMs(rec)).toBeNull();
    expect(h.grid.buildStallReason(rec)).toBe(BUILD_STALL_NOT_CONNECTED);
  });

  it('a Capital route that is dry is a minerals stall, not a missing connection', () => {
    const { cap, con: conn } = deckBase(h);
    h.pulse();
    h.registry.get(cap)!.minerals = 0;
    expect(h.grid.buildStallReason(h.registry.get(conn)!)).not.toBe(BUILD_STALL_NOT_CONNECTED);
  });
});

describe('StructureGridSubsystem — action helpers (Phase-1 issue 6)', () => {
  let h: ReturnType<typeof makeHarness>;
  beforeEach(() => { h = makeHarness(); });

  it('clearConnections severs every connection touching a structure', () => {
    const { con: conn } = deckBase(h); // the anchor auto-connects to the capital
    expect(h.registry.connectionCount(conn)).toBeGreaterThan(0);
    expect(h.grid.clearConnections(conn)).toBe(true);
    expect(h.registry.connectionCount(conn)).toBe(0);
  });

  it('reconnect re-links a stranded structure to the nearest hub', () => {
    const { con: conn } = deckBase(h);
    h.grid.clearConnections(conn);
    expect(h.registry.connectionCount(conn)).toBe(0);
    expect(h.grid.reconnect(conn)).toBe(true);
    expect(h.registry.connectionCount(conn)).toBeGreaterThan(0);
  });

  it('both return false for an unknown id', () => {
    expect(h.grid.clearConnections('nope')).toBe(false);
    expect(h.grid.reconnect('nope')).toBe(false);
  });

  // Phase 5 — "Clearing all connections instantly reconnects, so it's pointless."
  // The 1 Hz `processReconnect` sweep re-wired ANY structure at 0 connections,
  // so a deliberately-cleared (or hub-death-orphaned) structure was instantly
  // re-linked. A structure that has EVER connected must stay orphaned until the
  // player manually reconnects.
  it('a CLEARED structure stays orphaned across pulses — the sweep must NOT auto-reconnect it', () => {
    const { con: conn } = deckBase(h); // the anchor auto-connects to the capital on place
    expect(h.registry.connectionCount(conn)).toBeGreaterThan(0);

    h.grid.clearConnections(conn);
    expect(h.registry.connectionCount(conn)).toBe(0);

    // Pre-fix: the next pulse's processReconnect re-wires it instantly.
    h.pulse();
    h.pulse();
    expect(h.registry.connectionCount(conn)).toBe(0); // STAYS orphaned

    // The player's explicit manual reconnect still works.
    expect(h.grid.reconnect(conn)).toBe(true);
    expect(h.registry.connectionCount(conn)).toBeGreaterThan(0);
  });

  // Guard the OTHER direction (Issue 2, 2026-06-10): a structure that has NEVER
  // connected is still eligible for the auto-connect sweep — the cleared-skip
  // keys off `hasEverConnected`, which is false until the first link is made.
  it('tracks hasEverConnected — false until the first link, true after, surviving a clear', () => {
    layDeckBase(h.registry, h.placeRaw, OWNER, []); // the Capital alone
    const sol = h.placement.place(OWNER, 'solar', 0, 5000)!; // far away → strands at placement
    expect(h.registry.hasEverConnected(sol)).toBe(false); // never connected ⇒ sweep-eligible
    const conn = h.placeRaw(OWNER, 'connector', ANCHOR.x, ANCHOR.y)!; // anchors the site plate, connects to capital on place
    expect(h.registry.hasEverConnected(conn)).toBe(true);
    h.grid.clearConnections(conn);
    expect(h.registry.hasEverConnected(conn)).toBe(true); // clear does NOT reset it ⇒ sweep skips it
  });
});

describe('StructureGridSubsystem — batteries (full power buffer)', () => {
  let h: ReturnType<typeof makeHarness>;
  beforeEach(() => { h = makeHarness(); });

  /** Force a placed blueprint straight to its built state (skip the slow
   *  construction pulses) + dirty topology so the next pulse relays it. */
  const build = (id: string, kind: string): void => {
    const rec = h.registry.get(id)!;
    rec.isConstructed = true;
    rec.constructionProgress = rec.constructionCost;
    h.health.set(id, getStructureKind(kind).maxHealth);
    h.registry.topologyDirty = true;
  };

  it('charges from a powered grid surplus and caps at capacity', () => {
    relayConnector(h); // Capital pre-built, +50 surplus; WS-5: battery routes to it via a Connector
    const bat = h.placeRaw(OWNER, 'battery', HEX[0]!.x, HEX[0]!.y)!;
    build(bat, 'battery');
    expect(h.registry.get(bat)!.storedPower).toBe(0);

    const capacity = getStructureKind('battery').powerStorageCapacity!; // 300
    for (let i = 0; i < 6; i++) h.pulse(); // +50/pulse → 300 by pulse 6
    expect(h.registry.get(bat)!.storedPower).toBe(capacity);
    h.pulse(); // full → no overflow
    expect(h.registry.get(bat)!.storedPower).toBe(capacity);
  });

  it('discharges to keep a deficit grid powered, then browns out when empty', () => {
    // An asteroid in range: the miner DRILLS (active power, full 60 draw).
    h = makeHarness({ entityId: 9, ...ROCK });
    relayConnector(h); // Capital +50; WS-5: battery + miner route via this Connector
    const bat = h.placeRaw(OWNER, 'battery', HEX[0]!.x, HEX[0]!.y)!;
    const miner = h.placeRaw(OWNER, 'miner', MINER_AT.x, MINER_AT.y)!; // -60 once built
    build(bat, 'battery');
    // Charge while the miner is still a blueprint (contributes 0): +50/pulse.
    for (let i = 0; i < 6; i++) h.pulse();
    expect(h.registry.get(bat)!.storedPower).toBe(300);

    // Bring the miner online and ACTIVE (drilling: full draw) → component
    // balance 50 - 60 = -10/pulse. (Idle it would draw only the 20 % trickle.)
    build(miner, 'miner');
    h.pulse(); // idle draw (12): powered, finds the rock, starts drilling (60)
    h.pulse();
    // Battery covers the shortfall → miner stays powered despite a negative net.
    expect(h.grid.powerSummaryFor(miner).netPower).toBe(-10);
    expect(h.grid.powerSummaryFor(miner).powered).toBe(true);
    // Battery rescue reads full supply (raw grid: 50 / 60), so doors run at full speed.
    expect(h.grid.powerSummaryFor(miner).supplyFrac).toBe(1);
    expect(h.registry.get(bat)!.storedPower).toBe(290); // 300 - 10

    // 29 more pulses drain the remaining 290 at 10/pulse → empty.
    for (let i = 0; i < 29; i++) h.pulse();
    expect(h.registry.get(bat)!.storedPower).toBe(0);
    // No charge left + a -10 balance → brown-out: the miner stops drilling,
    // drops to its idle trickle, and the grid recovers (active power).
    h.pulse();
    expect(h.registry.get(miner)!.miningTargetEntityId).toBeUndefined();
    expect(h.grid.powerSummaryFor(miner).netPower).toBe(50 - 12);
    expect(h.grid.powerSummaryFor(miner).powered).toBe(true);
  });

  it('a battery with no capital path stays inert (capital-less island)', () => {
    // Battery + solar far from any capital → unpowered island, no charge.
    const sol = h.placement.place(OWNER, 'solar', 4000, 0)!;
    const bat = h.placement.place(OWNER, 'battery', 4200, 0)!; // clear of the 1000-wide Solar (scaled)
    build(sol, 'solar');
    build(bat, 'battery');
    for (let i = 0; i < 5; i++) h.pulse();
    expect(h.registry.get(bat)!.storedPower).toBe(0);
  });

  // Bug fix — every battery function keyed on kind === 'battery', so a Battery
  // Bank (powerStorageCapacity 3000) never charged, discharged or backed a fence.
  it('a Battery Bank charges past a single battery cap, using its own capacity', () => {
    relayConnector(h); // Capital +50 surplus
    const bank = h.placeRaw(OWNER, 'battery_bank', HEX[2]!.x, HEX[2]!.y)!;
    expect(bank).toBeTruthy();
    build(bank, 'battery_bank');
    for (let i = 0; i < 8; i++) h.pulse(); // +50/pulse → 400 (> a battery's 300)
    expect(h.registry.get(bank)!.storedPower).toBe(400);
    const capacity = getStructureKind('battery_bank').powerStorageCapacity!; // 3000
    for (let i = 0; i < 60; i++) h.pulse();
    expect(h.registry.get(bank)!.storedPower).toBe(capacity);
  });

  it('a Battery Bank covers a deficit and backs the fence buffer', () => {
    h = makeHarness({ entityId: 9, ...ROCK });
    relayConnector(h); // Capital +50
    const bank = h.placeRaw(OWNER, 'battery_bank', HEX[2]!.x, HEX[2]!.y)!;
    const miner = h.placeRaw(OWNER, 'miner', MINER_AT.x, MINER_AT.y)!; // -60 once drilling
    build(bank, 'battery_bank');
    h.pulse();
    h.registry.get(bank)!.storedPower = 1000;
    build(miner, 'miner');
    h.pulse(); // idle draw, finds the rock, starts drilling
    h.pulse();
    expect(h.grid.powerSummaryFor(miner).netPower).toBe(-10);
    expect(h.grid.powerSummaryFor(miner).powered).toBe(true);
    expect(h.registry.get(bank)!.storedPower).toBe(1028); // 1000 + 38 (idle pulse) - 10
    // Shield-fence buffer: the bank's charge counts and drains.
    expect(h.grid.componentBatteryCharge(miner)).toBe(1028);
    expect(h.grid.drainComponentBatteries(miner, 128)).toBe(128);
    expect(h.registry.get(bank)!.storedPower).toBe(900);
  });
});

describe('StructureGridSubsystem — auto-connect on place', () => {
  let h: ReturnType<typeof makeHarness>;
  beforeEach(() => { h = makeHarness(); });

  it('a connector placed in range of the capital auto-links to it', () => {
    const { cap, con } = deckBase(h); // the anchor on the plate beside the Capital's
    expect(h.registry.hasConnection(cap, con)).toBe(true);
    expect(h.registry.connectionCount(con)).toBe(1);
  });

  it('a leaf placed near another leaf (no hub in range) stays unconnected', () => {
    const cap = h.placement.place(OWNER, 'capital', 0, 0)!;
    expect(cap).toBeTruthy();
    // Two solars far from the capital but near each other → hub rule blocks them.
    const s1 = h.placement.place(OWNER, 'solar', 3000, 0)!;
    const s2 = h.placement.place(OWNER, 'solar', 3000, 120)!;
    expect(h.registry.connectionCount(s1)).toBe(0);
    expect(h.registry.connectionCount(s2)).toBe(0);
  });

  it('does not connect structures owned by different players', () => {
    const { capital: cap } = layDeckBase(h.registry, h.placeRaw, OWNER, []);
    const con = h.placeRaw('player-2', 'connector', ANCHOR.x, ANCHOR.y)!;
    expect(con).toBeTruthy();
    expect(h.registry.hasConnection(cap, con)).toBe(false);
  });
});

describe('StructureGridSubsystem — reconnect sweep (playtest 2026-06-10 Issue 2)', () => {
  let h: ReturnType<typeof makeHarness>;
  beforeEach(() => { h = makeHarness(); });

  it('a Connector placed near pre-existing leaves multi-connects to ALL of them at placement (WS-5 R2.17)', () => {
    // Three solars placed first, no hub yet → all auto-connect-on-place to nothing.
    const s1 = h.placeRaw(OWNER, 'solar', HEX[0]!.x, HEX[0]!.y)!;
    const s2 = h.placeRaw(OWNER, 'solar', HEX[2]!.x, HEX[2]!.y)!;
    const s3 = h.placeRaw(OWNER, 'solar', HEX[4]!.x, HEX[4]!.y)!;
    expect(h.registry.connectionCount(s1)).toBe(0);
    expect(h.registry.connectionCount(s2)).toBe(0);
    expect(h.registry.connectionCount(s3)).toBe(0);

    // Place the Capital, then a Connector hub anchoring the solars' plate (its
    // deck links reach the Capital AND all 3 solars). WS-5 R2.17 multi-connect: the
    // Connector's placement-connect grabs EVERY in-range legal partner at once —
    // the Capital (Connector↔Capital is legal) plus all 3 solars (Connector↔leaf)
    // — up to its cap of 6. (Pre-R2.17 nearest-only grabbed JUST the Capital and
    // the solars waited for the 1 Hz reconnect sweep; multi-connect wires them
    // immediately, which is the more direct fix for the 2026-06-10 Issue-2
    // "I placed a relay near my panels but they don't light up" complaint.)
    const { cap, con } = deckBase(h);
    expect(h.registry.hasConnection(con, cap), 'connector links to the capital').toBe(true);
    expect(h.registry.hasConnection(s1, con)).toBe(true);
    expect(h.registry.hasConnection(s2, con)).toBe(true);
    expect(h.registry.hasConnection(s3, con)).toBe(true);
    expect(h.registry.connectionCount(con)).toBe(4); // capital + 3 solars, within cap 6

    // The reconnect sweep is now a no-op for this scene (everything wired at
    // placement) — it must not double-link or sever.
    h.pulse();
    expect(h.registry.connectionCount(con)).toBe(4);
    expect(h.registry.hasConnection(s1, con)).toBe(true);
    expect(h.registry.hasConnection(s2, con)).toBe(true);
    expect(h.registry.hasConnection(s3, con)).toBe(true);
  });

  it('a leaf stranded by a hub AT CAPACITY connects once a slot frees', () => {
    // WS-5: leaves attach to Connectors, not the Capital. The capacity-limited
    // hub here is a Connector (maxConnections 6): six leaves fill it, so a 7th
    // leaf in range is stranded until a slot frees. On a deck a plate anchor's
    // deck links never fill its cap, so the hub is a plain connector (not at a
    // plate centre) on a plate no anchor holds: its links are ordinary cables
    // (range + line of sight + one per socket). Its south link is a Turret
    // where the Capital used to sit, as the Capital cannot cable to it there.
    const X = deckSpot(-3, 0, 0);
    const con = h.placeRaw(OWNER, 'connector', X.x, X.y)!;
    const conRec = h.registry.get(con)!;
    conRec.isConstructed = true;
    conRec.constructionProgress = conRec.constructionCost;
    h.health.set(con, getStructureKind('connector').maxHealth);
    const at = (kind: string, dx: number, dy: number, rot?: number): string =>
      h.placeRaw(OWNER, kind, X.x + dx, X.y + dy, rot === undefined ? undefined : { rot })!;
    // Fan the leaves at DISTINCT angles around the relay, one per hex face (a
    // connector holds one cable per socket). Radial sightlines from one hub
    // never cross, so no leaf blocks another's line-of-sight to the relay.
    // Since the Solar went 1000×880 (structure shapes A-solar) only four fit in
    // range round one relay, so a Turret and a Battery take the last two faces.
    const fillers = [
      at('turret', 0, -400), // south (a small leaf)
      at('solar', 900, 350), // north-east
      at('solar', -100, 750, 90), // north
      at('solar', -1060, 340), // north-west
      at('solar', 800, -650), // south-east
      at('battery', -400, -250), // west (a small leaf)
    ];
    expect(h.registry.connectionCount(con)).toBe(6); // 4 solars + turret + battery = full (all six sockets)
    const stranded = at('solar', -220, -950); // south, past the Turret
    h.pulse();
    expect(stranded).toBeTruthy(); // placed (clear of every filler)
    expect(h.registry.connectionCount(stranded)).toBe(0); // hub at capacity

    // Remove one filler (the south Turret, on the face the stranded leaf
    // looks at) → a socket frees → the next pulse
    // reconnects the stranded leaf.
    h.placement.remove(OWNER, fillers[0]!);
    h.pulse();
    expect(h.registry.hasConnection(stranded, con)).toBe(true);
  });

  it('the reconnect sweep is bounded — at most MAX_RECONNECT_ATTEMPTS_PER_PULSE retries per pulse', () => {
    // Many permanently-stranded leaves (no hub at all) must not be expensive:
    // the sweep caps attempts, so it never connects spuriously and never throws.
    for (let i = 0; i < 20; i++) h.placement.place(OWNER, 'solar', i * 200, 5000);
    expect(() => h.pulse()).not.toThrow();
    for (const rec of h.registry.all()) expect(h.registry.connectionCount(rec.id)).toBe(0);
  });
});

describe('StructureGridSubsystem — construction flow economy', () => {
  let h: ReturnType<typeof makeHarness>;
  beforeEach(() => { h = makeHarness(); });

  it('a connector blueprint builds up pulse-by-pulse, debiting the capital', () => {
    const { cap, con } = deckBase(h);
    const cost = getStructureKind('connector').constructionCost;
    const capRec = h.registry.get(cap)!;
    const conRec = h.registry.get(con)!;
    const startMinerals = capRec.minerals;
    expect(conRec.isConstructed).toBe(false);

    h.pulse();
    expect(conRec.constructionProgress).toBe(CONSTRUCTION_PULSE_AMOUNT);
    expect(capRec.minerals).toBe(startMinerals - CONSTRUCTION_PULSE_AMOUNT);

    // Drive to completion.
    const pulsesNeeded = Math.ceil(cost / CONSTRUCTION_PULSE_AMOUNT);
    for (let i = 1; i < pulsesNeeded; i++) h.pulse();
    expect(conRec.isConstructed).toBe(true);
    expect(conRec.constructionProgress).toBe(cost);
    // HP reset to full on completion.
    expect(h.health.get(con)).toBe(getStructureKind('connector').maxHealth);
  });

  it('construction PAUSES when the capital runs dry and RESUMES on refill', () => {
    const { cap, con } = deckBase(h);
    const capRec = h.registry.get(cap)!;
    const conRec = h.registry.get(con)!;

    h.pulse();
    const progressAfterOne = conRec.constructionProgress;
    expect(progressAfterOne).toBeGreaterThan(0);

    // Empty the bank → construction stalls (no progress, no negative minerals).
    capRec.minerals = 0;
    h.pulse();
    h.pulse();
    expect(conRec.constructionProgress).toBe(progressAfterOne);
    expect(capRec.minerals).toBe(0);

    // Refill → resumes exactly where it paused (no progress lost).
    capRec.minerals = 1000;
    h.pulse();
    expect(conRec.constructionProgress).toBe(progressAfterOne + CONSTRUCTION_PULSE_AMOUNT);
  });

  it('dead-end: a leaf behind an UNBUILT connector receives nothing until it completes', () => {
    const { con } = deckBase(h);
    const sol = h.placeRaw(OWNER, 'solar', HEX[0]!.x, HEX[0]!.y)!;
    const conRec = h.registry.get(con)!;
    const solRec = h.registry.get(sol)!;
    // Solar should hang off its plate's anchor connector, not the capital.
    expect(h.registry.hasConnection(sol, con)).toBe(true);

    // While the connector is a blueprint, the solar gets zero (can't relay
    // through a half-built node).
    const conCost = getStructureKind('connector').constructionCost;
    const pulsesToBuildCon = Math.ceil(conCost / CONSTRUCTION_PULSE_AMOUNT);
    for (let i = 0; i < pulsesToBuildCon; i++) {
      h.pulse();
      if (!conRec.isConstructed) expect(solRec.constructionProgress).toBe(0);
    }
    expect(conRec.isConstructed).toBe(true);
    expect(solRec.constructionProgress).toBe(0); // still 0 the pulse it completes

    // Now the connector relays → the solar starts building.
    h.pulse();
    expect(solRec.constructionProgress).toBeGreaterThan(0);
  });
});

describe('StructureGridSubsystem — repair + deconstruction', () => {
  let h: ReturnType<typeof makeHarness>;
  beforeEach(() => { h = makeHarness(); });

  it('a damaged BUILT structure repairs over pulses, debiting minerals', () => {
    const { cap, con } = deckBase(h);
    const conRec = h.registry.get(con)!;
    const capRec = h.registry.get(cap)!;
    // Fast-build the connector.
    const pulses = Math.ceil(getStructureKind('connector').constructionCost / CONSTRUCTION_PULSE_AMOUNT);
    for (let i = 0; i < pulses; i++) h.pulse();
    expect(conRec.isConstructed).toBe(true);

    // Damage it, then repair.
    h.health.set(con, 50);
    const mineralsBefore = capRec.minerals;
    h.pulse();
    const expectedGain = REPAIR_PULSE_AMOUNT / REPAIR_COST_PER_HP; // 30 HP
    expect(h.health.get(con)).toBeCloseTo(50 + expectedGain, 5);
    expect(capRec.minerals).toBeCloseTo(mineralsBefore - REPAIR_PULSE_AMOUNT, 5);
  });

  it('deconstruction drains progress, returns minerals, and removes the structure', () => {
    const { cap, con } = deckBase(h);
    const conRec = h.registry.get(con)!;
    const capRec = h.registry.get(cap)!;
    const pulses = Math.ceil(getStructureKind('connector').constructionCost / CONSTRUCTION_PULSE_AMOUNT);
    for (let i = 0; i < pulses; i++) h.pulse();
    const mineralsBefore = capRec.minerals;

    conRec.isDeconstructing = true;
    h.pulse(); // DECONSTRUCTION_RATE_KG (100) ≥ connector cost (80) → one pulse
    expect(h.registry.has(con)).toBe(false);
    expect(h.despawned).toContain(con);
    expect(capRec.minerals).toBeGreaterThan(mineralsBefore); // reclaimed
  });

  it('deconstruction flow runs FROM the deconstructing structure TO the Capital', () => {
    // Owner rule (2026-11-21): cable flow runs source → destination. Reclaimed
    // minerals leave the structure being taken down and go back to the Capital,
    // so each flashed edge's first id (the client's flow source) must be the
    // structure's end, and a construction pulse the Capital's end.
    const { cap, con } = deckBase(h);
    const pulses = Math.ceil(getStructureKind('connector').constructionCost / CONSTRUCTION_PULSE_AMOUNT);
    let buildEdge: [string, string, string] | undefined;
    for (let i = 0; i < pulses; i++) {
      const r = h.pulse();
      buildEdge ??= r.flashed.find((e) => e[2] === 'construction');
    }
    expect(buildEdge?.slice(0, 2)).toEqual([cap, con]); // build: Capital → blueprint

    h.registry.get(con)!.isDeconstructing = true;
    const result = h.pulse();
    const reclaim = result.flashed.find((e) => e[2] === 'minerals');
    expect(reclaim?.slice(0, 2)).toEqual([con, cap]); // reclaim: structure → Capital
  });
});

describe('StructureGridSubsystem — mining (Phase 4)', () => {
  it('a built + powered miner extracts minerals and hauls them to the capital', async () => {
    // Asteroid just past the miner, within its miningRange.
    const h = makeHarness({ entityId: 7, ...ROCK });
    relayConnector(h); // WS-5: solar + miner route to the Capital via a Connector
    // Solar to offset the miner's power draw (miner consumes 60; cap 50 + solar 120 = 170).
    const sol = h.placeRaw(OWNER, 'solar', HEX[0]!.x, HEX[0]!.y)!;
    const miner = h.placeRaw(OWNER, 'miner', MINER_AT.x, MINER_AT.y)!;
    const capRec = [...h.registry.all()].find((r) => r.kind === 'capital')!;

    // Build solar + miner.
    for (let i = 0; i < 200; i++) h.pulse();
    expect(h.registry.get(sol)!.isConstructed).toBe(true);
    expect(h.registry.get(miner)!.isConstructed).toBe(true);

    const before = capRec.minerals;
    h.pulse();
    // The miner mined + hauled this pulse → capital bank grew.
    expect(capRec.minerals).toBeGreaterThan(before);
    expect(h.registry.get(miner)!.miningTargetEntityId).toBe(7);
  });

  it('active power: a miner that overdraws the grid browns out (it drills only on alternate pulses)', () => {
    // Asteroid in range, but no solar → miner draws the grid negative.
    const h = makeHarness({ entityId: 9, ...ROCK });
    relayConnector(h); // WS-5: miner routes to the Capital via a Connector (still draws the grid negative → unpowered)
    const miner = h.placeRaw(OWNER, 'miner', MINER_AT.x, MINER_AT.y)!;
    // Build the miner (construction itself isn't power-gated).
    for (let i = 0; i < 400; i++) h.pulse();
    const minerRec = h.registry.get(miner)!;
    expect(minerRec.isConstructed).toBe(true);
    // Idle it draws 12 (powered); drilling it draws 60 (Capital 50 − 60 = −10 →
    // unpowered), so it stops, goes idle, is powered again, and so on.
    const states: boolean[] = [];
    for (let i = 0; i < 4; i++) { h.pulse(); states.push(minerRec.miningTargetEntityId !== undefined); }
    expect(states.filter(Boolean).length).toBe(2);
    expect(states[0]).not.toBe(states[1]);
  });

  it('WS-4/R2.27 Phase 1: draws down a FINITE asteroid pool, then stops + clears the target on exhaustion', () => {
    const RATE = getStructureKind('miner').miningRate ?? 0;
    expect(RATE).toBeGreaterThan(0);
    const POOL = 2 * RATE; // exactly two pulses' worth of ore
    // Asteroid in range with a finite pool; capital(+50)+solar(+120)−miner(60) = +110 → powered.
    const h = makeHarness({ entityId: 7, ...ROCK, resources: POOL });
    relayConnector(h); // WS-5: solar + miner route to the Capital via a Connector
    const sol = h.placeRaw(OWNER, 'solar', HEX[0]!.x, HEX[0]!.y)!;
    const miner = h.placeRaw(OWNER, 'miner', MINER_AT.x, MINER_AT.y)!;
    // Force solar + miner BUILT (skip the slow construction pulses) so mining
    // starts on a known pulse — otherwise the build-loop tail would mine the
    // small pool before we can observe the draw-down.
    for (const [id, kind] of [[sol, 'solar'], [miner, 'miner']] as const) {
      const r = h.registry.get(id)!;
      r.isConstructed = true;
      r.constructionProgress = r.constructionCost;
      h.health.set(id, getStructureKind(kind).maxHealth);
    }
    h.registry.topologyDirty = true;
    const minerRec = h.registry.get(miner)!;

    // Pulse 1: mine one RATE → pool drops by RATE, target still the rock.
    h.pulse();
    expect(h.asteroid!.resources).toBe(POOL - RATE);
    expect(minerRec.miningTargetEntityId).toBe(7);
    // Pulse 2: mine the last RATE → pool exhausted (0).
    h.pulse();
    expect(h.asteroid!.resources).toBe(0);
    // Pulse 3: the exhausted rock is skipped by findNearestAsteroid → the miner
    // clears its target (the beam will stop). RED on current code: processMining
    // adds a flat miningRate forever with no resource read, so the pool never
    // depletes and miningTargetEntityId stays pinned to 7.
    h.pulse();
    expect(minerRec.miningTargetEntityId).toBeUndefined();
  });

  it('WS-4/R2.27 Phase 2: a built+powered miner broadcasts a mining beam (mountId drill) on the cadence; targetless does NOT', () => {
    const h = makeHarness({ entityId: 7, ...ROCK, resources: 1_000_000 }); // plenty of ore
    relayConnector(h); // WS-5: solar + miner route to the Capital via a Connector
    const sol = h.placeRaw(OWNER, 'solar', HEX[0]!.x, HEX[0]!.y)!;
    const miner = h.placeRaw(OWNER, 'miner', MINER_AT.x, MINER_AT.y)!;
    // Force solar + miner built (capital+50 + solar+120 − miner 60 = +110 → powered).
    for (const [id, kind] of [[sol, 'solar'], [miner, 'miner']] as const) {
      const r = h.registry.get(id)!;
      r.isConstructed = true;
      r.constructionProgress = r.constructionCost;
      h.health.set(id, getStructureKind(kind).maxHealth);
    }
    h.registry.topologyDirty = true;
    // A grid pulse sets the miner's target + cached pose (processMining).
    h.pulse();
    expect(h.registry.get(miner)!.miningTargetEntityId).toBe(7);

    // tickMiners broadcasts the mining beam from the miner to the asteroid.
    // RED on current code: tickMiners + the mining beam don't exist (mining is
    // silent — only the turret ever broadcasts a beam).
    h.grid.tickMiners(10_000);
    expect(h.beams.length).toBe(1);
    expect(h.beams[0]!.shooterId).toBe(miner);
    expect(h.beams[0]!.mountId).toBe('drill');
    expect(h.beams[0]!.targetId).toBe('swarm-7'); // asteroid wire id

    // Cadence gate: an immediate re-tick within MINING_BEAM_CADENCE_MS is suppressed.
    h.grid.tickMiners(10_050);
    expect(h.beams.length).toBe(1);
    // …then it broadcasts again once the cadence elapses (continuous beam).
    h.grid.tickMiners(10_000 + MINING_BEAM_CADENCE_MS + 1);
    expect(h.beams.length).toBe(2);

    // A miner with no target broadcasts nothing.
    const mr = h.registry.get(miner)!;
    mr.miningTargetEntityId = undefined;
    mr.miningTargetX = undefined;
    mr.miningTargetY = undefined;
    const before = h.beams.length;
    h.grid.tickMiners(20_000);
    expect(h.beams.length).toBe(before);
  });

  it('WS-4/R2.27 Phase 2: the mining-beam endpoint is the CACHED rock pose — it does NOT re-scan the live asteroid (beam stays pinned as rocks drift)', () => {
    const h = makeHarness({ entityId: 7, ...ROCK, resources: 1_000_000 });
    relayConnector(h); // WS-5: solar + miner route to the Capital via a Connector
    const sol = h.placeRaw(OWNER, 'solar', HEX[0]!.x, HEX[0]!.y)!;
    const miner = h.placeRaw(OWNER, 'miner', MINER_AT.x, MINER_AT.y)!;
    for (const [id, kind] of [[sol, 'solar'], [miner, 'miner']] as const) {
      const r = h.registry.get(id)!;
      r.isConstructed = true;
      r.constructionProgress = r.constructionCost;
      h.health.set(id, getStructureKind(kind).maxHealth);
    }
    h.registry.topologyDirty = true;

    // A grid pulse caches the rock's pose (ROCK) onto the miner.
    h.pulse();
    h.grid.tickMiners(10_000);
    expect(h.beams.length).toBe(1);
    expect(h.beams[0]!.toX).toBe(ROCK.x);
    expect(h.beams[0]!.toY).toBe(ROCK.y);
    expect(h.beams[0]!.targetId).toBe('swarm-7');

    // The asteroid's LIVE pose moves, but NO new grid pulse refreshes the cache.
    // tickMiners must keep broadcasting the CACHED endpoint (ROCK) — it must
    // NOT re-scan the live asteroid. A live re-lookup would make the beam jitter
    // as rocks drift (and here would even find the rock out of range). This is
    // the regression lock for the cached-pose design (guards a future switch
    // from the cached fields back to a per-tick findNearestAsteroid).
    h.asteroid!.x = ROCK.x + 999;
    h.asteroid!.y = ROCK.y + 999;
    h.grid.tickMiners(10_000 + MINING_BEAM_CADENCE_MS + 1);
    expect(h.beams.length).toBe(2);
    expect(h.beams[1]!.toX).toBe(ROCK.x); // still the cached pose, NOT the moved one
    expect(h.beams[1]!.toY).toBe(ROCK.y);
    expect(h.beams[1]!.targetId).toBe('swarm-7'); // cached wire id, not rebuilt
  });
});

describe('resolveTurretBeam — continuous beam model (playtest 2026-06-10 Issue 5)', () => {
  it('fires on the beam cooldown with DPS-preserving small per-hit damage', () => {
    // Turret: weaponDamage 20 / fireRateMs 600 = 33.3 DPS. Beam cooldown 10
    // ticks @ 60 Hz = 167 ms (6 Hz, same as a player beam).
    const { cooldownMs, perHitDamage } = resolveTurretBeam(20, 600, 10);
    expect(cooldownMs).toBeCloseTo(166.67, 1);
    // Small steady hit, NOT the old 20-damage lump.
    expect(perHitDamage).toBeLessThan(20);
    // Total DPS preserved: perHit / cooldownSec ≈ 33.3.
    expect(perHitDamage / (cooldownMs / 1000)).toBeCloseTo(33.33, 1);
  });

  it('a zero fireRateMs yields zero damage (no divide-by-zero)', () => {
    expect(resolveTurretBeam(20, 0, 10).perHitDamage).toBe(0);
  });
});

describe('StructureGridSubsystem — turrets (Phase 5)', () => {
  it('a built + powered turret fires the beam model — a stream of small hits, not one 600 ms pulse', () => {
    const drone = { id: 'swarm-3', entityId: 3, x: DRONE_AT.x + 40, y: DRONE_AT.y };
    const h = makeHarness(undefined, drone);
    relayConnector(h);
    const sol = h.placeRaw(OWNER, 'solar', HEX[2]!.x, HEX[2]!.y)!; // offsets turret draw (15)
    const turret = h.placeRaw(OWNER, 'turret', TURRET_AT.x, TURRET_AT.y)!;
    for (let i = 0; i < 120; i++) h.pulse();
    expect(h.registry.get(sol)!.isConstructed).toBe(true);
    expect(h.registry.get(turret)!.isConstructed).toBe(true);

    const kind = getStructureKind('turret');
    const beam = resolveTurretBeam(kind.weaponDamage!, kind.fireRateMs!, getWeapon('hitscan').cooldownTicks);

    // First tick fires; an immediate second tick is on the BEAM cooldown
    // (~167 ms), not the old 600 ms pulse.
    h.grid.tickTurrets(10_000);
    h.grid.tickTurrets(10_050);
    expect(h.damage.length).toBe(1);
    expect(h.damage[0]!.targetId).toBe('swarm-3');
    expect(h.damage[0]!.shooterId).toBe(turret);
    // Small per-hit damage (continuous DoT), NOT the old 20-lump.
    expect(h.damage[0]!.amount).toBeCloseTo(beam.perHitDamage, 3);
    expect(h.damage[0]!.amount).toBeLessThan(20);
    expect(h.beams.length).toBe(1);
    expect(h.registry.get(turret)!.turretTargetEntityId).toBe(3);

    // After the beam cooldown elapses it fires again (steady stream).
    h.grid.tickTurrets(10_000 + beam.cooldownMs + 1);
    expect(h.damage.length).toBe(2);

    // DPS preserved: over a ~600 ms window the turret lands ~today's 33.3 DPS
    // worth, just spread across multiple small hits instead of one lump.
    const totalOver600 = h.damage.reduce((s, d) => s + d.amount, 0);
    expect(totalOver600).toBeCloseTo(2 * beam.perHitDamage, 3);
  });

  it('restyle 2h: a stowed pop-up turret holds fire; deployed or never clipped, it fires', () => {
    const drone = { id: 'swarm-5', entityId: 5, x: DRONE_AT.x + 40, y: DRONE_AT.y };
    const h = makeHarness(undefined, drone);
    relayConnector(h);
    h.placeRaw(OWNER, 'solar', HEX[2]!.x, HEX[2]!.y);
    const turret = h.placeRaw(OWNER, 'turret', TURRET_AT.x, TURRET_AT.y)!;
    for (let i = 0; i < 120; i++) h.pulse();
    const rec = h.registry.get(turret)!;
    expect(rec.isConstructed).toBe(true);
    const kind = getStructureKind('turret');
    const gap = kind.fireRateMs! + 1;
    let now = 10_000;

    // Never clipped: the idle pose is deployed, it fires as it always has.
    expect(rec.rigClip).toBeUndefined();
    h.grid.tickTurrets(now);
    expect(h.damage.length).toBe(1);

    // Packed under its hatch (retract finished): no target, no shot.
    h.clock.tick = 1000;
    rec.rigClip = { clipId: 'turret-retract', startTick: 0 };
    for (let i = 0; i < 5; i++) h.grid.tickTurrets(now += gap);
    expect(h.damage.length).toBe(1);
    expect(rec.turretTargetEntityId).toBeUndefined();

    // Rising, not yet up: still holds fire.
    rec.rigClip = { clipId: 'turret-deploy', startTick: 1000 };
    h.clock.tick = 1040;
    h.grid.tickTurrets(now += gap);
    expect(h.damage.length).toBe(1);

    // Fully up: it acquires and fires again.
    h.clock.tick = 1060;
    h.grid.tickTurrets(now += gap);
    expect(h.damage.length).toBe(2);
    expect(rec.turretTargetEntityId).toBe(5);

    // A clip that leaves the turret sunk (the hatch opened over it) holds fire.
    rec.rigClip = { clipId: 'door-open', startTick: 2000 };
    h.clock.tick = 2100;
    h.grid.tickTurrets(now += gap);
    expect(h.damage.length).toBe(2);

    // Cleared clip (null): the idle pose again, deployed.
    rec.rigClip = null;
    h.grid.tickTurrets(now += gap);
    expect(h.damage.length).toBe(3);
  });

  it('an UNPOWERED turret does not fire', () => {
    const drone = { id: 'swarm-4', entityId: 4, x: DRONE_AT.x + 40, y: DRONE_AT.y };
    const h = makeHarness(undefined, drone);
    // WS-5: turret + miner route via the site plate's anchor Connector.
    relayConnector(h);
    const turret = h.placeRaw(OWNER, 'turret', TURRET_AT.x, TURRET_AT.y)!;
    // No solar: but turret only draws 15; capital 50 − 15 = 35 ≥ 0 → powered.
    // Add a heavy consumer to push the grid negative.
    const m1 = h.placeRaw(OWNER, 'miner', MINER_AT.x, MINER_AT.y)!; // consumes 60
    for (let i = 0; i < 400; i++) h.pulse();
    expect(h.registry.get(turret)!.isConstructed).toBe(true);
    expect(h.registry.get(m1)!.isConstructed).toBe(true);
    // An ACTIVE miner (60) overdraws the Capital (50) → the grid is unpowered.
    h.grid.setActive(h.registry.get(m1)!, true);
    h.registry.topologyDirty = true;
    h.grid.tickTurrets(10_000);
    expect(h.damage.length).toBe(0);
    expect(h.registry.get(turret)!.turretTargetEntityId).toBeUndefined();
  });

  it('a turret with no drone in range fires nothing', () => {
    const h = makeHarness(); // no drone
    relayConnector(h); // WS-5: turret routes to the Capital via a Connector
    const turret = h.placeRaw(OWNER, 'turret', TURRET_AT.x, TURRET_AT.y)!;
    for (let i = 0; i < 120; i++) h.pulse();
    expect(h.registry.get(turret)!.isConstructed).toBe(true);
    h.grid.tickTurrets(10_000);
    expect(h.damage.length).toBe(0);
  });

  it('a Bolt Turret fires a dodgeable PROJECTILE on its fireRateMs cadence — no stutter (WS-8 §C)', () => {
    // Drone straight +y of the turret so the bolt velocity is a clean (0, +speed).
    const drone = { id: 'swarm-7', entityId: 7, ...DRONE_AT };
    const h = makeHarness(undefined, drone);
    relayConnector(h);
    h.placeRaw(OWNER, 'solar', HEX[2]!.x, HEX[2]!.y); // power the grid
    const bolt = h.placeRaw(OWNER, 'laser_bolt_turret', TURRET_AT.x, TURRET_AT.y)!;
    for (let i = 0; i < 120; i++) h.pulse();
    expect(h.registry.get(bolt)!.isConstructed).toBe(true);

    const kind = getStructureKind('laser_bolt_turret');
    const def = getWeapon('laser'); // the bound projectile
    const speed = def.mode === 'projectile' ? def.speed : 0;

    // First tick spawns ONE bolt; an immediate second tick is within the kind's
    // fireRateMs cadence → NO second bolt (not the weapon's 167 ms firehose).
    h.grid.tickTurrets(10_000);
    h.grid.tickTurrets(10_050);
    expect(h.projectiles.length).toBe(1);
    expect(h.damage.length).toBe(0); // SHOT model — damage lands on impact, not here
    expect(h.beams.length).toBe(0); // a bolt, NOT a beam
    const p = h.projectiles[0]!;
    expect(p.shooterId).toBe(bolt);
    expect(p.weaponId).toBe('laser');
    expect(p.damage).toBe(kind.weaponDamage); // per-kind tuned (18), not the player 12
    // Aimed at the drone (+y) at the weapon's speed; spawned ahead of the barrel.
    expect(p.vx).toBeCloseTo(0, 3);
    expect(p.vy).toBeCloseTo(speed, 0);
    expect(p.y).toBeGreaterThan(TURRET_AT.y); // emerged ahead of the turret toward the drone
    expect(h.registry.get(bolt)!.turretTargetEntityId).toBe(7);

    // After fireRateMs elapses it fires the NEXT bolt (steady cadence, no skipped window).
    h.grid.tickTurrets(10_000 + kind.fireRateMs! + 1);
    expect(h.projectiles.length).toBe(2);
  });

  it('a Missile Turret launches a homing MISSILE on its slow fireRateMs cadence (WS-8)', () => {
    const drone = { id: 'swarm-8', entityId: 8, ...DRONE_AT }; // straight +y, in range (1200)
    const h = makeHarness(undefined, drone);
    relayConnector(h);
    h.placeRaw(OWNER, 'solar', HEX[2]!.x, HEX[2]!.y); // power the grid (missile turret draws 30)
    const mt = h.placeRaw(OWNER, 'missile_turret', TURRET_AT.x, TURRET_AT.y)!;
    // Force-build (the FIRE path is under test, not the slow 600-cost construction).
    const rec = h.registry.get(mt)!;
    rec.isConstructed = true;
    rec.constructionProgress = rec.constructionCost;
    h.health.set(mt, getStructureKind('missile_turret').maxHealth);
    h.registry.topologyDirty = true;
    for (let i = 0; i < 5; i++) h.pulse(); // rebuild grid + settle power

    const kind = getStructureKind('missile_turret');
    h.grid.tickTurrets(10_000);
    h.grid.tickTurrets(10_050);
    expect(h.missiles.length).toBe(1); // one missile; immediate 2nd tick is within cadence
    expect(h.projectiles.length).toBe(0);
    expect(h.beams.length).toBe(0);
    const m = h.missiles[0]!;
    expect(m.shooterId).toBe(mt);
    expect(m.weaponId).toBe('heat-seeker');
    expect(m.dirX).toBeCloseTo(0, 3); // UNIT aim direction toward the +y drone
    expect(m.dirY).toBeCloseTo(1, 3);
    expect(h.registry.get(mt)!.turretTargetEntityId).toBe(8);

    // After the slow fireRateMs (1.5 s) elapses, the next missile launches.
    h.grid.tickTurrets(10_000 + kind.fireRateMs! + 1);
    expect(h.missiles.length).toBe(2);
  });

  it('P2d: an ammo turret loads a magazine per munition and stops (flagged) when storage runs dry', () => {
    const drone = { id: 'swarm-8', entityId: 8, ...DRONE_AT };
    const h = makeHarness(undefined, drone);
    relayConnector(h);
    h.placeRaw(OWNER, 'solar', HEX[2]!.x, HEX[2]!.y);
    const mt = h.placeRaw(OWNER, 'missile_turret', TURRET_AT.x, TURRET_AT.y)!;
    const rec = h.registry.get(mt)!;
    rec.isConstructed = true;
    rec.constructionProgress = rec.constructionCost;
    h.health.set(mt, getStructureKind('missile_turret').maxHealth);
    h.registry.topologyDirty = true;
    for (let i = 0; i < 5; i++) h.pulse();
    let stock = 1; // one unit of munitions in storage
    (h.grid as unknown as { hooks: { takeMunition: (r: unknown) => boolean } }).hooks.takeMunition = () => {
      if (stock <= 0) return false;
      stock--;
      return true;
    };
    const per = AMMO_SHOTS_PER_UNIT.missile_turret!;
    const cadence = getStructureKind('missile_turret').fireRateMs!;
    for (let i = 0; i < per + 2; i++) h.grid.tickTurrets(10_000 + i * (cadence + 1));
    expect(h.missiles.length).toBe(per); // one unit = one magazine
    expect(stock).toBe(0);
    expect(rec.noAmmo).toBe(true);
    // Lasers never spend munitions: the beam turret has no ammo entry.
    expect(AMMO_SHOTS_PER_UNIT.turret).toBeUndefined();
    expect(AMMO_SHOTS_PER_UNIT.laser_bolt_turret).toBeUndefined();
  });
});

describe('StructureGridSubsystem — power summary', () => {
  it('a built capital→connector→solar web reports powered + summed netPower', () => {
    const h = makeHarness();
    const { con } = deckBase(h);
    const sol = h.placeRaw(OWNER, 'solar', HEX[0]!.x, HEX[0]!.y)!;
    // Build connector then solar (drive enough pulses for both).
    for (let i = 0; i < 130; i++) h.pulse(); // connector 80 + solar 480 at 5 a pulse
    expect(h.registry.get(con)!.isConstructed).toBe(true);
    expect(h.registry.get(sol)!.isConstructed).toBe(true);
    // pulse once more so the final topology rebuild ran.
    h.pulse();
    const summary = h.grid.powerSummaryFor(sol);
    expect(summary.powered).toBe(true);
    expect(summary.netPower).toBe(170); // capital 50 + solar 120
  });
});

describe('StructureGridSubsystem — P2e upgrade goods bill', () => {
  function builtSolar() {
    const h = makeHarness();
    relayConnector(h);
    const id = h.placeRaw(OWNER, 'solar', HEX[0]!.x, HEX[0]!.y)!;
    const rec = h.registry.get(id)!;
    rec.isConstructed = true;
    rec.constructionProgress = rec.constructionCost;
    return { h, rec, id };
  }

  it('level 1 → 2 costs minerals only (no goods asked for)', () => {
    const { h, rec, id } = builtSolar();
    const asked: unknown[] = [];
    (h.grid as unknown as { hooks: { takeGoods: (r: unknown, g: unknown) => boolean } }).hooks.takeGoods = (_r, g) => { asked.push(g); return false; };
    expect(h.grid.upgradeStructure(id)).toBe(true);
    expect(asked).toHaveLength(0);
    expect(rec.upgradeTargetLevel).toBe(2);
  });

  it('level 2 → 3 needs alloy from storage: refused without it, started (and paid) with it', () => {
    const { h, rec, id } = builtSolar();
    rec.level = 2;
    let have = false;
    const asked: Array<Record<string, number>> = [];
    (h.grid as unknown as { hooks: { takeGoods: (r: unknown, g: Record<string, number>) => boolean } }).hooks.takeGoods = (_r, g) => { asked.push(g); return have; };
    expect(h.grid.upgradeStructure(id)).toBe(false);
    expect(rec.upgradeTargetLevel).toBeUndefined();
    expect(rec.isConstructed).toBe(true);
    have = true;
    expect(h.grid.upgradeStructure(id)).toBe(true);
    expect(rec.upgradeTargetLevel).toBe(3);
    expect(Object.keys(asked[1]!)).toEqual(['alloy']);
  });
});
