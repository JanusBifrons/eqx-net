/**
 * Structure shapes A-freight: the freight dock's option-B art. Locks: not
 * live ⇒ today's art and no apron; forced live ⇒ the art spans the parts'
 * bbox, the island is the core part, tubs / rings / crane bases sit on their
 * parts, everything drawn stays inside the footprint, and the apron paint is
 * the data's apron hex with its lamps inside it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getStructureKind } from '../../../shared-types/structureKinds/lookup.js';
import type * as Outline from '../../../shared-types/structureKinds/outline.js';
import { structureBApron, structureBCranes, structureBParts } from '../../../shared-types/structureKinds/outline.js';
import { bShapeArt } from './structureBShapeArt.js';
import { buildStructureVisual } from './structureVisuals.js';
import { APRON_LAMP_INSET, deckZoneContext, deckZoneOf } from './structureDeckZones.js';
import { RING_OUT, RING_SEGS } from './structureStyleC.transport.dockB.js';
import { insidePoly, polyBounds, type Pts } from './structureStyleKit.js';

const live = vi.hoisted(() => ({ on: false }));
vi.mock('../../../shared-types/structureKinds/outline.js', async (orig) => {
  const m = await orig<typeof Outline>();
  return { ...m, STRUCTURE_B_SHAPES_LIVE: { has: (k: string) => live.on && k === 'freight_dock' } };
});

const KIND = 'freight_dock';
const plan = (livery = false): ReturnType<typeof buildStructureVisual> =>
  buildStructureVisual(KIND, { accent: getStructureKind(KIND).color, seed: 3, omitSpans: true, style: 'c', livery });

function bboxOf(pts: Pts): { x0: number; y0: number; x1: number; y1: number } {
  const b = polyBounds(pts);
  return { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h };
}

describe('freight dock B art: not live', () => {
  beforeEach(() => { live.on = false; });
  it('keeps today\'s art: catalogue footprint, nothing past it, no apron paint', () => {
    const p = plan();
    expect(p.footprint).toEqual(getStructureKind(KIND).footprint);
    const { w, h } = p.footprint;
    for (const q of p.polys!) for (const [x, y] of q.pts) {
      expect(Math.abs(x)).toBeLessThanOrEqual(w / 2 + 1e-6);
      expect(Math.abs(y)).toBeLessThanOrEqual(h / 2 + 1e-6);
    }
    expect(deckZoneOf(KIND)).toBeNull();
  });
});

describe('freight dock B art: forced live', () => {
  beforeEach(() => { live.on = true; });
  const art = bShapeArt(KIND)!;
  const parts = structureBParts(KIND)!;

  it('the geometry is read from the parts: island, 3 tubs with rings, 2 crane bases on the pivots', () => {
    expect(art.core).toEqual(parts[0]!.map((p) => [p.x, -p.y]));
    expect(art.tubs).toHaveLength(3);
    expect(art.craneBases).toHaveLength(2);
    expect(art.other).toHaveLength(0);
    const pivots = structureBCranes(KIND).map((p) => [p.x, -p.y]);
    for (const cb of art.craneBases) expect(pivots.some(([x, y]) => Math.abs(x! - cb.x) < 1e-6 && Math.abs(y! - cb.y) < 1e-6)).toBe(true);
    // Each tank and ring is the inscribed circle of one of the part boxes
    // (its shorter half side; the boxes are square to within 1 u).
    const boxes = parts.slice(1).map((q) => bboxOf(q.map((p) => [p.x, -p.y] as const)));
    for (const t of art.tubs) {
      const hasBox = (r: number): boolean => boxes.some((b) => Math.abs(b.x0 - (t.x - r)) <= 1 && Math.abs(b.x1 - (t.x + r)) <= 1 && Math.abs(b.y0 - (t.y - r)) <= 1 && Math.abs(b.y1 - (t.y + r)) <= 1
        && Math.min(b.x1 - b.x0, b.y1 - b.y0) / 2 === r);
      expect(hasBox(t.r)).toBe(true);
      expect(hasBox(t.ringR)).toBe(true);
      expect(t.ringR).toBeGreaterThan(t.r);
    }
  });

  it('the art spans the parts\' symmetric bbox and every polygon stays inside it', () => {
    const p = plan(true);
    let hw = 0, hh = 0;
    for (const q of parts) for (const pt of q) { hw = Math.max(hw, Math.abs(pt.x)); hh = Math.max(hh, Math.abs(pt.y)); }
    expect(p.footprint).toEqual({ w: 2 * hw, h: 2 * hh });
    expect(p.footprint.w).toBeGreaterThan(0);
    for (const q of p.polys!) for (const [x, y] of q.pts) {
      expect(Math.abs(x)).toBeLessThanOrEqual(hw + 1e-6);
      expect(Math.abs(y)).toBeLessThanOrEqual(hh + 1e-6);
    }
    for (const l of p.lights) {
      expect(Math.abs(l.x)).toBeLessThanOrEqual(hw);
      expect(Math.abs(l.y)).toBeLessThanOrEqual(hh);
    }
    for (const b of p.bands!) for (const [x, y] of b.pts ?? []) {
      expect(Math.abs(x)).toBeLessThanOrEqual(hw);
      expect(Math.abs(y)).toBeLessThanOrEqual(hh);
    }
    for (const s of p.sigils!) expect(insidePoly(art.core, s.x, s.y)).toBe(true);
  });

  it('draws the island on the core part, a tank on each tub, the ring inside its box, a base on each crane box', () => {
    const polys = plan().polys!;
    const close = (a: Pts, b: Pts): boolean => a.length === b.length && a.every(([x, y], i) => Math.abs(x - b[i]![0]) < 1e-6 && Math.abs(y - b[i]![1]) < 1e-6);
    expect(polys.some((q) => close(q.pts, art.core))).toBe(true);
    // Island art stays inside the core part's bbox.
    const cb = bboxOf(art.core);
    for (const t of art.tubs) {
      const tank = polys.find((q) => q.lift === 26 && q.pts.length === 8 && Math.abs(polyBounds(q.pts).x + polyBounds(q.pts).w / 2 - t.x) < 1e-6
        && Math.abs(polyBounds(q.pts).y + polyBounds(q.pts).h / 2 - t.y) < 1e-6);
      expect(tank).toBeDefined();
      for (const [x, y] of tank!.pts) expect(Math.hypot(x - t.x, y - t.y)).toBeCloseTo(t.r, 6);
      // The tub stands clear of the island.
      expect(t.y - t.ringR > cb.y1 || t.y + t.ringR < cb.y0).toBe(true);
    }
    // Every tub's gauge ring: RING_SEGS segments inside its ring box.
    for (const t of art.tubs) {
      const segs = polys.filter((q) => q.lift === 3 && q.pts.length === 4
        && q.pts.every(([x, y]) => Math.hypot(x - t.x, y - t.y) <= t.ringR * RING_OUT + 1e-6 && Math.hypot(x - t.x, y - t.y) >= t.r));
      expect(segs.length).toBe(RING_SEGS);
    }
    for (const b of art.craneBases) {
      const base = polys.find((q) => q.lift === 40 && Math.abs(polyBounds(q.pts).x - (b.x - b.hw)) < 1e-6 && Math.abs(polyBounds(q.pts).w - 2 * b.hw) < 1e-6
        && Math.abs(polyBounds(q.pts).h - 2 * b.hh) < 1e-6);
      expect(base).toBeDefined();
    }
  });

  it('the apron is deck paint: the data\'s hex, lamps inside it', () => {
    expect(deckZoneOf(KIND)).toBe('apron');
    const apron = structureBApron(KIND)!.map((p) => [p.x, -p.y] as const);
    expect(art.apron).toEqual(apron);
    for (const [x, y] of apron) expect(insidePoly(apron, x * APRON_LAMP_INSET, y * APRON_LAMP_INSET)).toBe(true);
    const ctx = deckZoneContext(KIND)!;
    expect(ctx).not.toBeNull();
    const b = ctx.bounds;
    const R = Math.max(...apron.map(([x, y]) => Math.hypot(x, y)));
    expect(b.maxX).toBeLessThanOrEqual(R + 20);
    expect(b.minY).toBeGreaterThanOrEqual(-R - 20);
  });
});
