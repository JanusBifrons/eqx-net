/**
 * Shots from the dark A (#15): every shooter id the server puts on the wire
 * resolves on the client. The server writes bolt and missile owners with
 * `SnapshotBroadcaster.wireOwnerId` and beam shooters with
 * `wireBeamShooterId`; the client reads them back with `fogHidesShooter`
 * (`shooterWireEntityId`). If either side changes its id form, an own or
 * seen shooter would fail closed (its shots hidden) or a fogged one would
 * be drawn: this test fails first.
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '../../src/core/contracts/IRenderer.js';
import { SnapshotBroadcaster, type SnapshotBroadcasterDeps } from '../../src/server/rooms/SnapshotBroadcaster.js';
import { SWARM_KIND_DRONE, SWARM_KIND_STRUCTURE } from '../../src/shared-types/swarmWireFormat.js';
import { shooterWireEntityId } from '../../src/shared-types/sensors/shooterWireId.js';
import { SensorContactTable, encodeContactCode } from '../../src/shared-types/sensors/sensorWire.js';
import { SENSOR_FADING } from '../../src/shared-types/sensors/spotting.js';
import { fogHidesShooter, freezeSensorGhosts } from '../../src/client/sensors/sensorFogView.js';

/** Server records: raw id → registry row. */
const RECORDS = [
  { id: 'swarm-drone-12', kind: SWARM_KIND_DRONE, entityId: 12 }, // a seeded drone (SEEN)
  { id: 'lwbot-3', kind: SWARM_KIND_DRONE, entityId: 30 }, // a director bot (FADING)
  { id: 'pstruct-4', kind: SWARM_KIND_STRUCTURE, entityId: 41 }, // my structure
  { id: 'pstruct-5', kind: SWARM_KIND_STRUCTURE, entityId: 51 }, // a foe's, never seen
];

function server(): SnapshotBroadcaster {
  const byId = new Map(RECORDS.map((r) => [r.id, r]));
  return new SnapshotBroadcaster({ swarmRegistry: { get: (id: string) => byId.get(id), getByEntityId: () => null } } as unknown as SnapshotBroadcasterDeps);
}

function client(): RenderMirror {
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me', sensors: true, sensorContacts: table,
    ships: new Map<string, unknown>([
      ['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }],
      ['inst-mine', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter', ownerPlayerId: 'me', isActive: false }],
    ]),
    swarm: new Map<number, unknown>([
      [12, { kind: 1, shipKind: 'fighter', x: 0, y: 100, vx: 0, vy: 0, angle: 0, radius: 10 }],
      [30, { kind: 1, shipKind: 'fighter', x: 0, y: 200, vx: 0, vy: 0, angle: 0, radius: 10 }],
      [41, { kind: 2, x: 0, y: 300, vx: 0, vy: 0, angle: 0, radius: 40 }],
      [51, { kind: 2, x: 0, y: 400, vx: 0, vy: 0, angle: 0, radius: 40 }],
    ]),
    structures: new Map<number, unknown>([[41, { owner: 'me', built: true }], [51, { owner: 'foe', built: true }]]),
  } as unknown as RenderMirror;
  table.apply([12, 0, 30, encodeContactCode(SENSOR_FADING, 1)]);
  freezeSensorGhosts(m);
  return m;
}

describe('shooter id parity: server wire ids resolve on the client', () => {
  it('bolt, missile and beam ids name the same entity on both sides', () => {
    const b = server();
    for (const r of RECORDS) {
      expect(shooterWireEntityId(b.wireOwnerId(r.id)), r.id).toBe(r.entityId);
      const beam = b.wireBeamShooterId(r.id);
      // Drone beams are written by AiFireResolver as swarm-<eid>; structures' here.
      if (r.kind === SWARM_KIND_STRUCTURE) expect(shooterWireEntityId(beam), r.id).toBe(r.entityId);
      else expect(beam).toBe(r.id);
    }
    expect(b.wireOwnerId('me')).toBe('me'); // pilots pass through
    expect(b.wireBeamShooterId('inst-mine')).toBe('inst-mine');
  });

  it('the client draws what it sees or owns and hides the rest, by the server\'s ids', () => {
    const b = server();
    const m = client();
    const hidden = (raw: string): [boolean, boolean] => [fogHidesShooter(m, b.wireOwnerId(raw)), fogHidesShooter(m, b.wireBeamShooterId(raw))];
    expect(fogHidesShooter(m, b.wireOwnerId('swarm-drone-12'))).toBe(false); // SEEN
    expect(fogHidesShooter(m, b.wireOwnerId('lwbot-3'))).toBe(true); // FADING
    expect(hidden('pstruct-4')).toEqual([false, false]); // mine
    expect(hidden('pstruct-5')).toEqual([true, true]); // a foe's, never seen
    expect(hidden('me')).toEqual([false, false]);
    expect(hidden('inst-mine')).toEqual([false, false]);
  });
});
