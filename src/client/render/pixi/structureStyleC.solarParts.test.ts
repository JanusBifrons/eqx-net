/**
 * The Solar's option-B parts in style C (structure shapes A-solar): the
 * wings, inverter and gauge are read from `structureParts('solar')`, the art
 * stands on them, the array is scaled into the core part, and nothing is
 * drawn outside the footprint (the parts' bbox, 1040 × 916).
 */
import { describe, it, expect } from 'vitest';
import { buildStructureVisual } from './structureVisuals.js';
import { SOLAR_GAUGE_CELLS, SOLAR_GAUGE_LIT, SOLAR_GAUGE_LIT_CELLS, SOLAR_WING_CELL, solarParts } from './structureStyleC.solarParts.js';
import { artFramesPx, polyEdgeDist, type Pts } from './structureStyleKit.js';
import { STRUCTURE_B_SHAPES, structureFootprintHalf } from '../../../shared-types/structureKinds.js';

const plan = (live = true) => buildStructureVisual('solar', { accent: 0x66ccaa, style: 'c', livery: true, powered: live });
const inside = (pts: Pts, x: number, y: number) => polyEdgeDist(pts, x, y) > -0.5;
type Box = { x: number; y: number; w: number; h: number };
const inBox = (b: Box, x: number, y: number) => x >= b.x - 0.5 && x <= b.x + b.w + 0.5 && y >= b.y - 0.5 && y <= b.y + b.h + 0.5;
const allIn = (b: Box, pts: Pts) => pts.every(([x, y]) => inBox(b, x, y));

describe('solar parts (style C)', () => {
  it('are the board boxes past the core, read from structureParts (Pixi y flipped)', () => {
    const boxes = STRUCTURE_B_SHAPES.solar!.boxes;
    const p = solarParts();
    const asBox = ([x0, y0, x1, y1]: readonly number[]) => ({ x: x0!, y: y0!, w: x1! - x0!, h: y1! - y0! });
    // Board boxes are Y-down, as Pixi: wings ±x, inverter below, gauge above.
    expect([...p.wings].sort((a, b) => a.x - b.x)).toEqual([asBox(boxes[0]!), asBox(boxes[1]!)]);
    expect(p.inverter).toEqual(asBox(boxes[2]!));
    expect(p.gauge).toEqual(asBox(boxes[3]!));
  });

  it('plans the bake over the whole footprint (1040 × 916)', () => {
    const { hw, hh } = structureFootprintHalf('solar');
    expect({ hw, hh }).toEqual({ hw: 520, hh: 458 });
    expect(plan().footprint).toEqual({ w: 1040, h: 916 });
  });

  it('draws nothing outside the footprint or the parts; every lamp sits on a part', () => {
    const v = plan();
    const frames = artFramesPx('solar', 'c');
    for (const p of v.polys!) {
      for (const [x, y] of p.pts) {
        expect(Math.abs(x), `${x},${y}`).toBeLessThanOrEqual(520.5);
        expect(Math.abs(y), `${x},${y}`).toBeLessThanOrEqual(458.5);
      }
      expect(frames.some((f) => p.pts.every(([x, y]) => inside(f, x, y)))).toBe(true);
    }
    for (const l of v.lights) expect(frames.some((f) => inside(f, l.x, l.y)), `${l.x},${l.y}`).toBe(true);
  });

  it('puts the art on each part: wing cells, the inverter port, the gauge cells', () => {
    const v = plan();
    const p = solarParts();
    for (const w of p.wings) {
      const on = v.polys!.filter((q) => allIn(w, q.pts));
      expect(on.filter((q) => q.color === SOLAR_WING_CELL).length).toBe(16);
    }
    expect(v.polys!.filter((q) => q.mat === 'glow' && allIn(p.inverter, q.pts)).length).toBe(1);
    const cells = v.polys!.filter((q) => q.mat === 'glow' && allIn(p.gauge, q.pts));
    expect(cells.length).toBe(SOLAR_GAUGE_CELLS);
    expect(cells.filter((q) => q.color === SOLAR_GAUGE_LIT).length).toBe(SOLAR_GAUGE_LIT_CELLS);
    // Unpowered: the gauge goes dark and there are no lamps.
    const dark = plan(false);
    expect(dark.polys!.filter((q) => q.mat === 'glow' && allIn(p.gauge, q.pts) && q.color === SOLAR_GAUGE_LIT).length).toBe(0);
    expect(dark.lights).toEqual([]);
  });

  it('scales the array into the core part', () => {
    const core = STRUCTURE_B_SHAPES.solar!.coreScale;
    const v = plan();
    const coreBox = { x: -350 * core, y: -150 * core, w: 700 * core, h: 300 * core };
    const p = solarParts();
    const onCore = v.polys!.filter((q) => allIn(coreBox, q.pts));
    expect(onCore.length).toBeGreaterThan(20);
    for (const q of v.polys!) {
      const onPart = [...p.wings, p.inverter, p.gauge].some((b) => allIn(b, q.pts));
      expect(onPart || allIn(coreBox, q.pts), JSON.stringify(q.pts[0])).toBe(true);
    }
  });
});
