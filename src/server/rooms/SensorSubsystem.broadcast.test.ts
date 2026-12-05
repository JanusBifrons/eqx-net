/**
 * Sensors S9: a broadcasting main building (the `capital` structure kind,
 * Broadcast on by default) is KNOWN: SEEN on every side's picture every beat,
 * however far from any eye, so locks, AI pilots and turrets agree with the
 * client. Broadcast off, or any other building: the normal rules.
 * Guide: docs/architecture/sensors.md "S9 capital broadcast".
 */
import { describe, expect, it } from 'vitest';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';
import { SENSOR_FADING, SENSOR_GONE, SENSOR_SEEN } from '../../shared-types/sensors/spotting.js';
import { SWARM_KIND_DRONE, SWARM_KIND_STRUCTURE } from '../../shared-types/swarmWireFormat.js';
import { BASE_MAIN_BUILDING_KIND } from '../../shared-types/sensors/baseBroadcast.js';
import { SensorSubsystem, type SensorHost, type SensorShipView } from './SensorSubsystem.js';

interface Struct { id: string; kind: string; owner: string; x: number; y: number; radius: number; isConstructed: boolean; broadcastOff?: boolean; entityId: number }

/** Two players' scouts at the origin, robots' drone too; enemy structures
 *  far beyond every eye and radar. */
function world(structures: Struct[]): { host: SensorHost; t: { now: number } } {
  const f = new Float32Array(slotBase(8));
  const put = (slot: number, x: number, y: number): void => { f[slotBase(slot) + SLOT_X_OFF] = x; f[slotBase(slot) + SLOT_Y_OFF] = y; };
  put(0, 0, 0); put(1, 10, 0); put(2, -10, 0);
  const pilots = new Map([['alice', 0], ['bob', 1]]);
  const ships = new Map<string, SensorShipView>([
    ['alice', { alive: true, isActive: true, playerId: 'alice', kind: 'scout' }],
    ['bob', { alive: true, isActive: true, playerId: 'bob', kind: 'scout' }],
  ]);
  const drones = [{ id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 2 }];
  const t = { now: 0 };
  const host: SensorHost = {
    playerToSlot: () => pilots,
    getActiveShip: (pid) => ships.get(pid),
    lingeringSlots: () => new Map(),
    ship: (k) => ships.get(k),
    swarmRegistry: {
      all: () => drones.values(),
      get: (id: string) => drones.find((d) => d.id === id) ?? null,
      getByEntityId: (n: number) => {
        const s = structures.find((r) => r.entityId === n);
        return s ? { id: s.id, kind: SWARM_KIND_STRUCTURE, shipKind: s.kind, entityId: n } : null;
      },
    } as unknown as SensorHost['swarmRegistry'],
    structureRegistry: { all: () => structures.values() } as unknown as SensorHost['structureRegistry'],
    patrolFactionOf: () => 'robots',
    sabF32: () => f,
    isTravelling: () => false,
    now: () => t.now,
  };
  return { host, t };
}

const FAR = 5_000_000;
const capital = (id: string, entityId: number, broadcastOff?: boolean): Struct =>
  ({ id, kind: BASE_MAIN_BUILDING_KIND, owner: 'carol', x: FAR, y: 0, radius: 1885, isConstructed: true, entityId, ...(broadcastOff ? { broadcastOff } : {}) });
const bay = (id: string, entityId: number): Struct =>
  ({ id, kind: 'cargo_bay', owner: 'carol', x: FAR + 3000, y: 0, radius: 363, isConstructed: true, entityId });

describe('sensors S9: a broadcasting main building is KNOWN to every side', () => {
  it('SEEN by every side on every beat; locks, AI and turrets agree', () => {
    const { host, t } = world([capital('cap', 500), bay('bay', 501)]);
    const s = new SensorSubsystem(host, true);
    for (let i = 0; i < 3; i++) { s.beat(); t.now += 1000; }
    for (const side of ['alice', 'bob', 'robots']) {
      expect(s.picture.stateOf(side, 'cap', t.now).state).toBe(SENSOR_SEEN);
      expect(s.picture.stateOf(side, 'bay', t.now).state).toBe(SENSOR_GONE); // the rest: learned by visiting
    }
    expect(s.lockTrackable('alice', 's:500')).toBe(true);
    expect(s.lockTrackable('alice', 's:501')).toBe(false);
    expect(s.trackableOn('d1', 'cap')).toBe(true);
    expect(s.aiSees('d1', 'cap')).toBe(true);
    expect(s.aiSees('bob', 'bay')).toBe(false);
  });

  it('Broadcast off: the normal rules (never seen = GONE)', () => {
    const { host, t } = world([capital('cap', 500, true)]);
    const s = new SensorSubsystem(host, true);
    s.beat();
    expect(s.picture.stateOf('alice', 'cap', t.now).state).toBe(SENSOR_GONE);
    expect(s.lockTrackable('alice', 's:500')).toBe(false);
    expect(s.aiSees('d1', 'cap')).toBe(false);
  });

  it('switched off later: it fades from the last broadcast, like a contact lost', () => {
    const rows = [capital('cap', 500)];
    const { host, t } = world(rows);
    const s = new SensorSubsystem(host, true);
    s.beat();
    rows[0]!.broadcastOff = true;
    t.now += 1000;
    s.beat();
    expect(s.picture.stateOf('alice', 'cap', t.now).state).toBe(SENSOR_FADING);
  });

  it('the owner side counts it as its own, not a contact; its list carries it for others', () => {
    const { host, t } = world([capital('cap', 500)]);
    const s = new SensorSubsystem(host, true);
    s.beat();
    let n = 0;
    s.picture.forEachContact('alice', { contact: (id, state) => { if (id === 'cap' && state === SENSOR_SEEN) n++; } });
    expect(n).toBe(1);
    expect(s.picture.stateOf('carol', 'cap', t.now).state).toBe(SENSOR_SEEN);
  });
});
