/**
 * Structure shapes S6: a live B-shape defence kind's style-C art draws its
 * parts through the one seam (`withCoreParts`, structurePartsArt.ts): the
 * plan is the live footprint, every extra part is drawn in its own box, and
 * nothing is drawn off the parts (the art follows the solid parts, so hits
 * match it). Ammo gauges are baked dark and lit live from `ammoFill`.
 */
import { describe, expect, it } from 'vitest';
import { GraphicsContext } from 'pixi.js';
import { buildStructureVisual } from './structureVisuals.js';
import { partBoxesPx, structureArtCoreScale, type PartBox } from './structurePartsArt.js';
import { DEFENCE_PARTS, ammoCode, ammoGauge, drawAmmo, lockEmitterLenses } from './structureStyleC.defenceParts.js';
import { RING_SEGS } from './structureStyleC.powerParts.js';
import { bodyStatusCode, hasBodyStatus } from './structureSocketNubs.js';
import { structureTurrets } from '../art/turretLayout.js';
import { structureTurretMuzzle, structureTurretRadius } from '../../../core/combat/muzzle.js';
import { STRUCTURE_B_SHAPES, getStructureKind, structureFootprintHalf, type StructureKindId } from '../../../shared-types/structureKinds.js';
import type { StructureRenderState } from '../../../core/contracts/IRenderer.js';
import type { Pts } from './structureStyleKit.js';

const KINDS = Object.keys(DEFENCE_PARTS) as StructureKindId[];
const AMMO: readonly StructureKindId[] = ['missile_turret', 'autocannon_turret', 'dp_mount_5in', 'mine_layer', 'coastal_barbette_16in'];
const TOL = 1;

function plan(kind: StructureKindId, powered = true) {
  return buildStructureVisual(kind, { accent: getStructureKind(kind).color, style: 'c', seed: 3, built: true, powered, livery: true });
}

const inBox = (b: PartBox, x: number, y: number, m = TOL): boolean => x >= b.x0 - m && x <= b.x1 + m && y >= b.y0 - m && y <= b.y1 + m;
const onParts = (boxes: readonly PartBox[], x: number, y: number): boolean => boxes.some((b) => inBox(b, x, y));
const centre = (pts: Pts): readonly [number, number] => {
  let x = 0, y = 0;
  for (const [px, py] of pts) { x += px; y += py; }
  return [x / pts.length, y / pts.length];
};

describe.each(KINDS)('%s B-part art', (kind) => {
  const boxes = partBoxesPx(kind);

  it('is drawn through withCoreParts: live footprint plan, core scaled by coreScale', () => {
    expect(boxes.length).toBe(DEFENCE_PARTS[kind as keyof typeof DEFENCE_PARTS].count);
    const vis = plan(kind);
    const half = structureFootprintHalf(kind);
    expect(vis.footprint.w).toBeCloseTo(2 * half.hw, 6);
    expect(vis.footprint.h).toBeCloseTo(2 * half.hh, 6);
    expect(structureArtCoreScale(kind)).toBe(STRUCTURE_B_SHAPES[kind]!.coreScale);
  });

  it('draws something in every extra part', () => {
    const polys = plan(kind).polys!;
    for (let i = 1; i < boxes.length; i++) {
      const b = boxes[i]!;
      expect(polys.some((p) => { const [x, y] = centre(p.pts); return inBox(b, x, y, 0); }), `part ${i}`).toBe(true);
    }
  });

  it('draws nothing off its parts (powered and unpowered)', () => {
    for (const powered of [true, false]) {
      const vis = plan(kind, powered);
      for (const p of vis.polys!) for (const [x, y] of p.pts) expect(onParts(boxes, x, y), `${powered} ${x},${y}`).toBe(true);
      for (const l of vis.lights) expect(onParts(boxes, l.x, l.y), `light ${l.x},${l.y}`).toBe(true);
      for (const s of vis.sigils ?? []) expect(onParts(boxes, s.x, s.y), `sigil ${s.x},${s.y}`).toBe(true);
    }
  });
});

describe('ammo gauges show the real magazine (ammoFill)', () => {
  const row = (ammoFill: number | undefined, built = true): StructureRenderState => ({ built, ammoFill } as unknown as StructureRenderState);

  it('every ammo kind has a gauge in its own part, and a live body hook', () => {
    for (const kind of AMMO) {
      expect(hasBodyStatus(kind), kind).toBe(true);
      if (kind === 'autocannon_turret') continue;
      const g = ammoGauge(kind)!;
      expect(g, kind).not.toBeNull();
      const b = g.box;
      for (let j = 0; j < g.n; j++) {
        const x = g.segs[4 * j]!, y = g.segs[4 * j + 1]!, w = g.segs[4 * j + 2]!, h = g.segs[4 * j + 3]!;
        expect(inBox(b, x, y, 0) && inBox(b, x + w, y + h, 1e-6), `${kind} seg ${j}`).toBe(true);
      }
    }
  });

  it('lights segments in proportion to ammoFill, none when empty or unbuilt', () => {
    for (const kind of AMMO) {
      const n = kind === 'autocannon_turret' ? RING_SEGS : ammoGauge(kind)!.n;
      expect(ammoCode(kind, row(undefined)), kind).toBe(0);
      expect(ammoCode(kind, row(1, false)), kind).toBe(0);
      expect(ammoCode(kind, row(1)), kind).toBe(n);
      expect(ammoCode(kind, row(0.01)), kind).toBe(1);
      expect(ammoCode(kind, row(0.5)), kind).toBe(Math.round(n / 2));
    }
  });

  it('the mine layer packs its lamps and its ammo gauge into one body code', () => {
    const st = { built: true, ammoFill: 1, minesOut: 2 } as unknown as StructureRenderState;
    expect(bodyStatusCode('mine_layer', st)).toBe(2 + 7 * ammoGauge('mine_layer')!.n);
  });

  it('the overlay draws the lit segments inside the gauge parts', () => {
    for (const kind of AMMO) {
      const g = new GraphicsContext();
      drawAmmo(g, 2, kind);
      const b = g.bounds, parts = partBoxesPx(kind);
      expect(b.maxX > b.minX, kind).toBe(true);
      expect(onParts(parts, b.minX, b.minY) && onParts(parts, b.maxX, b.maxY), kind).toBe(true);
    }
  });
});

describe('the gun and lock follow the scaled core', () => {
  it('a live small gun body scales with the core; the muzzle does not move', () => {
    for (const kind of ['laser_bolt_turret', 'autocannon_turret'] as const) {
      const s = structureArtCoreScale(kind), R = structureTurretRadius(kind);
      const t = structureTurrets(kind)[0]!;
      expect(t.cap, kind).toBeCloseTo(R * 0.66 * s, 6);
      expect(t.muzzle, kind).toBe(structureTurretMuzzle(kind, t.mount.weaponId));
    }
  });

  it('the lock has three emitter lenses, one on each emitter part', () => {
    const lenses = lockEmitterLenses();
    expect(lenses).toHaveLength(3);
    const boxes = partBoxesPx('territory_lock');
    DEFENCE_PARTS.territory_lock.emitters.forEach((i, k) => {
      const [x, y, r] = lenses[k]!;
      expect(inBox(boxes[i]!, x - r, y - r, 0) && inBox(boxes[i]!, x + r, y + r, 0)).toBe(true);
    });
  });
});
