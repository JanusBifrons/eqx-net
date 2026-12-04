/**
 * Sensors B2.3: the client adopts the server's per-side remembered list
 * (`snsMem`, welcome and snapshot) as `mirror.sensorContacts.memory`; the S8
 * drawing path reads it unchanged. Without a list (switch off, older server)
 * the client derives its memory as before. Guide: docs/architecture/sensors.md
 * "B2.3 remembered list on the wire".
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror, SwarmRenderState } from '@core/contracts/IRenderer';
import { STRUCTURE_KINDS_LIST } from '@shared-types/structureKinds';
import { FOG_GHOST, FOG_HIDDEN } from '@shared-types/sensors/sensorFog';
import { SensorContactTable } from '@shared-types/sensors/sensorWire';
import { WelcomeSchema } from '@shared-types/messages';
import { carryWreckDeltas } from '../net/SnapshotCoalescer';
import type { SnapshotMessage } from '@shared-types/messages';
import { fogOfStructure, fogOfSwarm, freezeSensorGhosts, newFogLook } from './sensorFogView';
import { BASE_MAIN_BUILDING_KIND } from '@shared-types/sensors/baseBroadcast';

// Not the base's main building: S9 makes a broadcasting one KNOWN (seen by every side).
const KIND = STRUCTURE_KINDS_LIST.find((k) => k.id !== BASE_MAIN_BUILDING_KIND)!.id;

/** Me at the origin; enemy structure 10 far out (row + pose on the wire). */
function world(): { m: RenderMirror; table: SensorContactTable } {
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me', sensors: true, sensorContacts: table,
    ships: new Map<string, unknown>([['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }]]),
    swarm: new Map<number, unknown>([[10, { kind: 2, shipKind: KIND, x: 90_000, y: 0, vx: 0, vy: 0, angle: 0.5, radius: 40 }]]),
    structures: new Map<number, unknown>([[10, { owner: 'enemy', built: true, buildPct: 1, hpPct: 0.9, powered: true }]]),
    localGroups: [], localLockedBy: [],
  } as unknown as RenderMirror;
  return { m, table };
}

/** What ColyseusClient does with a snapshot carrying `sns` (+ `snsMem`). */
function snapshot(m: RenderMirror, t: SensorContactTable, sns: Array<number | string>, snsMem?: Array<number | string>): void {
  t.apply(sns);
  t.adoptMemory(snsMem);
  freezeSensorGhosts(m);
}

/** One remembered entry: [id, kind, x, y, angle, radius, built, buildPct, hpPct, seenStamp]. */
const entry = (id: number, x: number, hp = 1, stamp = 3): Array<number | string> => [id, KIND, x, 50, 1.5, 40, 1, 1, hp, stamp];

describe('sensors B2.3: client adopts the server remembered list', () => {
  it('the list fills the memory, replacing what the client derived; S8 draws it with no row', () => {
    const { m, table } = world();
    snapshot(m, table, [10, 0]); // seen: client-derived memo at the row's pose
    expect(table.memory.structures.get(10)!.x).toBe(90_000);
    snapshot(m, table, [], [4, ...entry(10, 12_345, 0.4), ...entry(77, -500)]);
    expect(table.memoryFromServer).toBe(true);
    expect(table.memory.stamp).toBe(4);
    const memo = table.memory.structures.get(10)!;
    expect(memo).toEqual({ kind: KIND, x: 12_345, y: 50, angle: 1.5, radius: 40, built: true, buildPct: 1, hpPct: 0.4, seenStamp: 3, owner: '', ownerName: '' }); // a list with no B2.6 owner table: still read
    // 77 has no row or swarm entry here (hidden by the server): still remembered and drawn stale.
    const look = newFogLook();
    expect(fogOfStructure(m, 77, look)).toBe(FOG_GHOST);
    expect(look.x).toBe(-500);
    expect(fogOfSwarm(m, 10, m.swarm!.get(10) as SwarmRenderState, look)).toBe(FOG_GHOST);
    expect(look.x).toBe(12_345);
  });

  it('a structure missing from the next list is forgotten (death learned by the side), row or not', () => {
    const { m, table } = world();
    snapshot(m, table, [], [1, ...entry(10, 1), ...entry(77, 2)]);
    snapshot(m, table, [], [2, ...entry(10, 1)]);
    expect([...table.memory.structures.keys()]).toEqual([10]);
    expect(fogOfStructure(m, 77, newFogLook())).toBe(FOG_HIDDEN);
    snapshot(m, table, [], [3]);
    expect(table.memory.structures.size).toBe(0);
    expect(fogOfStructure(m, 10, newFogLook())).toBe(FOG_HIDDEN); // its row is still here: not re-derived
  });

  it('once adopted, the client stops deriving: a seen row adds nothing the server did not list', () => {
    const { m, table } = world();
    snapshot(m, table, [], [1]);
    snapshot(m, table, [10, 0], [2]); // seen now, but the server's list is empty this beat
    expect(table.memory.structures.size).toBe(0);
  });

  it('no list (switch off, older server): unchanged S8 behaviour; reset clears the server flag', () => {
    const { m, table } = world();
    snapshot(m, table, [10, 0]);
    expect(table.memoryFromServer).toBe(false);
    expect(table.memory.structures.has(10)).toBe(true);
    table.adoptMemory(['bad']); // malformed: no change
    table.adoptMemory([1, 10, KIND]); // wrong length: no change
    expect(table.memoryFromServer).toBe(false);
    table.adoptMemory([1]);
    expect(table.memoryFromServer).toBe(true);
    table.reset();
    expect(table.memoryFromServer).toBe(false);
  });

  it('pooled: a steady list reuses its memos (no per-beat allocation once warm)', () => {
    const { m, table } = world();
    snapshot(m, table, [], [1, ...entry(10, 1), ...entry(77, 2)]);
    const a = table.memory.structures.get(10), b = table.memory.structures.get(77);
    for (let k = 2; k < 6; k++) snapshot(m, table, [], [k, ...entry(10, 1), ...entry(77, 2)]);
    expect(table.memory.structures.get(10)).toBe(a);
    expect(table.memory.structures.get(77)).toBe(b);
  });

  it('the coalescer carries a dropped snapshot\'s list forward with its sns', () => {
    const older = { sns: [10, 0], snsMem: [5] } as unknown as SnapshotMessage;
    const newer = {} as SnapshotMessage;
    carryWreckDeltas(older, newer);
    expect(newer.snsMem).toEqual([5]);
  });

  it('welcome schema (reader-first): accepts a message with snsMem and one without; rejects a malformed list', () => {
    const base = { type: 'welcome', playerId: 'me', serverTick: 1, sectorKey: 'sandbox', shipInstanceId: 's1', sensors: true };
    expect(WelcomeSchema.safeParse(base).success).toBe(true);
    const withList = WelcomeSchema.safeParse({ ...base, snsMem: [7, ...entry(10, 1)] });
    expect(withList.success).toBe(true);
    expect(withList.success && withList.data.snsMem).toEqual([7, ...entry(10, 1)]);
    expect(WelcomeSchema.safeParse({ ...base, snsMem: [7, { x: 1 }] }).success).toBe(false);
    const { table } = world();
    table.adoptMemory(withList.success ? withList.data.snsMem : undefined);
    expect(table.memory.structures.get(10)!.x).toBe(1);
  });
});
