/**
 * Sensors S1a: the room feed into the per-side picture
 * (docs/architecture/sensors.md). A fake host stands in for SectorRoom.
 */
import { describe, expect, it } from 'vitest';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';
import { SENSOR_FADING, SENSOR_GONE, SENSOR_SEEN } from '../../shared-types/sensors/spotting.js';
import { SWARM_KIND_ASTEROID, SWARM_KIND_DRONE } from '../../shared-types/swarmWireFormat.js';
import { SensorSubsystem, sensorsOnFor, sensorsRoomOn, shipSenses, structureSenses, type SensorHost, type SensorShipView } from './SensorSubsystem.js';
import { detectionRange } from '../../shared-types/sensors/sensorRanges.js';
import type { SensorWire } from '../../shared-types/sensors/sensorWire.js';
import { BASE_BLIP_STRIDE, BASE_CLUSTER_ID_PREFIX, baseSizeClass, type BaseBlipWire } from '../../shared-types/sensors/baseCluster.js';

interface Fake {
  host: SensorHost;
  f: Float32Array;
  pilots: Map<string, number>;
  activeShips: Map<string, SensorShipView>;
  lingering: Map<string, number>;
  ships: Map<string, SensorShipView>;
  drones: { id: string; kind: number; shipKind: string; slot: number }[];
  structures: { id: string; kind: string; owner: string; x: number; y: number; radius: number; isConstructed: boolean }[];
  travelling: Set<string>;
  calls: number;
  t: number;
  locks: [string, string][];
  aiLocks: [string, string][];
  /** pilot id → spectate-parked hull key (PilotSwap.parkedHullOf). */
  parked: Map<string, string>;
}

function fake(): Fake {
  const f = new Float32Array(slotBase(32));
  const o: Fake = {
    f, pilots: new Map(), activeShips: new Map(), lingering: new Map(), ships: new Map(),
    drones: [], structures: [], travelling: new Set(), calls: 0, t: 0, locks: [], aiLocks: [], parked: new Map(),
    host: undefined as unknown as SensorHost,
  };
  const tap = <T>(v: T): T => { o.calls++; return v; };
  o.host = {
    playerToSlot: () => tap(o.pilots),
    getActiveShip: (pid) => o.activeShips.get(pid),
    lingeringSlots: () => tap(o.lingering),
    ship: (k) => o.ships.get(k),
    swarmRegistry: {
      all: () => tap(o.drones.values()),
      // entityId = slot + 100 (any u16 will do)
      get: (id: string) => { const d = o.drones.find((r) => r.id === id); return d ? { id: d.id, kind: d.kind, shipKind: d.shipKind, entityId: d.slot + 100 } : null; },
      getByEntityId: (n: number) => { const d = o.drones.find((r) => r.slot + 100 === n); return d ? { id: d.id, kind: d.kind, entityId: n } : null; },
    } as unknown as SensorHost['swarmRegistry'],
    structureRegistry: { all: () => tap(o.structures.values()) } as unknown as SensorHost['structureRegistry'],
    patrolFactionOf: () => 'robots',
    sabF32: () => tap(o.f),
    isTravelling: (id) => o.travelling.has(id),
    now: () => tap(o.t),
    lockedTargets: (v) => { for (const [who, key] of o.locks) v.locked(who, key); for (const [who, id] of o.aiLocks) v.lockedOn(who, id); },
    parkedHullOf: (id) => o.parked.get(id),
  };
  return o;
}

function put(o: Fake, slot: number, x: number, y: number): void {
  o.f[slotBase(slot) + SLOT_X_OFF] = x;
  o.f[slotBase(slot) + SLOT_Y_OFF] = y;
}

const pilot = (playerId: string, kind = 'scout'): SensorShipView => ({ alive: true, isActive: true, playerId, kind });
const lingeringHull = (playerId: string, kind = 'scout'): SensorShipView => ({ alive: true, isActive: false, playerId, kind });

describe('sensors room switch', () => {
  it('is on for the sandbox and battle rooms only', () => {
    expect(sensorsOnFor('sandbox')).toBe(true);
    expect(sensorsOnFor('battle-capitals')).toBe(true);
    expect(sensorsOnFor(null)).toBe(false);
    expect(sensorsOnFor('alpha-1')).toBe(false);
  });
  it('a test room opts in with sensors: true; a non-test room cannot', () => {
    expect(sensorsRoomOn({ sectorKey: 'sandbox' })).toBe(true);
    expect(sensorsRoomOn({ testMode: true, sensors: true })).toBe(true);
    expect(sensorsRoomOn({ testMode: true })).toBe(false);
    expect(sensorsRoomOn({ sensors: true })).toBe(false);
    expect(sensorsRoomOn({ sectorKey: 'alpha-1', testMode: false, sensors: true })).toBe(false);
  });
  it('welcome carries the flag only when on', () => {
    expect(new SensorSubsystem(fake().host, true).welcome()).toEqual({ sensors: true });
    expect(new SensorSubsystem(fake().host, false).welcome()).toEqual({});
  });
  it('off: the beat does no work and never reads the room', () => {
    const o = fake();
    const s = new SensorSubsystem(o.host, false);
    s.beat();
    expect(o.calls).toBe(0);
    expect(s.picture.stats.beats).toBe(0);
  });
});

describe('SensorSubsystem beat', () => {
  it('a player scout near an NPC drone sees it; the drone fades then goes once the scout leaves', () => {
    const o = fake();
    const s = new SensorSubsystem(o.host, true);
    o.pilots.set('alice', 0); o.activeShips.set('alice', pilot('alice')); put(o, 0, 0, 0);
    o.drones.push({ id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 1 }); put(o, 1, 800, 0);
    s.beat();
    expect(s.picture.stateOf('alice', 'd1', 0).state).toBe(SENSOR_SEEN);
    expect(s.picture.stateOf('robots', 'alice', 0).state).toBe(SENSOR_SEEN); // its eye sees back
    put(o, 0, 9_000_000, 0);
    o.t = 3000; s.beat();
    expect(s.picture.stateOf('alice', 'd1', 3000).state).toBe(SENSOR_FADING);
    o.t = 11_000; s.beat();
    expect(s.picture.stateOf('alice', 'd1', 11_000).state).toBe(SENSOR_GONE);
  });

  it('a wingman (lingering hull) is an eye on its owner side', () => {
    const o = fake();
    const s = new SensorSubsystem(o.host, true);
    o.lingering.set('ship-w1', 2); o.ships.set('ship-w1', lingeringHull('alice')); put(o, 2, 0, 0);
    o.drones.push({ id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 1 }); put(o, 1, 800, 0);
    s.beat();
    expect(s.picture.stateOf('alice', 'd1', 0).state).toBe(SENSOR_SEEN);
    expect(s.picture.stateOf('alice', 'ship-w1', 0).state).toBe(SENSOR_SEEN);
  });

  it('a built structure is an eye for its owner; a blueprint is a target but not an eye', () => {
    const o = fake();
    const s = new SensorSubsystem(o.host, true);
    o.structures.push({ id: 's1', kind: 'turret', owner: 'alice', x: 0, y: 0, radius: 50, isConstructed: true });
    o.structures.push({ id: 's2', kind: 'turret', owner: 'bob', x: 5_000_000, y: 0, radius: 50, isConstructed: false });
    o.drones.push({ id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 1 }); put(o, 1, 800, 0);
    o.drones.push({ id: 'd2', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 3 }); put(o, 3, 5_000_800, 0);
    s.beat();
    expect(s.picture.stateOf('alice', 'd1', 0).state).toBe(SENSOR_SEEN);
    expect(s.picture.stateOf('bob', 'd2', 0).state).toBe(SENSOR_GONE);
    expect(s.picture.stateOf('robots', 's2', 0).state).toBe(SENSOR_SEEN); // drone d2 sees the blueprint
  });

  it('a TRAVELLING ship neither sees nor is seen', () => {
    const o = fake();
    const s = new SensorSubsystem(o.host, true);
    o.pilots.set('alice', 0); o.activeShips.set('alice', pilot('alice')); put(o, 0, 0, 0);
    o.drones.push({ id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 1 }); put(o, 1, 800, 0);
    o.travelling.add('alice');
    s.beat();
    expect(s.picture.stateOf('alice', 'd1', 0).state).toBe(SENSOR_GONE);
    expect(s.picture.stateOf('robots', 'alice', 0).state).toBe(SENSOR_GONE);
    expect(s.picture.stats.entities).toBe(1);
  });

  it('a dead pilot hull is skipped', () => {
    const o = fake();
    const s = new SensorSubsystem(o.host, true);
    o.pilots.set('alice', 0); o.activeShips.set('alice', { ...pilot('alice'), alive: false }); put(o, 0, 0, 0);
    s.beat();
    expect(s.picture.stats.entities).toBe(0);
  });
});

describe('sensors S1b: the wire list (SensorSubsystem.wireFor)', () => {
  const setupSeen = (on: boolean): { o: Fake; s: SensorSubsystem } => {
    const o = fake();
    const s = new SensorSubsystem(o.host, on);
    o.pilots.set('alice', 0); o.activeShips.set('alice', pilot('alice')); put(o, 0, 0, 0);
    o.drones.push({ id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 1 }); put(o, 1, 800, 0);
    s.beat();
    return { o, s };
  };

  it('off: no list, ever', () => {
    const { s } = setupSeen(false);
    expect(s.wireFor({}, 'alice')).toBeUndefined();
  });

  it('on: the side list once per recipient per beat; drones by entityId, pilot hulls by mirror key', () => {
    const { o, s } = setupSeen(true);
    const a = {};
    expect(s.wireFor(a, 'alice')).toEqual([101, 0]);
    expect(s.wireFor(a, 'alice')).toBeUndefined(); // already sent this beat
    expect(s.wireFor({}, 'robots')).toEqual(['alice', 0]); // the drone's side sees the pilot
    o.t = 1000; s.beat();
    expect(s.wireFor(a, 'alice')).toEqual([101, 0]); // next beat: again
  });

  it('a late joiner (new client) converges on its first snapshot after a beat (#16)', () => {
    const { s } = setupSeen(true);
    s.wireFor({}, 'alice'); // the early joiner took this beat's
    expect(s.wireFor({}, 'alice')).toEqual([101, 0]);
  });

  it('FADING carries its quantised age; GONE drops out', () => {
    const { o, s } = setupSeen(true);
    put(o, 0, 9_000_000, 0);
    o.t = 3000; s.beat();
    expect(s.wireFor({}, 'alice')).toEqual([101, 1 + 3 * 4]);
    o.t = 11_000; s.beat();
    expect(s.wireFor({}, 'alice')).toEqual([]);
  });
});

describe('sensors S3a: locks need the side to see the target', () => {
  // alice's scout at 0; drone d1 (entityId 101) at 800: SEEN.
  const setup = (on: boolean): { o: Fake; s: SensorSubsystem } => {
    const o = fake();
    const s = new SensorSubsystem(o.host, on);
    o.pilots.set('alice', 0); o.activeShips.set('alice', pilot('alice')); put(o, 0, 0, 0);
    o.drones.push({ id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 1 }); put(o, 1, 800, 0);
    o.drones.push({ id: 'rock', kind: SWARM_KIND_ASTEROID, shipKind: 'rock', slot: 5 }); put(o, 5, 9_000_000, 0);
    s.beat();
    return { o, s };
  };

  it('lockTrackable: SEEN and FADING yes, GONE no', () => {
    const { o, s } = setup(true);
    expect(s.lockTrackable('alice', 's:101')).toBe(true);
    put(o, 0, 9_000_000, 0);
    o.t = 3000; s.beat();
    expect(s.lockTrackable('alice', 's:101')).toBe(true); // FADING
    o.t = 11_000; s.beat();
    expect(s.lockTrackable('alice', 's:101')).toBe(false); // GONE
    expect(s.lockTrackable('bob', 's:101')).toBe(false); // never seen by bob's side
  });

  it('a hull key (p:) reads the picture by mirror key; terrain and unknown keys are always trackable', () => {
    const { s } = setup(true);
    expect(s.lockTrackable('robots', 'p:alice')).toBe(true); // the drone sees alice
    expect(s.lockTrackable('bob', 'p:alice')).toBe(false);
    expect(s.lockTrackable('bob', 's:105')).toBe(true); // the asteroid: never sensed
    expect(s.lockTrackable('bob', 's:999')).toBe(true);
  });

  it('switch off: every target is trackable (unchanged)', () => {
    const { s } = setup(false);
    expect(s.lockTrackable('bob', 's:101')).toBe(true);
    expect(s.lockTrackable('bob', 'p:alice')).toBe(true);
  });

  it('a completed lock keeps the target SEEN for the whole side with no eye; once it breaks, FADING', () => {
    const { o, s } = setup(true);
    put(o, 0, 9_000_000, 0); // alice's eye leaves
    o.locks.push(['alice', 's:101']);
    o.t = 3000; s.beat();
    expect(s.picture.stateOf('alice', 'd1', 3000).state).toBe(SENSOR_SEEN);
    o.t = 20_000; s.beat();
    expect(s.picture.stateOf('alice', 'd1', 20_000).state).toBe(SENSOR_SEEN);
    expect(s.lockTrackable('alice', 's:101')).toBe(true);
    o.locks.length = 0; // the lock breaks
    o.t = 21_000; s.beat();
    expect(s.picture.stateOf('alice', 'd1', 21_000).state).toBe(SENSOR_FADING);
  });
});

describe('sensors S3b: AI pilots and turrets lock only what their side sees', () => {
  // alice's scout at 0 and drone d1 (robots) at 800 see each other.
  const setup = (on: boolean): { o: Fake; s: SensorSubsystem } => {
    const o = fake();
    const s = new SensorSubsystem(o.host, on);
    o.pilots.set('alice', 0); o.activeShips.set('alice', pilot('alice')); put(o, 0, 0, 0);
    o.drones.push({ id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 1 }); put(o, 1, 800, 0);
    s.beat();
    return { o, s };
  };

  it('sideOf: an NPC drone is its allegiance; a player (or their hull) is the owner', () => {
    const { o, s } = setup(true);
    expect(s.sideOf('d1')).toBe('robots');
    expect(s.sideOf('alice')).toBe('alice');
    o.ships.set('hull-1', lingeringHull('alice'));
    expect(s.sideOf('hull-1')).toBe('alice');
  });

  it('trackableOn: the side of the locker must see the target; switch off = always', () => {
    const { o, s } = setup(true);
    expect(s.trackableOn('d1', 'alice')).toBe(true);
    expect(s.trackableOn('alice', 'd1')).toBe(true);
    put(o, 1, 9_000_000, 0); // the drone flies off: both sides lose sight
    o.t = 11_000; s.beat();
    expect(s.trackableOn('d1', 'alice')).toBe(false);
    expect(s.trackableOn('alice', 'd1')).toBe(false);
    expect(setup(false).s.trackableOn('d1', 'nobody')).toBe(true);
  });

  it('a completed AI lock keeps its target SEEN for the NPC side', () => {
    const { o, s } = setup(true);
    put(o, 1, 9_000_000, 0);
    o.aiLocks.push(['d1', 'alice']);
    o.t = 20_000; s.beat();
    expect(s.picture.stateOf('robots', 'alice', 20_000).state).toBe(SENSOR_SEEN);
    expect(s.trackableOn('d1', 'alice')).toBe(true);
    o.aiLocks.length = 0;
    o.t = 21_000; s.beat();
    expect(s.picture.stateOf('robots', 'alice', 21_000).state).toBe(SENSOR_FADING);
  });

  // CI battle-capitals: a Command-view (spectate-parked) pilot's hull is on the
  // picture under its hull key, but capital turrets and AI pilot locks name it
  // by the pilot's id (visitParkedPilotHulls, NpcLockSubsystem): the enemy
  // capitals saw the hull SEEN at 29 km yet never locked it.
  it('a spectate-parked pilot, named by pilot id, is the hull the side sees', () => {
    const o = fake();
    const s = new SensorSubsystem(o.host, true);
    o.lingering.set('hull-a', 0); o.ships.set('hull-a', lingeringHull('alice')); put(o, 0, 0, 0);
    o.parked.set('alice', 'hull-a');
    o.drones.push({ id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 1 }); put(o, 1, 800, 0);
    s.beat();
    expect(s.picture.stateOf('robots', 'hull-a', 0).state).toBe(SENSOR_SEEN);
    expect(s.trackableOn('d1', 'alice')).toBe(true);
    // A completed AI lock on the pilot id holds the HULL seen for the side.
    put(o, 1, 9_000_000, 0);
    o.aiLocks.push(['d1', 'alice']);
    o.t = 20_000; s.beat();
    expect(s.picture.stateOf('robots', 'hull-a', 20_000).state).toBe(SENSOR_SEEN);
    expect(s.trackableOn('d1', 'alice')).toBe(true);
  });
});

describe('sensors S10: a far base is one blip with a size class', () => {
  // Three solar arrays of one NPC base (sig = kind radius 667 each), placed
  // where a scout's radar reaches the whole cluster (sum of signatures) but
  // no single building.
  const OWNER = 'npc:robots:b7';
  const R = shipSenses('scout').radar;
  const one = structureSenses('solar').sig;
  const setup = (dist: number): { o: Fake; s: SensorSubsystem } => {
    const o = fake();
    const s = new SensorSubsystem(o.host, true);
    o.pilots.set('alice', 0); o.activeShips.set('alice', pilot('alice')); put(o, 0, 0, 0);
    for (let i = 0; i < 3; i++) o.structures.push({ id: `b${i}`, kind: 'solar', owner: OWNER, x: dist + i * 2000, y: 0, radius: 667, isConstructed: true });
    return { o, s };
  };
  const beats = (o: Fake, s: SensorSubsystem, n: number): void => { for (let i = 0; i < n; i++) { o.t += 1000; s.beat(); } };
  const blipsOf = (w: SensorWire | undefined): BaseBlipWire | undefined => {
    const last = w?.[w.length - 1];
    return Array.isArray(last) ? last : undefined;
  };

  it('the cluster is spotted past every single building\'s detection range', () => {
    const dist = (detectionRange(R, one) + detectionRange(R, 3 * one)) / 2;
    const { o, s } = setup(dist);
    beats(o, s, 4);
    expect(s.picture.stateOf('alice', `${BASE_CLUSTER_ID_PREFIX}${OWNER}`, o.t).state).toBe(SENSOR_SEEN);
    for (let i = 0; i < 3; i++) expect(s.picture.stateOf('alice', `b${i}`, o.t).state).toBe(SENSOR_GONE);
    // One cluster target on the picture next to its three buildings and the scout.
    expect(s.picture.stats.entities).toBe(5);
  });

  it('the side list carries ONE trailing blip [owner, code, x, y, size]; its buildings are not listed', () => {
    const dist = (detectionRange(R, one) + detectionRange(R, 3 * one)) / 2;
    const { o, s } = setup(dist);
    beats(o, s, 4);
    const w = s.wireFor({}, 'alice')!;
    expect(w.length).toBe(1); // no pairs: no building is spotted
    const b = blipsOf(w)!;
    expect(b.length).toBe(BASE_BLIP_STRIDE);
    expect(b[0]).toBe(OWNER);
    expect(b[1]).toBe(0);
    expect(b[2]).toBe(Math.round(dist + 2000)); // centre of the box round the three hulls
    expect(b[3]).toBe(0);
    expect(b[4]).toBe(baseSizeClass(3 * one));
    // The base's own side gets no blip of itself.
    expect(blipsOf(s.wireFor({}, 'robots'))).toBeUndefined();
    // A late joiner has it on its first snapshot after a beat (#16).
    expect(blipsOf(s.wireFor({}, 'alice'))).toEqual(b);
  });

  it('beyond the cluster\'s detection range nothing is listed; close up the buildings are pairs', () => {
    const far = setup(detectionRange(R, 3 * one) * 2);
    beats(far.o, far.s, 4);
    expect(far.s.wireFor({}, 'alice')).toEqual([]);
    const near = setup(500);
    beats(near.o, near.s, 1);
    const w = near.s.wireFor({}, 'alice')!;
    expect(w.length).toBe(3 * 2 + 1); // three building pairs (ids not swarm: hull keys here) + the blip
  });

  it('the cluster leaves the picture when its last building goes', () => {
    const { o, s } = setup(500);
    beats(o, s, 1);
    o.structures.length = 0;
    beats(o, s, 1);
    expect(s.picture.stats.entities).toBe(1);
    expect(s.wireFor({}, 'alice')).toEqual([]);
  });
});
