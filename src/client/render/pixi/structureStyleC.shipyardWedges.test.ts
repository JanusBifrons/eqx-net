/**
 * The Shipyard's round-9 corner wedges in style C: their geometry is read
 * from `structureParts('shipyard')`, the art stands on them, and nothing is
 * drawn outside the footprint (the parts' bbox, 960 × 1008).
 */
import { describe, it, expect } from 'vitest';
import { buildStructureVisual } from './structureVisuals.js';
import { SHIPYARD_BAR_CELLS, SHIPYARD_BEACON, shipyardBayBars, shipyardWedges } from './structureStyleC.shipyardWedges.js';
import { artFramesPx, insidePoly, polyEdgeDist, type Pts } from './structureStyleKit.js';
import { getStructureKind, structureFootprintHalf, structureParts } from '../../../shared-types/structureKinds.js';
import { SHIPYARD_BAY_COUNT } from '../../../core/articulation/rigs/heavyIndustry.js';

const plan = (live = true) => buildStructureVisual('shipyard', { accent: 0x66ccaa, style: 'c', livery: true, powered: live });
const inside = (pts: Pts, x: number, y: number) => polyEdgeDist(pts, x, y) > -0.5;

describe('shipyard wedges (style C)', () => {
  it('are the two parts past the yard box, exactly as structureParts has them (Pixi y flipped)', () => {
    const hh = getStructureKind('shipyard').footprint.h / 2;
    const past = structureParts('shipyard').filter((p) => p.some((q) => Math.abs(q.y) > hh));
    const w = shipyardWedges();
    expect(past.length).toBe(2);
    expect(w.map((x) => x.pts)).toEqual(past.map((p) => p.map((q) => [q.x, -q.y])));
    // Parts store at game +y (Pixi -y), control room at game -y (Pixi +y).
    expect(w.map((x) => x.side).sort()).toEqual([-1, 1]);
  });

  it('plans the bake over the whole footprint (the parts bbox)', () => {
    const { hw, hh } = structureFootprintHalf('shipyard');
    expect(plan().footprint).toEqual({ w: 2 * hw, h: 2 * hh });
    expect(hh).toBeGreaterThan(getStructureKind('shipyard').footprint.h / 2);
  });

  it('draws a deck plate on each wedge, art on it, and nothing outside the footprint or the parts', () => {
    const v = plan();
    const { hw, hh } = structureFootprintHalf('shipyard');
    const frames = artFramesPx('shipyard', 'c');
    for (const p of v.polys!) {
      for (const [x, y] of p.pts) {
        expect(Math.abs(x), `${x},${y}`).toBeLessThanOrEqual(hw + 0.5);
        expect(Math.abs(y), `${x},${y}`).toBeLessThanOrEqual(hh + 0.5);
      }
      expect(frames.some((f) => p.pts.every(([x, y]) => inside(f, x, y)))).toBe(true);
    }
    for (const w of shipyardWedges()) {
      expect(v.polys!.some((p) => p.pts === w.pts || JSON.stringify(p.pts) === JSON.stringify(w.pts))).toBe(true);
      const on = v.polys!.filter((p) => p.pts.every(([x, y]) => inside(w.pts, x, y)));
      expect(on.length).toBeGreaterThan(10);
      // Livery: an owner band on each wedge.
      expect(v.bands!.some((b) => b.pts!.every(([x, y]) => inside(w.pts, x, y)))).toBe(true);
    }
    for (const l of v.lights) expect(Math.abs(l.y)).toBeLessThanOrEqual(hh);
  });

  it('the control room carries one bay bar per bay, each a gauge of glass cells, and a cyan beacon', () => {
    const room = shipyardWedges().find((w) => w.side > 0)!;
    const bars = shipyardBayBars(room);
    expect(bars.length).toBe(SHIPYARD_BAY_COUNT);
    for (const [x, y, bw, bh] of bars) {
      for (const [px, py] of [[x, y], [x + bw, y], [x, y + bh], [x + bw, y + bh]] as const) expect(insidePoly(room.pts, px, py)).toBe(true);
    }
    const v = plan();
    const cells = v.polys!.filter((p) => p.mat === 'glow' && p.pts.every(([px, py]) => inside(room.pts, px, py)));
    expect(cells.length).toBe(SHIPYARD_BAY_COUNT * SHIPYARD_BAR_CELLS);
    expect(v.lights.some((l) => l.color === SHIPYARD_BEACON && insidePoly(room.pts, l.x, l.y))).toBe(true);
    // Unpowered: no lamps at all.
    expect(plan(false).lights).toEqual([]);
  });
});
