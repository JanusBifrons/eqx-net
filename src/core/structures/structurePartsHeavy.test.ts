/**
 * Structure shapes S4: the heavy industry + mining family's option-B parts
 * (all from fp11.json; the assembly plant, ore complex and deep core rig at
 * 0.96), live, so their footprint box is the symmetric bbox of the parts,
 * the assembly output bay zone and the house-look outline.
 */
import { describe, it, expect } from 'vitest';
import { STRUCTURE_PARTS_STYLE, structureHalfExtents, structureOutline, structureParts } from '../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES, STRUCTURE_B_SHAPES_LIVE, structureBParts } from '../../shared-types/structureKinds/outline.js';
import { convexParts } from '../geometry/shipHullDecomp.js';
import { structureFootprintParts, structureShapeParts } from './structureHitParts.js';

type P = { readonly x: number; readonly y: number };

/** The family's footprint half extents (game units). */
const HALF: Record<string, { hw: number; hh: number }> = {
  miner: { hw: 264, hh: 169 },
  reclaimer: { hw: 247, hh: 152 },
  assembly_plant: { hw: 479, hh: 459 },
  ore_processing_complex: { hw: 420, hh: 459 },
  deep_core_rig: { hw: 499, hh: 459 },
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

  it("the big three's core is today's outline at its fp11 size x 0.96", () => {
    for (const [kind, s] of [['assembly_plant', 0.622], ['ore_processing_complex', 0.667], ['deep_core_rig', 0.735]] as const) {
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

  it('the assembly output bay is a zone: not solid (no part reaches right of the core), but inside the footprint', () => {
    const parts = structureParts('assembly_plant');
    const rightmost = Math.max(...parts.flat().map((p) => p.x));
    expect(rightmost).toBeCloseTo(450 * 0.622, 6); // the hall's right edge; the bay lies right of it
    const pad = STRUCTURE_B_SHAPES.assembly_plant!.zones![0]!;
    for (const [x, y] of pad) {
      expect(x).toBeGreaterThanOrEqual(rightmost - 1e-6);
      expect(Math.abs(x)).toBeLessThanOrEqual(HALF.assembly_plant!.hw);
      expect(Math.abs(y)).toBeLessThanOrEqual(HALF.assembly_plant!.hh);
    }
  });

  it('the miner and reclaimer are their S4 shapes at 0.89: core and parts alike', () => {
    for (const [kind, s] of [['miner', 0.88], ['reclaimer', 0.874]] as const) {
      expect(STRUCTURE_B_SHAPES[kind]!.coreScale, kind).toBe(s);
      const outline = structureOutline(kind, STRUCTURE_PARTS_STYLE);
      const core = structureParts(kind)[0]!;
      for (let i = 0; i < core.length; i++) expect(core[i]!.x, kind).toBeCloseTo(outline[i]!.x * s, 6);
    }
  });

  it('every part keeps the 150 u deck margin: hex kinds 500 from each hex edge, small kinds inside their slot rhombus', () => {
    // Pointy-top deck hex, inradius 650, edges at 0 and +-60 degrees.
    const hexReach = (p: P): number => Math.max(Math.abs(p.x), Math.abs(p.x) / 2 + Math.abs(p.y) * Math.sqrt(3) / 2);
    // A small slot: the rhombus with diagonals 1300 (local x) x 750; edge distance.
    const slotEdge = (p: P): number => (1 - Math.abs(p.x) / 650 - Math.abs(p.y) / 375) * 325;
    for (const kind of ['assembly_plant', 'ore_processing_complex', 'deep_core_rig']) {
      const pts = [...structureParts(kind).flat(), ...(STRUCTURE_B_SHAPES[kind as 'assembly_plant']!.zones ?? []).flat().map(([x, y]) => ({ x, y }))];
      for (const p of pts) expect(hexReach(p), `${kind} ${p.x},${p.y}`).toBeLessThanOrEqual(500 + 1e-6);
    }
    for (const kind of ['miner', 'reclaimer']) {
      for (const p of structureParts(kind).flat()) expect(slotEdge(p), `${kind} ${p.x},${p.y}`).toBeGreaterThanOrEqual(150);
    }
  });
});
