/**
 * Sensors S2 client fog: the shared predicate, the ghost freeze and ring
 * growth, and the edge radar + Contacts list filtering that read it.
 * Guide: docs/architecture/sensors.md "S2 client fog".
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror, ShipRenderState, SwarmRenderState } from '@core/contracts/IRenderer';
import { SHIP_KINDS_LIST } from '@shared-types/shipKinds';
import {
  FOG_GHOST, FOG_HIDDEN, FOG_LIVE, GHOST_ALPHA_START, GHOST_RING_MAX, ghostAlpha, ghostRingRadius,
  isDrawnUnderSensors, sensorFogDraw,
} from '@shared-types/sensors/sensorFog';
import { SensorContactTable, encodeContactCode } from '@shared-types/sensors/sensorWire';
import { SENSOR_FADING } from '@shared-types/sensors/spotting';
import { fogOfShip, fogOfSwarm, freezeSensorGhosts, newFogLook } from './sensorFogView';
import { RADAR_GHOST_DIM, radarFogPos, radarFogShip, radarFogSwarm } from '../render/halo/radarFog';
import { buildContactRows } from '../components/contactRows';

const CAPITAL = SHIP_KINDS_LIST.find((k) => k.sizeClass === 'capital')!.id;
const fade = (age: number): number => encodeContactCode(SENSOR_FADING, age);

describe('sensorFogDraw (the one predicate)', () => {
  it('enemy SEEN live, FADING ghost, GONE hidden', () => {
    expect(sensorFogDraw(true, true, 0, 0)).toBe(FOG_LIVE);
    expect(sensorFogDraw(true, true, fade(2), 0)).toBe(FOG_GHOST);
    expect(sensorFogDraw(true, true, undefined, 0)).toBe(FOG_HIDDEN);
  });
  it('a ghost ages out on the client clock at FADE_SECONDS', () => {
    expect(sensorFogDraw(true, true, fade(8), 1.5)).toBe(FOG_GHOST);
    expect(sensorFogDraw(true, true, fade(8), 2.5)).toBe(FOG_HIDDEN);
  });
  it('not fogged (own, allied, capital) or switch off: always live', () => {
    expect(sensorFogDraw(true, false, undefined, 0)).toBe(FOG_LIVE);
    expect(sensorFogDraw(false, true, undefined, 0)).toBe(FOG_LIVE);
    expect(sensorFogDraw(false, true, fade(3), 0)).toBe(FOG_LIVE);
    expect(isDrawnUnderSensors(FOG_GHOST)).toBe(true);
    expect(isDrawnUnderSensors(FOG_HIDDEN)).toBe(false);
  });
  it('ring grows with speed x age, at least the hull, capped; alpha fades to 0', () => {
    expect(ghostRingRadius(100, 0, 20)).toBe(20);
    expect(ghostRingRadius(100, 3, 20)).toBe(300);
    expect(ghostRingRadius(100, 5, 20)).toBeGreaterThan(ghostRingRadius(100, 3, 20));
    expect(ghostRingRadius(5000, 9, 20)).toBe(GHOST_RING_MAX);
    expect(ghostAlpha(0)).toBe(GHOST_ALPHA_START);
    expect(ghostAlpha(5)).toBeCloseTo(GHOST_ALPHA_START / 2);
    expect(ghostAlpha(10)).toBe(0);
  });
});

function world(sensors: boolean): { m: RenderMirror; table: SensorContactTable; clock: { t: number } } {
  const clock = { t: 0 };
  const table = new SensorContactTable(() => clock.t);
  const m = {
    localPlayerId: 'me',
    sensors,
    sensorContacts: table,
    ships: new Map<string, unknown>([
      ['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }],
      ['them', { x: 900, y: 0, vx: 100, vy: 0, angle: 1, kind: 'fighter' }],
    ]),
    swarm: new Map<number, unknown>([
      [1, { kind: 1, shipKind: 'fighter', x: 0, y: 500, vx: 0, vy: 50, angle: 2, radius: 10, isHostileToLocal: true }],
      [2, { kind: 1, shipKind: 'fighter', x: 0, y: -800, vx: 0, vy: 0, angle: 0, radius: 10, isHostileToLocal: true }],
      [3, { kind: 1, shipKind: CAPITAL, x: 0, y: 2000, vx: 0, vy: 0, angle: 0, radius: 300 }],
      [4, { kind: 1, shipKind: 'fighter', x: 0, y: 700, vx: 0, vy: 0, angle: 0, radius: 10 }],
    ]),
    structures: new Map(),
    localGroups: [],
    localLockedBy: [],
  } as unknown as RenderMirror;
  return { m, table, clock };
}
const sw = (m: RenderMirror, id: number): SwarmRenderState => m.swarm!.get(id)!;
const sh = (m: RenderMirror, k: string): ShipRenderState => m.ships.get(k)!;

describe('fogOfSwarm / fogOfShip + ghost freeze', () => {
  it('SEEN live, FADING ghost at the frozen pose, GONE hidden, capital and own live', () => {
    const { m, table } = world(true);
    // 1 lost 2 s ago, 4 seen, 2 and 3 not in the picture, "them" lost 2 s ago.
    table.apply([1, fade(2), 4, 0, 'them', fade(2)]);
    freezeSensorGhosts(m);
    const look = newFogLook();
    expect(fogOfSwarm(m, 4, sw(m, 4), look)).toBe(FOG_LIVE);
    expect(fogOfSwarm(m, 2, sw(m, 2), look)).toBe(FOG_HIDDEN);
    expect(fogOfSwarm(m, 3, sw(m, 3), look)).toBe(FOG_LIVE); // capital: until M5
    expect(fogOfShip(m, 'me', sh(m, 'me'), look)).toBe(FOG_LIVE);
    expect(fogOfSwarm(m, 1, sw(m, 1), look)).toBe(FOG_GHOST);
    // Wound back by velocity x age: 500 - 50 * 2.
    expect(look.y).toBeCloseTo(400);
    expect(look.angle).toBe(2);
    expect(fogOfShip(m, 'them', sh(m, 'them'), look)).toBe(FOG_GHOST);
    expect(look.x).toBeCloseTo(700);
    expect(look.ring).toBeCloseTo(200); // speed 100 x age 2
  });
  it('the ghost stays frozen while the live entity moves; the ring grows with time', () => {
    const { m, table, clock } = world(true);
    table.apply(['them', fade(2)]);
    freezeSensorGhosts(m);
    const look = newFogLook();
    fogOfShip(m, 'them', sh(m, 'them'), look);
    const r0 = look.ring, a0 = look.alpha;
    (sh(m, 'them') as { x: number }).x = 5000;
    clock.t = 3000;
    table.tick();
    expect(fogOfShip(m, 'them', sh(m, 'them'), look)).toBe(FOG_GHOST);
    expect(look.x).toBeCloseTo(700);
    expect(look.ring).toBeGreaterThan(r0);
    expect(look.alpha).toBeLessThan(a0);
    // A next beat still FADING does not re-freeze.
    table.apply(['them', fade(5)]);
    freezeSensorGhosts(m);
    fogOfShip(m, 'them', sh(m, 'them'), look);
    expect(look.x).toBeCloseTo(700);
  });
  it('a contact SEEN again or GONE drops its ghost', () => {
    const { m, table } = world(true);
    table.apply([1, fade(2), 'them', fade(2)]);
    freezeSensorGhosts(m);
    expect(table.ghosts.swarm.size + table.ghosts.ships.size).toBe(2);
    table.apply([1, 0]);
    freezeSensorGhosts(m);
    expect(table.ghosts.swarm.size + table.ghosts.ships.size).toBe(0);
  });
  it('switch off: everything live, no ghosts frozen', () => {
    const { m, table } = world(false);
    table.apply([1, fade(2)]);
    freezeSensorGhosts(m);
    const look = newFogLook();
    for (const id of [1, 2, 3, 4]) expect(fogOfSwarm(m, id, sw(m, id), look)).toBe(FOG_LIVE);
    expect(fogOfShip(m, 'them', sh(m, 'them'), look)).toBe(FOG_LIVE);
    expect(table.ghosts.swarm.size).toBe(0);
  });
  it('the table (with its ghosts) survives a structured clone (worker renderer)', () => {
    const { m, table } = world(true);
    table.apply([1, fade(2)]);
    freezeSensorGhosts(m);
    table.tick();
    const copy = structuredClone(m);
    expect(fogOfSwarm(copy, 1, sw(copy, 1), newFogLook())).toBe(FOG_GHOST);
  });
});

describe('edge radar + Contacts filtering', () => {
  it('radar: hidden = 0, live = 1, ghost = dimmed at the frozen position', () => {
    const { m, table } = world(true);
    table.apply([1, fade(2), 4, 0]);
    freezeSensorGhosts(m);
    expect(radarFogSwarm(m, 2, sw(m, 2))).toBe(0);
    expect(radarFogSwarm(m, 4, sw(m, 4))).toBe(1);
    const d = radarFogSwarm(m, 1, sw(m, 1));
    expect(d).toBeGreaterThan(0);
    expect(d).toBeLessThanOrEqual(RADAR_GHOST_DIM);
    expect(radarFogPos.y).toBeCloseTo(400);
    expect(radarFogShip(m, 'them', sh(m, 'them'))).toBe(0);
  });
  it('contacts: GONE enemies drop out, FADING stay with a chip, switch off lists all', () => {
    const { m, table } = world(true);
    table.apply([1, fade(2), 4, 0]);
    freezeSensorGhosts(m);
    const on = new Map(buildContactRows(m, null, []).map((r) => [r.key, r]));
    expect(on.has('s:2')).toBe(false);
    expect(on.has('p:them')).toBe(false);
    expect(on.has('s:3')).toBe(true); // capital
    expect(on.get('s:4')!.sensor).toBe('SEEN');
    expect(on.get('s:1')!.sensor).toMatch(/^FADING/);
    const off = buildContactRows(world(false).m, null, []);
    expect(off.length).toBe(5);
  });
});
