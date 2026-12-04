/**
 * Sensors S8 structure memory: an enemy structure you have seen stays drawn
 * as it was last seen, stale, until your side sees it again; one never seen
 * is not drawn. Guide: docs/architecture/sensors.md "S8 structure memory".
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror, SwarmRenderState } from '@core/contracts/IRenderer';
import { STRUCTURE_KINDS_LIST } from '@shared-types/structureKinds';
import { FOG_GHOST, FOG_HIDDEN, FOG_LIVE, STALE_STRUCTURE_ALPHA } from '@shared-types/sensors/sensorFog';
import { SensorContactTable, encodeContactCode } from '@shared-types/sensors/sensorWire';
import { SENSOR_FADING } from '@shared-types/sensors/spotting';
import { shipSenses } from '@core/sensors/kindSenses';
import { fogHidesId, fogHidesSwarm, fogOfSwarm, freezeSensorGhosts, newFogLook } from './sensorFogView';
import { buildContactRows } from '../components/contactRows';

// Not the main building: a broadcasting one is never fogged (S9).
const KIND = STRUCTURE_KINDS_LIST.find((k) => k.id !== 'capital')!.id;
const fade = (age: number): number => encodeContactCode(SENSOR_FADING, age);
const EYE = shipSenses('fighter').eye;

/** Me in a fighter at the origin; enemy structure 10 far out (unseen by any
 *  eye of mine), own structure 20, never-seen enemy structure 30. */
function world(sensors = true): { m: RenderMirror; table: SensorContactTable } {
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me',
    sensors,
    sensorContacts: table,
    ships: new Map<string, unknown>([['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }]]),
    swarm: new Map<number, unknown>([
      [10, { kind: 2, shipKind: KIND, x: EYE * 5, y: 0, vx: 0, vy: 0, angle: 0.5, radius: 40 }],
      [20, { kind: 2, shipKind: KIND, x: 100, y: 0, vx: 0, vy: 0, angle: 0, radius: 40 }],
      [30, { kind: 2, shipKind: KIND, x: -EYE * 5, y: 0, vx: 0, vy: 0, angle: 0, radius: 40 }],
    ]),
    structures: new Map<number, unknown>([
      [10, { owner: 'enemy', built: true, buildPct: 1, hpPct: 0.9, powered: true }],
      [20, { owner: 'me', built: true, buildPct: 1, powered: true }],
      [30, { owner: 'enemy', built: true, buildPct: 1, powered: true }],
    ]),
    localGroups: [],
    localLockedBy: [],
  } as unknown as RenderMirror;
  return { m, table };
}
const sw = (m: RenderMirror, id: number): SwarmRenderState => m.swarm!.get(id)!;
type Row = { built: boolean; buildPct: number; hpPct?: number };
const row = (m: RenderMirror, id: number): Row => m.structures!.get(id) as unknown as Row;
/** One received sensor list (what ColyseusClient does at 1 Hz). */
function beat(m: RenderMirror, table: SensorContactTable, wire: Array<number | string>): void {
  table.apply(wire);
  freezeSensorGhosts(m);
}

describe('sensors S8: structure memory', () => {
  it('never seen: hidden; seen: live and remembered; own: always live', () => {
    const { m, table } = world();
    beat(m, table, [10, 0]);
    const look = newFogLook();
    expect(fogOfSwarm(m, 10, sw(m, 10), look)).toBe(FOG_LIVE);
    expect(fogOfSwarm(m, 30, sw(m, 30), look)).toBe(FOG_HIDDEN);
    expect(fogOfSwarm(m, 20, sw(m, 20), look)).toBe(FOG_LIVE);
    expect(table.memory.structures.has(10)).toBe(true);
    expect(table.memory.structures.has(20)).toBe(false);
    expect(table.memory.structures.has(30)).toBe(false);
  });

  it('unseen: drawn stale at the remembered pose; damage, building and moves are not revealed', () => {
    const { m, table } = world();
    beat(m, table, [10, 0]);
    // Lost from sight; meanwhile it is hurt, and the live pose changes.
    beat(m, table, [10, fade(1)]);
    row(m, 10).hpPct = 0.2;
    (sw(m, 10) as { angle: number }).angle = 2;
    beat(m, table, [10, fade(2)]);
    const look = newFogLook();
    expect(fogOfSwarm(m, 10, sw(m, 10), look)).toBe(FOG_GHOST);
    expect(look.x).toBe(EYE * 5);
    expect(look.angle).toBe(0.5);
    expect(look.ring).toBe(0);
    expect(look.alpha).toBe(STALE_STRUCTURE_ALPHA);
    expect(table.memory.structures.get(10)!.hpPct).toBe(0.9);
    // Out of the picture entirely (GONE): still the stale image.
    beat(m, table, []);
    expect(fogOfSwarm(m, 10, sw(m, 10), look)).toBe(FOG_GHOST);
    // Seen again: live, and the memory catches up.
    beat(m, table, [10, 0]);
    expect(fogOfSwarm(m, 10, sw(m, 10), look)).toBe(FOG_LIVE);
    expect(table.memory.structures.get(10)!.hpPct).toBe(0.2);
  });

  it('destroyed while unseen: the stale image stays until an eye covers the spot', () => {
    const { m, table } = world();
    beat(m, table, [10, 0]);
    beat(m, table, []);
    m.structures!.delete(10);
    m.swarm!.delete(10);
    beat(m, table, []);
    expect(table.memory.structures.has(10)).toBe(true);
    // My fighter flies up to it.
    (m.ships.get('me') as { x: number }).x = EYE * 5 - EYE / 2;
    beat(m, table, []);
    expect(table.memory.structures.has(10)).toBe(false);
  });

  it('destroyed while seen: forgotten at once', () => {
    const { m, table } = world();
    beat(m, table, [10, 0]);
    m.structures!.delete(10);
    m.swarm!.delete(10);
    beat(m, table, []);
    expect(table.memory.structures.has(10)).toBe(false);
  });

  it('a late joiner remembers a structure already FADING as it is now', () => {
    const { m, table } = world();
    beat(m, table, [10, fade(3)]);
    expect(fogOfSwarm(m, 10, sw(m, 10), newFogLook())).toBe(FOG_GHOST);
  });

  it('captured (now on my side): forgotten, drawn live', () => {
    const { m, table } = world();
    beat(m, table, [10, 0]);
    beat(m, table, []);
    (m.structures!.get(10) as { owner: string }).owner = 'me';
    beat(m, table, []);
    expect(table.memory.structures.has(10)).toBe(false);
    expect(fogOfSwarm(m, 10, sw(m, 10), newFogLook())).toBe(FOG_LIVE);
  });

  it('switch off: every structure live, nothing remembered', () => {
    const { m, table } = world(false);
    beat(m, table, [10, 0]);
    for (const id of [10, 20, 30]) expect(fogOfSwarm(m, id, sw(m, id), newFogLook())).toBe(FOG_LIVE);
    expect(table.memory.structures.size).toBe(0);
    expect(fogHidesId(m, 'swarm-30')).toBe(false);
  });

  it('overlays (hits, damage numbers, health bars, pick) hide unseen structures', () => {
    const { m, table } = world();
    beat(m, table, [10, 0]);
    expect(fogHidesId(m, 'swarm-10')).toBe(false);
    expect(fogHidesId(m, 'swarm-30')).toBe(true);
    expect(fogHidesId(m, 'swarm-20')).toBe(false);
    beat(m, table, [10, fade(1)]);
    expect(fogHidesId(m, 'swarm-10')).toBe(true);
    expect(fogHidesSwarm(m, 10, sw(m, 10))).toBe(true);
  });

  it('contacts: a never-seen structure is not listed; a stale one is, at its remembered spot', () => {
    const { m, table } = world();
    beat(m, table, [10, 0]);
    beat(m, table, [10, fade(1)]);
    (sw(m, 10) as { x: number }).x = 123;
    const rows = new Map(buildContactRows(m, null, []).map((r) => [r.key, r]));
    expect(rows.has('s:30')).toBe(false);
    expect(rows.get('s:10')?.dist).toBeCloseTo(EYE * 5);
  });

  it('memory rides the worker clone, and steady beats reuse the pooled records', () => {
    const { m, table } = world();
    beat(m, table, [10, 0]);
    const memo = table.memory.structures.get(10);
    beat(m, table, [10, 0]);
    expect(table.memory.structures.get(10)).toBe(memo);
    const copy = structuredClone(m);
    expect(copy.sensorContacts!.memory.structures.get(10)!.x).toBe(EYE * 5);
    table.reset();
    expect(table.memory.structures.size).toBe(0);
  });
});
