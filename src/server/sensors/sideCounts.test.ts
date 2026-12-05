/**
 * Sensors S12: a room's galaxy-map counts as ONE side knows them. With the
 * room's `sensors` switch on, a side counts its own (and allied) ships, drones
 * and buildings, plus what its picture SEES or sees FADING; a broadcasting main
 * building (S9) is KNOWN to everyone, a logged-out viewer included. Switch off:
 * no side view (the feed keeps today's shared counts).
 * Guide: docs/architecture/sensors.md "S12 galaxy feed by side".
 */
import { describe, expect, it } from 'vitest';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';
import { SWARM_KIND_DRONE } from '../../shared-types/swarmWireFormat.js';
import { BASE_MAIN_BUILDING_KIND } from '../../shared-types/sensors/baseBroadcast.js';
import { SensorSubsystem, type SensorHost, type SensorShipView } from '../rooms/SensorSubsystem.js';
import { NO_SIDE } from './sideCounts.js';

const FAR = 5_000_000;

/** alice and bob fly at the origin; robots' drone d1 beside them, d2 far
 *  away; carol's base (a broadcasting capital + a bay) far beyond every eye;
 *  alice's own bay far away too. */
function world(): { host: SensorHost; t: { now: number } } {
  const f = new Float32Array(slotBase(8));
  const put = (slot: number, x: number, y: number): void => { f[slotBase(slot) + SLOT_X_OFF] = x; f[slotBase(slot) + SLOT_Y_OFF] = y; };
  put(0, 0, 0); put(1, 10, 0); put(2, -10, 0); put(3, -FAR, 0);
  const pilots = new Map([['alice', 0], ['bob', 1]]);
  const ships = new Map<string, SensorShipView>([
    ['alice', { alive: true, isActive: true, playerId: 'alice', kind: 'scout' }],
    ['bob', { alive: true, isActive: true, playerId: 'bob', kind: 'scout' }],
  ]);
  const drones = [
    { id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 2 },
    { id: 'd2', kind: SWARM_KIND_DRONE, shipKind: 'fighter', slot: 3 },
  ];
  const structures = [
    { id: 'cap', kind: BASE_MAIN_BUILDING_KIND, owner: 'carol', x: FAR, y: 0, radius: 1885, isConstructed: true },
    { id: 'cbay', kind: 'cargo_bay', owner: 'carol', x: FAR + 3000, y: 0, radius: 363, isConstructed: true },
    { id: 'abay', kind: 'cargo_bay', owner: 'alice', x: 0, y: FAR, radius: 363, isConstructed: true },
  ];
  const t = { now: 0 };
  const host: SensorHost = {
    playerToSlot: () => pilots,
    getActiveShip: (pid) => ships.get(pid),
    lingeringSlots: () => new Map(),
    ship: (k) => ships.get(k),
    swarmRegistry: {
      all: () => drones.values(),
      get: (id: string) => drones.find((d) => d.id === id) ?? null,
      getByEntityId: () => null,
    } as unknown as SensorHost['swarmRegistry'],
    structureRegistry: { all: () => structures.values() } as unknown as SensorHost['structureRegistry'],
    patrolFactionOf: () => 'robots',
    sabF32: () => f,
    isTravelling: () => false,
    now: () => t.now,
  };
  return { host, t };
}

function beaten(enabled: boolean): SensorSubsystem {
  const { host, t } = world();
  const s = new SensorSubsystem(host, enabled);
  for (let i = 0; i < 3; i++) { s.beat(); t.now += 1000; }
  return s;
}

describe('sensors S12: a room\'s counts as one side knows them', () => {
  it('own and allied always; others only while SEEN or FADING; the broadcast base for everyone', () => {
    const s = beaten(true);
    // alice: herself + bob (beside her); d1 beside her, not far d2; her own far
    // bay + carol's broadcasting capital, not carol's bay.
    expect(s.sideCounts('alice')).toEqual({ players: 2, drones: 1, structures: 2, here: true });
    // carol has only far buildings here: her own two, nobody else.
    expect(s.sideCounts('carol')).toEqual({ players: 0, drones: 0, structures: 2, here: true });
    // robots: its two drones (own); d1 sees alice and bob; the broadcast base.
    expect(s.sideCounts('robots')).toEqual({ players: 2, drones: 2, structures: 1, here: true });
  });

  it('a side with nothing in the room, or nobody logged in: only the broadcast base', () => {
    const s = beaten(true);
    const none = { players: 0, drones: 0, structures: 1, here: false };
    expect(s.sideCounts('dave')).toEqual(none);
    expect(s.sideCounts(NO_SIDE)).toEqual(none);
  });

  it('switch off: no side view at all', () => {
    expect(beaten(false).sideCounts('alice')).toBeNull();
  });
});
