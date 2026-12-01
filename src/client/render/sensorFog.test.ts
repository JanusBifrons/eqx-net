/**
 * Sensors S6: the Command-view fog (sensorFog.ts + tacticalFog.ts).
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { shipSenses, structureSenses } from '@core/sensors/kindSenses';
import { SHIP_KINDS_LIST } from '@shared-types/shipKinds';
import { STRUCTURE_KINDS_LIST } from '@shared-types/structureKinds';
import { drawFogMask, FogDrawState, FOG_EYE_STRIDE, FOG_LOOK, SensorFogCoverage, type FogMaskSink } from './sensorFog';
import { TacticalFogLayer } from './tacticalFog';

const SHIP = SHIP_KINDS_LIST[0]!.id;
const STRUCT = STRUCTURE_KINDS_LIST[0]!.id;

function mirror(sensors = true): RenderMirror {
  const ships = new Map<string, unknown>([
    ['me', { x: 0, y: 0, angle: 0, vx: 0, vy: 0, kind: SHIP }],
    ['hull-1', { x: 5_000, y: 0, angle: 0, vx: 0, vy: 0, kind: SHIP, ownerPlayerId: 'me', isActive: false }],
    ['enemy', { x: -5_000, y: 0, angle: 0, vx: 0, vy: 0, kind: SHIP }],
    ['enemy-hull', { x: -6_000, y: 0, angle: 0, vx: 0, vy: 0, kind: SHIP, ownerPlayerId: 'enemy', isActive: false }],
  ]);
  const swarm = new Map<number, unknown>([
    [10, { x: 0, y: 9_000, kind: 2, shipKind: STRUCT, radius: 50 }],
    [11, { x: 0, y: -9_000, kind: 2, shipKind: STRUCT, radius: 50 }],
    [12, { x: 9_000, y: 9_000, kind: 2, shipKind: STRUCT, radius: 50 }],
  ]);
  const structures = new Map<number, unknown>([
    [10, { owner: 'me', built: true }],
    [11, { owner: 'enemy', built: true }], // enemy eye: never clears fog
    [12, { owner: 'me', built: false }], // a blueprint is no eye
  ]);
  return { ships, swarm, structures, localPlayerId: 'me', sensors } as unknown as RenderMirror;
}

/** The eyes as [x, y, eye, radar] rows. */
function rows(c: SensorFogCoverage): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < c.count; i++) out.push(Array.from(c.eyes.subarray(i * FOG_EYE_STRIDE, (i + 1) * FOG_EYE_STRIDE)));
  return out;
}

describe('SensorFogCoverage (Sensors S6)', () => {
  it('is empty when the sensors switch is off', () => {
    const c = new SensorFogCoverage();
    expect(c.build(mirror(false))).toBe(0);
  });

  it('lists my ships and built structures with the shared eye / radar numbers; enemy eyes and blueprints never', () => {
    const c = new SensorFogCoverage();
    expect(c.build(mirror())).toBe(3);
    const s = shipSenses(SHIP), b = structureSenses(STRUCT);
    expect(rows(c)).toEqual([
      [0, 0, s.eye, s.radar],
      [5_000, 0, s.eye, s.radar],
      [0, 9_000, b.eye, b.radar],
    ]);
  });

  it('reuses the same arrays at steady state (no allocation)', () => {
    const c = new SensorFogCoverage();
    const m = mirror();
    c.build(m);
    const eyes = c.eyes;
    for (let i = 0; i < 100; i++) c.build(m);
    expect(c.eyes).toBe(eyes);
    const d = new FogDrawState();
    d.commit(c);
    const drawn = d.eyes;
    for (let i = 0; i < 100; i++) { c.build(m); if (d.changed(c)) d.commit(c); }
    expect(d.eyes).toBe(drawn);
    expect(d.redraws).toBe(1);
  });
});

describe('FogDrawState (Sensors S6)', () => {
  it('redraws on a new eye or a meaningful move, never on a small one', () => {
    const c = new SensorFogCoverage(), d = new FogDrawState();
    const m = mirror();
    c.build(m);
    expect(d.changed(c)).toBe(true);
    d.commit(c);
    const me = m.ships.get('me')!;
    me.x = shipSenses(SHIP).eye * FOG_LOOK.redrawMoveFrac * 0.5;
    c.build(m);
    expect(d.changed(c)).toBe(false);
    me.x = shipSenses(SHIP).eye * FOG_LOOK.redrawMoveFrac * 2;
    c.build(m);
    expect(d.changed(c)).toBe(true);
    d.commit(c);
    (m.structures!.get(12) as { built: boolean }).built = true;
    c.build(m);
    expect(d.changed(c)).toBe(true);
  });
});

describe('drawFogMask (Sensors S6)', () => {
  it('draws one filled disc per eye at the eye or radar radius, y flipped', () => {
    const c = new SensorFogCoverage();
    c.build(mirror());
    let fills = 0, maxR = 0;
    const g: FogMaskSink = {
      moveTo: (x, y) => { if (fills === 0) maxR = Math.max(maxR, Math.hypot(x, y)); },
      lineTo: (x, y) => { if (fills === 0) maxR = Math.max(maxR, Math.hypot(x, y)); },
      closePath: () => undefined,
      fill: () => { fills++; },
    };
    expect(drawFogMask(g, c, false)).toBe(3);
    expect(fills).toBe(3);
    expect(maxR).toBeCloseTo(shipSenses(SHIP).eye, 3);
    fills = 0; maxR = 0;
    drawFogMask(g, c, true);
    expect(maxR).toBeCloseTo(shipSenses(SHIP).radar, 3);
  });
});

describe('TacticalFogLayer (Sensors S6)', () => {
  const view = new Float64Array([-1000, -1000, 1000, 1000]);
  const parent = { addChild: () => undefined } as never;

  it('is off in Fly view and when the sensors switch is off', () => {
    const f = new TacticalFogLayer(parent);
    f.update(mirror(), false, view);
    expect(f.visible).toBe(false);
    f.update(mirror(false), true, view);
    expect(f.visible).toBe(false);
    expect(f.drawn.redraws).toBe(0);
  });

  it('shows in Command view with sensors on, redrawing the masks only on change', () => {
    const f = new TacticalFogLayer(parent);
    const m = mirror();
    for (let i = 0; i < 60; i++) f.update(m, true, view);
    expect(f.visible).toBe(true);
    expect(f.drawn.redraws).toBe(1);
    m.ships.get('me')!.x += 10_000;
    f.update(m, true, view);
    expect(f.drawn.redraws).toBe(2);
    f.update(m, false, view); // leave Command view: hidden, next show redraws
    expect(f.visible).toBe(false);
    f.update(m, true, view);
    expect(f.drawn.redraws).toBe(3);
  });
});

describe('TacticalFogLayer wash compositing (Sensors S6)', () => {
  /** One channel (0..1) of the wash composited over `dst`, the way the GPU
   *  blends it: 'multiply' is dst × (1 − a + a·src); anything else (Pixi's
   *  'normal' / 'inherit') is src·a + dst·(1 − a). */
  function over(dst: number, src: number, a: number, blend: string): number {
    return blend === 'multiply' ? dst * (1 - a + a * src) : src * a + dst * (1 - a);
  }
  function channels(c: number): number[] { return [(c >> 16) & 255, (c >> 8) & 255, c & 255].map(v => v / 255); }

  it('only ever darkens the sky: the fogged sky never reads lighter than a clear eye circle', () => {
    const kids: unknown[] = [];
    new TacticalFogLayer({ addChild: (...c: unknown[]) => { kids.push(...c); } } as never);
    // [bandMask, bandFill, outerMask, outerFill]
    const washes = [[kids[1], FOG_LOOK.bandAlpha], [kids[3], FOG_LOOK.outerAlpha]] as const;
    const col = channels(FOG_LOOK.colour);
    // Backdrops: black space, the near-black sky, a nebula, a lit hull, white.
    for (const bg of [0x000000, 0x05070d, 0x202840, 0x808080, 0xffffff]) {
      const sky = channels(bg);
      const fogged = sky.map((d, i) => washes.reduce((v, [g, a]) => over(v, col[i]!, a, String((g as { blendMode: string }).blendMode)), d));
      fogged.forEach((v, i) => expect(v).toBeLessThanOrEqual(sky[i]! + 1e-9));
      // Beyond every radar a lit backdrop is clearly dimmed (both washes).
      if (bg === 0x808080) expect(fogged[1]! / sky[1]!).toBeLessThan(0.6);
    }
  });
});
