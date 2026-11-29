/**
 * Structure shapes S4: the heavy industry + mining family's option-B parts
 * (miner and reclaimer from fp11.json; assembly plant, ore complex and deep
 * core rig from the span11.json one-hex designs), live, so their footprint
 * box is the symmetric bbox of the parts (and the assembly output pad zone).
 */
import { describe, it, expect } from 'vitest';
import { STRUCTURE_PARTS_STYLE, structureHalfExtents, structureOutline, structureParts } from '../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES, STRUCTURE_B_SHAPES_LIVE, structureBParts } from '../../shared-types/structureKinds/outline.js';
import { convexParts } from '../geometry/shipHullDecomp.js';
import { structureFootprintParts, structureShapeParts } from './structureHitParts.js';

type P = { readonly x: number; readonly y: number };

/** The family's footprint half extents (game units). */
const HALF: Record<string, { hw: number; hh: number }> = {
  miner: { hw: 297, hh: 190 },
  reclaimer: { hw: 278, hh: 171 },
  assembly_plant: { hw: 450, hh: 504 },
  ore_processing_complex: { hw: 420, hh: 515 },
  deep_core_rig: { hw: 472, hh: 525 },
};
const FAMILY = Object.keys(HALF);

function isConvexCcw(poly: readonly P[]): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!, c = poly[(i + 2) % poly.length]!;
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) < -1e-9) return false;
  }
  return true;
}

describe('structure shapes S4: heavy industry + mining parts', () => {
  it('is live: structureParts returns the B parts', () => {
    for (const kind of FAMILY) {
      expect((STRUCTURE_B_SHAPES_LIVE as ReadonlySet<string>).has(kind), kind).toBe(true);
      expect(structureParts(kind), kind).toEqual(structureBParts(kind));
    }
  });

  it('every part is convex and CCW, and convexParts accepts it', () => {
    for (const kind of FAMILY) {
      const parts = structureParts(kind);
      expect(parts.length, kind).toBeGreaterThan(1);
      for (const part of parts) {
        expect(isConvexCcw(part), kind).toBe(true);
        expect(convexParts(part.map((p) => ({ x: p.x, y: p.y }))), kind).not.toBeNull();
      }
      expect(structureShapeParts(kind).length, kind).toBe(parts.length);
    }
  });

  it("the big six keep today's core; the rig's derrick is today's rig at 0.85", () => {
    for (const [kind, s] of [['assembly_plant', 1], ['ore_processing_complex', 1], ['deep_core_rig', 0.85]] as const) {
      const outline = structureOutline(kind, STRUCTURE_PARTS_STYLE);
      const core = structureParts(kind)[0]!;
      expect(core.length, kind).toBe(outline.length);
      for (let i = 0; i < core.length; i++) {
        expect(core[i]!.x, kind).toBeCloseTo(outline[i]!.x * s, 6);
        expect(core[i]!.y, kind).toBeCloseTo(outline[i]!.y * s, 6);
      }
    }
  });

  it('the footprint is the symmetric bbox of the parts (and zones), turned by a quarter turn', () => {
    for (const kind of FAMILY) {
      expect(structureHalfExtents(kind, 0), kind).toEqual(HALF[kind]);
      expect(structureHalfExtents(kind, 90), kind).toEqual({ hw: HALF[kind]!.hh, hh: HALF[kind]!.hw });
      const box = structureFootprintParts(kind)[0]!;
      expect(Math.max(...box.map((p) => Math.abs(p.x))), kind).toBe(HALF[kind]!.hw);
      expect(Math.max(...box.map((p) => Math.abs(p.y))), kind).toBe(HALF[kind]!.hh);
    }
  });

  it('the assembly output pad is a zone: not solid (no part reaches below the core), but inside the footprint', () => {
    const parts = structureParts('assembly_plant');
    const lowest = Math.min(...parts.flat().map((p) => p.y));
    expect(lowest).toBe(-320); // the hall's bottom edge (game Y up); the pad lies below it
    const pad = STRUCTURE_B_SHAPES.assembly_plant!.zones![0]!;
    for (const [x, y] of pad) {
      expect(Math.abs(x)).toBeLessThanOrEqual(HALF.assembly_plant!.hw);
      expect(Math.abs(y)).toBeLessThanOrEqual(HALF.assembly_plant!.hh);
    }
  });
});
