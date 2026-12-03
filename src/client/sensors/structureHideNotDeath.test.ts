/**
 * Sensors B2.2 on top of B2.3: in a sensors room the server hides the
 * structure rows a side cannot see (per-client StateView), and a hidden row
 * reaches the client as the same delete as a death. Hiding is not a death:
 * the stale image, the Contacts list and the death effects follow the
 * memory (B2.3 `snsMem`) and the death path only, never row presence.
 * Guide: docs/architecture/sensors.md "B2.2 StateView trial".
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { STRUCTURE_KINDS_LIST } from '@shared-types/structureKinds';
import { FOG_GHOST, FOG_HIDDEN, FOG_LIVE } from '@shared-types/sensors/sensorFog';
import { SensorContactTable } from '@shared-types/sensors/sensorWire';
import { buildContactRows } from '../components/contactRows';
import { StructureRowSync } from '../net/mirror/structureRowSync';
import { fogOfStructure, freezeSensorGhosts, newFogLook, structureOnMySide } from './sensorFogView';

const KIND = STRUCTURE_KINDS_LIST[0].id;

/** Me in a fighter at the origin; my structure 20 beside me; enemy 10 far out. */
function world(): { m: RenderMirror; t: SensorContactTable } {
  const t = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me', sensors: true, sensorContacts: t,
    ships: new Map<string, unknown>([['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }]]),
    swarm: new Map<number, unknown>([
      [10, { kind: 2, shipKind: KIND, x: 90_000, y: 0, vx: 0, vy: 0, angle: 0, radius: 40 }],
      [20, { kind: 2, shipKind: KIND, x: 100, y: 0, vx: 0, vy: 0, angle: 0, radius: 40 }],
    ]),
    structures: new Map<number, unknown>([
      [10, { owner: 'enemy', built: true, buildPct: 1, hpPct: 1, powered: true }],
      [20, { owner: 'me', built: true, buildPct: 1, powered: true }],
    ]),
    localGroups: [], localLockedBy: [], explodingShips: new Set<string>(), vaporisedShips: new Set<string>(),
  } as unknown as RenderMirror;
  return { m, t };
}

/** What ColyseusClient does with a snapshot carrying `sns` and `snsMem`. */
function snapshot(m: RenderMirror, t: SensorContactTable, sns: Array<number | string>, snsMem?: Array<number | string>): void {
  t.apply(sns);
  t.adoptMemory(snsMem);
  freezeSensorGhosts(m);
}
/** One remembered entry: [id, kind, x, y, angle, radius, built, buildPct, hpPct, seenStamp]. */
const entry = (id: number, x: number, y = 0): Array<number | string> => [id, KIND, x, y, 0, 40, 1, 1, 1, 1];
const structureKeys = (m: RenderMirror): string[] =>
  buildContactRows(m, null, []).filter((r) => r.type === 'structure').map((r) => r.key).sort();

describe('sensors B2.2: a hidden structure row is not a death', () => {
  it('(a) Contacts lists a remembered structure from the memory, with no row and no pose entry', () => {
    const { m, t } = world();
    snapshot(m, t, [], [2, ...entry(10, 90_000), ...entry(77, -5_000, 300)]);
    m.structures!.delete(10); // hidden by the server's view
    // 77 never reached this client: no row, no swarm entry. Listed once each, at the memo.
    expect(structureKeys(m)).toEqual(['s:10', 's:77']);
    const r77 = buildContactRows(m, null, []).find((r) => r.key === 's:77')!;
    expect(r77.dist).toBeCloseTo(Math.hypot(5_000, 300));
    m.swarm!.delete(10); // the row sync drops a structure's pose entry with its row
    expect(structureKeys(m)).toEqual(['s:10', 's:77']);
    // Leaving the list (a death the side has learned of) is what removes it.
    snapshot(m, t, [], [3, ...entry(10, 90_000)]);
    expect(structureKeys(m)).toEqual(['s:10']);
  });

  it('(b) ours and exists: own rows decide "ours"; a hidden enemy row is stale from memory, else hidden', () => {
    const { m, t } = world();
    snapshot(m, t, [], [2, ...entry(10, 90_000)]);
    m.structures!.delete(10);
    const look = newFogLook();
    expect(structureOnMySide(m, 20)).toBe(true);
    expect(structureOnMySide(m, 10)).toBe(false);
    expect(fogOfStructure(m, 20, look)).toBe(FOG_LIVE);
    expect(fogOfStructure(m, 10, look)).toBe(FOG_GHOST);
    expect(look.x).toBe(90_000);
    snapshot(m, t, [], [3]);
    expect(fogOfStructure(m, 10, look)).toBe(FOG_HIDDEN);
  });

  it('(c) a row leaving room state plays no death effect and leaves the memory alone', () => {
    const { m, t } = world();
    snapshot(m, t, [], [2, ...entry(10, 90_000)]);
    m.structures!.clear(); // the row sync owns the mirror rows from here
    const sync = new StructureRowSync(m, { ids: ['enemy', 'me'], names: ['', ''] });
    const rows = new Map<string, unknown>([['10', { ownerIdx: 0, flags: 1, hpPct: 100, connTo: [] }], ['20', { ownerIdx: 1, flags: 1, hpPct: 100, connTo: [] }]]);
    const room = { state: { structures: rows } };
    sync.sync(room);
    expect(m.structures!.has(10)).toBe(true);
    rows.delete('10'); // hidden by the server's view
    sync.sync(room);
    expect(m.structures!.has(10)).toBe(false);
    expect(m.explodingShips!.size).toBe(0);
    expect(m.vaporisedShips!.size).toBe(0);
    expect(t.memory.structures.has(10)).toBe(true);
    expect(fogOfStructure(m, 10, newFogLook())).toBe(FOG_GHOST);
  });

  it('(d) once adopted, an own eye over a hidden row never drops the memo for a beat', () => {
    const { m, t } = world();
    // Enemy 10 right beside me (inside my eye), its row not back yet, the side SEES it again.
    (m.swarm!.get(10) as { x: number }).x = 300;
    snapshot(m, t, [], [2, ...entry(10, 300)]);
    m.structures!.delete(10);
    snapshot(m, t, [10, 0], [3, ...entry(10, 300)]);
    expect(t.memory.structures.has(10)).toBe(true);
    // Before any list (switch on, first beat) the client-side derivation used to drop it: no longer reached.
    expect(t.memoryFromServer).toBe(true);
  });
});

describe('sensors B2.2: the pose entry of a hidden structure', () => {
  function rowWorld() {
    const { m, t } = world();
    m.structures!.clear();
    const sync = new StructureRowSync(m, { ids: ['enemy', 'me'], names: ['', ''] });
    const rows = new Map<string, unknown>([['10', { ownerIdx: 0, flags: 1, hpPct: 100, connTo: [] }], ['20', { ownerIdx: 1, flags: 1, hpPct: 100, connTo: [] }]]);
    const room = { state: { structures: rows } };
    sync.sync(room);
    return { m, t, sync, rows, room };
  }

  it('a remembered structure keeps its pose entry while its row is hidden; the memory dropping it removes it', () => {
    const { m, t, sync, rows, room } = rowWorld();
    snapshot(m, t, [], [2, ...entry(10, 90_000)]);
    rows.delete('10');
    sync.sync(room);
    expect(m.swarm!.has(10)).toBe(true); // hidden, not dead: no gap when it is seen again
    sync.sync(room);
    expect(m.swarm!.has(10)).toBe(true);
    snapshot(m, t, [], [3]); // the side learned it is gone
    sync.sync(room);
    expect(m.swarm!.has(10)).toBe(false);
    expect(m.explodingShips!.size).toBe(0);
  });

  it('a row that comes back is live again; one not remembered (own, or switch off) goes with its row as before', () => {
    const { m, t, sync, rows, room } = rowWorld();
    snapshot(m, t, [], [2, ...entry(10, 90_000)]);
    const r10 = rows.get('10');
    rows.delete('10');
    sync.sync(room);
    rows.set('10', r10);
    sync.sync(room);
    expect(m.structures!.has(10)).toBe(true);
    snapshot(m, t, [], [3]); // forgotten while live: nothing to drop
    sync.sync(room);
    expect(m.swarm!.has(10)).toBe(true);
    rows.delete('20'); // own structure removed: no memory, pose goes at once
    sync.sync(room);
    expect(m.swarm!.has(20)).toBe(false);
    (m as { sensors?: boolean }).sensors = false;
    rows.set('40', { ownerIdx: 1, flags: 1, hpPct: 100, connTo: [] }); // keep a row: an empty map takes the clear-all branch
    sync.sync(room);
    rows.delete('10');
    sync.sync(room);
    expect(m.swarm!.has(10)).toBe(false);
  });
});
