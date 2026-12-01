/**
 * Structure shapes A-freight: the freight dock's option-B art, drawn through
 * the one parts seam (`withCoreParts`). Locks: the art spans the parts' bbox,
 * the island is the scaled core art on the core part, tubs / rings / crane
 * bases sit on their parts, everything drawn stays inside the footprint, and
 * the apron paint is the data's apron hex with its lamps inside it.
 */
import { describe, expect, it } from 'vitest';
import { getStructureKind, structureFootprintHalf, structureParts } from '../../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES_LIVE, structureBApron, structureBCranes } from '../../../shared-types/structureKinds/outline.js';
import { buildStructureVisual } from './structureVisuals.js';
import { APRON_BAND, APRON_RIM, apronPx, deckZoneContext, deckZoneOf } from './structureDeckZones.js';
import { CRANE_SEAT_HALF, RING_OUT, RING_SEGS, dockPartsOf } from './structureStyleC.transport.dockB.js';
import { partBoxesPx, structureArtCoreScale } from './structurePartsArt.js';
import { insidePoly, polyBounds, type Pts } from './structureStyleKit.js';

const KIND = 'freight_dock';
const plan = (livery = false): ReturnType<typeof buildStructureVisual> =>
  buildStructureVisual(KIND, { accent: getStructureKind(KIND).color, seed: 3, omitSpans: true, style: 'c', livery });

describe('freight dock B art', () => {
  const boxes = partBoxesPx(KIND);
  const parts = dockPartsOf(KIND, boxes);
  const core = boxes[0]!;

  it('is live, and the roles are read from the parts: 3 tubs with rings, one crane base on the centre pivot (D1)', () => {
    expect(STRUCTURE_B_SHAPES_LIVE.has(KIND)).toBe(true);
    expect(structureArtCoreScale(KIND)).toBe(0.5);
    expect(parts.tubs).toHaveLength(3);
    expect(parts.craneBases).toHaveLength(1);
    const seat = parts.craneBases[0]!;
    expect([seat.x + 0, seat.y + 0, seat.hw, seat.hh]).toEqual([0, 0, CRANE_SEAT_HALF, CRANE_SEAT_HALF]);
    // The seat sits on the island.
    expect(core.x0 <= -CRANE_SEAT_HALF && core.x1 >= CRANE_SEAT_HALF && core.y0 <= -CRANE_SEAT_HALF && core.y1 >= CRANE_SEAT_HALF).toBe(true);
    expect(parts.other).toHaveLength(0);
    const pivots = structureBCranes(KIND).map((p) => [p.x, -p.y]);
    for (const cb of parts.craneBases) expect(pivots.some(([x, y]) => Math.abs(x! - cb.x) < 1e-6 && Math.abs(y! - cb.y) < 1e-6)).toBe(true);
    for (const t of parts.tubs) {
      const hasBox = (r: number): boolean => boxes.slice(1).some((b) => Math.abs(b.x0 - (t.x - r)) <= 1 && Math.abs(b.x1 - (t.x + r)) <= 1
        && Math.abs(b.y0 - (t.y - r)) <= 1 && Math.abs(b.y1 - (t.y + r)) <= 1 && Math.min(b.x1 - b.x0, b.y1 - b.y0) / 2 === r);
      expect(hasBox(t.r)).toBe(true);
      expect(hasBox(t.ringR)).toBe(true);
      expect(t.ringR).toBeGreaterThan(t.r);
      // The tub stands clear of the island.
      expect(t.y - t.ringR > core.y1 || t.y + t.ringR < core.y0).toBe(true);
    }
  });

  it('spans the live footprint and every polygon, lamp and band stays inside it', () => {
    const p = plan(true);
    const { hw, hh } = structureFootprintHalf(KIND);
    expect(p.footprint).toEqual({ w: 2 * hw, h: 2 * hh });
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
    const corePts: Pts = structureParts(KIND)[0]!.map((pt) => [pt.x, -pt.y] as const);
    for (const s of p.sigils!) expect(insidePoly(corePts, s.x, s.y)).toBe(true);
  });

  it('draws the plinth and tubs under the island, the crane bases over it', () => {
    const polys = plan().polys!;
    const at = (pred: (q: (typeof polys)[number]) => boolean): number => polys.findIndex(pred);
    const tankIdx = parts.tubs.map((t) => at((q) => q.lift === 26 && q.pts.length === 8
      && Math.abs(polyBounds(q.pts).x + polyBounds(q.pts).w / 2 - t.x) < 1e-6 && Math.abs(polyBounds(q.pts).y + polyBounds(q.pts).h / 2 - t.y) < 1e-6));
    parts.tubs.forEach((t, i) => {
      expect(tankIdx[i]).toBeGreaterThanOrEqual(0);
      for (const [x, y] of polys[tankIdx[i]!]!.pts) expect(Math.hypot(x - t.x, y - t.y)).toBeCloseTo(t.r, 6);
      const segs = polys.filter((q) => q.lift === 3 && q.pts.length === 4
        && q.pts.every(([x, y]) => Math.hypot(x - t.x, y - t.y) <= t.ringR * RING_OUT + 1e-6 && Math.hypot(x - t.x, y - t.y) >= t.r));
      expect(segs.length).toBe(RING_SEGS);
    });
    const baseIdx = parts.craneBases.map((b) => at((q) => q.lift === 40 && Math.abs(polyBounds(q.pts).x - (b.x - b.hw)) < 1e-6
      && Math.abs(polyBounds(q.pts).w - 2 * b.hw) < 1e-6 && Math.abs(polyBounds(q.pts).h - 2 * b.hh) < 1e-6));
    for (const i of baseIdx) expect(i).toBeGreaterThanOrEqual(0);
    // Island art (anything inside the core box that is not a tub or base) sits between.
    expect(Math.max(...tankIdx)).toBeLessThan(Math.min(...baseIdx));
  });

  it('the apron is deck paint: the data\'s hex, hazard band inside, rim just outside', () => {
    expect(deckZoneOf(KIND)).toBe('apron');
    const apron = structureBApron(KIND)!.map((p) => [p.x, -p.y] as const);
    expect(apronPx(KIND)).toEqual(apron);
    const rin = Math.hypot(apron[0]![0], apron[0]![1]) * Math.cos(Math.PI / 6);
    expect(APRON_BAND).toBeLessThan(rin / 4); // a border band, not a second pad
    for (const [x, y] of apron) expect(insidePoly(apron, x * (1 - APRON_BAND / rin), y * (1 - APRON_BAND / rin))).toBe(true);
    const ctx = deckZoneContext(KIND)!;
    expect(ctx).not.toBeNull();
    const b = ctx.bounds;
    const R = Math.max(...apron.map(([x, y]) => Math.hypot(x, y)));
    const Rrim = R * (rin + APRON_RIM) / rin; // the rim's outer miter corner
    expect(b.maxX).toBeLessThanOrEqual(Rrim + 1);
    expect(b.maxY).toBeGreaterThanOrEqual(Rrim - 1);
    expect(b.minY).toBeGreaterThanOrEqual(-Rrim - 1);
  });
});
