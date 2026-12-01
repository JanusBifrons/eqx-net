/**
 * Sensors S1a: the room feed into the per-side picture
 * (docs/architecture/sensors.md). A fake host stands in for SectorRoom.
 */
import { describe, expect, it } from 'vitest';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';
import { SENSOR_FADING, SENSOR_GONE, SENSOR_SEEN } from '../../shared-types/sensors/spotting.js';
import { SWARM_KIND_DRONE } from '../../shared-types/swarmWireFormat.js';
import { SensorSubsystem, sensorsOnFor, type SensorHost, type SensorShipView } from './SensorSubsystem.js';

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
}

function fake(): Fake {
  const f = new Float32Array(slotBase(32));
  const o: Fake = {
    f, pilots: new Map(), activeShips: new Map(), lingering: new Map(), ships: new Map(),
    drones: [], structures: [], travelling: new Set(), calls: 0, t: 0,
    host: undefined as unknown as SensorHost,
  };
  const tap = <T>(v: T): T => { o.calls++; return v; };
  o.host = {
    playerToSlot: () => tap(o.pilots),
    getActiveShip: (pid) => o.activeShips.get(pid),
    lingeringSlots: () => tap(o.lingering),
    ship: (k) => o.ships.get(k),
    swarmRegistry: { all: () => tap(o.drones.values()) } as unknown as SensorHost['swarmRegistry'],
    structureRegistry: { all: () => tap(o.structures.values()) } as unknown as SensorHost['structureRegistry'],
    patrolFactionOf: () => 'robots',
    sabF32: () => tap(o.f),
    isTravelling: (id) => o.travelling.has(id),
    now: () => tap(o.t),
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
