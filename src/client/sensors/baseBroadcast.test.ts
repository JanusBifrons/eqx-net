/**
 * Sensors S9 client side: a broadcasting main building (the `capital`
 * structure kind, Broadcast on by default) is never fogged; switched off it
 * follows the S8 rules; capital HULLS join the fog like other enemy movers.
 * Guide: docs/architecture/sensors.md "S9 capital broadcast".
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror, SwarmRenderState } from '@core/contracts/IRenderer';
import { SHIP_KINDS_LIST } from '@shared-types/shipKinds';
import { FOG_GHOST, FOG_HIDDEN, FOG_LIVE } from '@shared-types/sensors/sensorFog';
import { SensorContactTable, encodeContactCode } from '@shared-types/sensors/sensorWire';
import { SENSOR_FADING } from '@shared-types/sensors/spotting';
import { BASE_MAIN_BUILDING_KIND, isBroadcastingBase } from '@shared-types/sensors/baseBroadcast';
import { decodeStructureState, emptyStructureRow } from '../net/structureStateDecode';
import { fogHidesId, fogOfSwarm, freezeSensorGhosts, newFogLook, structureFog } from './sensorFogView';

const CAPITAL_HULL = SHIP_KINDS_LIST.find((k) => k.sizeClass === 'capital')!.id;
const fade = (age: number): number => encodeContactCode(SENSOR_FADING, age);

/** Enemy main building 10 (Broadcast on), enemy main building 11 (Broadcast
 *  off), an enemy cargo bay 12, and an enemy capital hull 13. None of them on
 *  my side's sensor list. */
function world(sensors = true): RenderMirror {
  return {
    localPlayerId: 'me',
    sensors,
    sensorContacts: new SensorContactTable(() => 0),
    ships: new Map<string, unknown>([['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }]]),
    swarm: new Map<number, unknown>([
      [10, { kind: 2, shipKind: BASE_MAIN_BUILDING_KIND, x: 90_000, y: 0, vx: 0, vy: 0, angle: 0, radius: 1885 }],
      [11, { kind: 2, shipKind: BASE_MAIN_BUILDING_KIND, x: -90_000, y: 0, vx: 0, vy: 0, angle: 0, radius: 1885 }],
      [12, { kind: 2, shipKind: 'cargo_bay', x: 92_000, y: 0, vx: 0, vy: 0, angle: 0, radius: 363 }],
      [13, { kind: 1, shipKind: CAPITAL_HULL, x: 0, y: 50_000, vx: 0, vy: 0, angle: 0, radius: 300 }],
    ]),
    structures: new Map<number, unknown>([
      [10, { owner: 'enemy', built: true, buildPct: 1, powered: true }],
      [11, { owner: 'enemy', built: true, buildPct: 1, powered: true, broadcastOff: true }],
      [12, { owner: 'enemy', built: true, buildPct: 1, powered: true }],
    ]),
    localGroups: [],
    localLockedBy: [],
  } as unknown as RenderMirror;
}
const sw = (m: RenderMirror, id: number): SwarmRenderState => m.swarm!.get(id)!;

describe('sensors S9: the shared predicate', () => {
  it('only the main building, and only while Broadcast is on (the default)', () => {
    expect(isBroadcastingBase(BASE_MAIN_BUILDING_KIND, undefined)).toBe(true);
    expect(isBroadcastingBase(BASE_MAIN_BUILDING_KIND, false)).toBe(true);
    expect(isBroadcastingBase(BASE_MAIN_BUILDING_KIND, true)).toBe(false);
    expect(isBroadcastingBase('cargo_bay', undefined)).toBe(false);
    expect(isBroadcastingBase(undefined, undefined)).toBe(false);
  });
});

describe('sensors S9: a broadcasting main building is KNOWN', () => {
  it('never seen, yet drawn live; switched off or another building: hidden (S8)', () => {
    const m = world();
    freezeSensorGhosts(m);
    const look = newFogLook();
    expect(fogOfSwarm(m, 10, sw(m, 10), look)).toBe(FOG_LIVE);
    expect(structureFog(m, 10)).toBe(FOG_LIVE);
    expect(fogHidesId(m, 'swarm-10')).toBe(false);
    expect(fogOfSwarm(m, 11, sw(m, 11), look)).toBe(FOG_HIDDEN);
    expect(fogOfSwarm(m, 12, sw(m, 12), look)).toBe(FOG_HIDDEN);
  });

  it('switched off after being seen: drawn from memory like any other building', () => {
    const m = world();
    const t = m.sensorContacts!;
    t.apply([11, 0]);
    freezeSensorGhosts(m);
    t.apply([11, fade(2)]);
    freezeSensorGhosts(m);
    expect(fogOfSwarm(m, 11, sw(m, 11), newFogLook())).toBe(FOG_GHOST);
  });

  it('switch off: everything live as before', () => {
    const m = world(false);
    expect(fogOfSwarm(m, 11, sw(m, 11), newFogLook())).toBe(FOG_LIVE);
    expect(fogOfSwarm(m, 13, sw(m, 13), newFogLook())).toBe(FOG_LIVE);
  });
});

describe('sensors S9: capital hulls join the fog', () => {
  it('GONE hidden, FADING a ghost, SEEN live', () => {
    const m = world();
    const t = m.sensorContacts!;
    const look = newFogLook();
    freezeSensorGhosts(m);
    expect(fogOfSwarm(m, 13, sw(m, 13), look)).toBe(FOG_HIDDEN);
    expect(fogHidesId(m, 'swarm-13')).toBe(true);
    t.apply([13, 0]);
    freezeSensorGhosts(m);
    expect(fogOfSwarm(m, 13, sw(m, 13), look)).toBe(FOG_LIVE);
    t.apply([13, fade(1)]);
    freezeSensorGhosts(m);
    expect(fogOfSwarm(m, 13, sw(m, 13), look)).toBe(FOG_GHOST);
  });
});

describe('sensors S9: the room-state row carries the switch (#16)', () => {
  it('unset reads on; 1 reads off', () => {
    const owners = { ids: ['enemy'], names: ['Enemy'] };
    const conn = { length: 0, at: () => undefined };
    const on = emptyStructureRow();
    decodeStructureState({ ownerIdx: 0, connTo: conn }, owners, on);
    expect(on.broadcastOff).toBeUndefined();
    const off = emptyStructureRow();
    decodeStructureState({ ownerIdx: 0, connTo: conn, broadcastOff: 1 }, owners, off);
    expect(off.broadcastOff).toBe(true);
  });
});
