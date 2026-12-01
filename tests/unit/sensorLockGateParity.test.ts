/**
 * Sensors S3a (#15, #19): the client offers a lock exactly when the server
 * accepts one. Server: `SensorSubsystem.lockTrackable`; client: the lock
 * line / Lock action reads (`sensorLockSight.ts`) over the table the `sns`
 * list fills. Both call the shared `canLockState` (sensors/lockGate.ts).
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '../../src/core/contracts/IRenderer.js';
import { slotBase, SLOT_X_OFF } from '../../src/shared-types/sabLayout.js';
import { SensorContactTable } from '../../src/shared-types/sensors/sensorWire.js';
import { canLockState } from '../../src/shared-types/sensors/lockGate.js';
import { SENSOR_FADING, SENSOR_GONE, SENSOR_SEEN } from '../../src/shared-types/sensors/spotting.js';
import { SWARM_KIND_DRONE } from '../../src/shared-types/swarmWireFormat.js';
import { SensorSubsystem, type SensorHost, type SensorShipView } from '../../src/server/rooms/SensorSubsystem.js';
import { keyLockSighted, shipLockSighted, swarmLockSighted } from '../../src/client/net/fireControl/sensorLockSight.js';

function world(): { host: SensorHost; f: Float32Array; clock: { t: number } } {
  const f = new Float32Array(slotBase(8));
  const clock = { t: 0 };
  const pilots = new Map([['alice', 0], ['bob', 2]]);
  const view = (playerId: string): SensorShipView => ({ alive: true, isActive: true, playerId, kind: 'scout' });
  const drone = { id: 'd1', kind: SWARM_KIND_DRONE, shipKind: 'fighter', entityId: 101 };
  const host: SensorHost = {
    playerToSlot: () => pilots,
    getActiveShip: (pid) => view(pid),
    lingeringSlots: () => new Map(),
    ship: () => undefined,
    swarmRegistry: {
      all: () => [{ ...drone, slot: 1 }].values(),
      get: (id: string) => (id === 'd1' ? drone : null),
      getByEntityId: (n: number) => (n === 101 ? drone : null),
    } as unknown as SensorHost['swarmRegistry'],
    structureRegistry: { all: () => [].values() } as unknown as SensorHost['structureRegistry'],
    patrolFactionOf: () => 'robots',
    sabF32: () => f,
    isTravelling: () => false,
    now: () => clock.t,
  };
  return { host, f, clock };
}

describe('sensors S3a lock gate: client predicate = server predicate', () => {
  it('canLockState: SEEN and FADING only', () => {
    expect([SENSOR_SEEN, SENSOR_FADING, SENSOR_GONE].map(canLockState)).toEqual([true, true, false]);
  });

  it('through a fade-out, the client offers the drone and bob exactly when the server would accept', () => {
    const { host, f, clock } = world();
    const s = new SensorSubsystem(host, true);
    f[slotBase(0) + SLOT_X_OFF] = 0;       // alice
    f[slotBase(1) + SLOT_X_OFF] = 800;     // drone d1, entity 101
    f[slotBase(2) + SLOT_X_OFF] = 1200;    // bob
    const table = new SensorContactTable(() => clock.t);
    const swarm = new Map([[101, { kind: SWARM_KIND_DRONE }]]);
    const mirror = { sensors: true, sensorContacts: table, swarm } as unknown as RenderMirror;
    const seen: boolean[] = [];
    for (let beat = 0; beat <= 14; beat++) {
      clock.t = beat * 1000;
      if (beat === 2) f[slotBase(0) + SLOT_X_OFF] = 9_000_000; // alice's eye leaves both
      s.beat();
      table.apply(s.wireFor({}, 'alice'));
      for (const mid of [0, 500]) {
        clock.t = beat * 1000 + mid;
        const server = s.lockTrackable('alice', 's:101');
        expect(swarmLockSighted(mirror, 101, SWARM_KIND_DRONE)).toBe(server);
        expect(keyLockSighted(mirror, 's:101')).toBe(server);
        expect(shipLockSighted(mirror, 'bob')).toBe(s.lockTrackable('alice', 'p:bob'));
        expect(keyLockSighted(mirror, 'p:bob')).toBe(s.lockTrackable('alice', 'p:bob'));
        seen.push(server);
      }
    }
    expect(seen).toContain(true);
    expect(seen).toContain(false); // the run covers SEEN, FADING and GONE
  });

  it('switch off: both sides offer everything', () => {
    const { host } = world();
    const s = new SensorSubsystem(host, false);
    const mirror = { sensors: false, sensorContacts: new SensorContactTable(() => 0) } as unknown as RenderMirror;
    expect(s.lockTrackable('alice', 's:101')).toBe(true);
    expect(swarmLockSighted(mirror, 101, SWARM_KIND_DRONE)).toBe(true);
    expect(shipLockSighted(mirror, 'bob')).toBe(true);
  });
});
