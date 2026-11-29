/**
 * Structure shapes S2a: the power family's option-B parts (fp11.json). Inert
 * until a kind joins `STRUCTURE_B_SHAPES_LIVE` (S2b), so these checks read the
 * B table directly (`structureBParts`).
 */
import { describe, it, expect } from 'vitest';
import { STRUCTURE_PARTS_STYLE, structureOutline, structureParts } from '../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES_LIVE, structureBParts } from '../../shared-types/structureKinds/outline.js';
import { convexParts } from '../geometry/shipHullDecomp.js';

type P = { readonly x: number; readonly y: number };

/** fp11.json `box` per kind, `[x0, y0, x1, y1]`, Y DOWN as written there. */
const FP11_BOX: Record<string, readonly [number, number, number, number]> = {
  reactor: [-512, -287, 519, 430],
  battery_bank: [-498, -498, 498, 498],
  solar: [-500, -440, 500, 440],
  battery: [-317, -138, 317, 138],
  connector: [-285, -190, 285, 119],
};
const POWER = Object.keys(FP11_BOX);
/** A-power: the hex kinds are fp11 scaled uniformly to keep their parts within
 *  500 u of the centre on the deck hex (inradius 650, 150 margin). */
const FIT: Record<string, number> = { reactor: 0.96, battery_bank: 0.96 };
const fit = (kind: string): number => FIT[kind] ?? 1;

function isConvexCcw(poly: readonly P[]): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!, c = poly[(i + 2) % poly.length]!;
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) < -1e-9) return false;
  }
  return true;
}

function bbox(kind: string): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const part of structureBParts(kind)!) {
    for (const p of part) {
      b[0] = Math.min(b[0], p.x); b[1] = Math.min(b[1], p.y);
      b[2] = Math.max(b[2], p.x); b[3] = Math.max(b[3], p.y);
    }
  }
  return b;
}

describe('structure shapes S2a: power family parts', () => {
  it('every part is convex and CCW, and convexParts accepts it', () => {
    for (const kind of POWER) {
      const parts = structureBParts(kind)!;
      expect(parts.length, kind).toBeGreaterThan(1);
      for (const part of parts) {
        expect(isConvexCcw(part), kind).toBe(true);
        expect(convexParts(part.map((p) => ({ x: p.x, y: p.y }))), kind).not.toBeNull();
      }
    }
  });

  it("the core part is today's outline scaled about the centre", () => {
    const outline = structureOutline('reactor', STRUCTURE_PARTS_STYLE);
    const core = structureBParts('reactor')![0]!;
    expect(core.length).toBe(outline.length);
    for (let i = 0; i < core.length; i++) {
      expect(core[i]!.x).toBeCloseTo(outline[i]!.x * 0.918, 6);
      expect(core[i]!.y).toBeCloseTo(outline[i]!.y * 0.918, 6);
    }
  });

  it("the parts' bbox is fp11's box with y flipped into game space (Y up)", () => {
    for (const kind of POWER) {
      const [x0, y0, x1, y1] = FP11_BOX[kind]!.map((v) => v * fit(kind)) as [number, number, number, number];
      const [bx0, by0, bx1, by1] = bbox(kind);
      expect(Math.abs(bx0 - x0), kind).toBeLessThanOrEqual(1);
      expect(Math.abs(bx1 - x1), kind).toBeLessThanOrEqual(1);
      expect(Math.abs(by1 - -y0), kind).toBeLessThanOrEqual(1);
      // fp11 bounds the connector's core as a 237 u box; its real core is the
      // flat-top hex outline, whose flats sit at ±102.7 u, not ±118.5 u.
      if (kind === 'connector') expect(by0).toBeCloseTo(-32 * (Math.sqrt(3) / 2) * 3.708, 3);
      else expect(Math.abs(by0 - -y1), kind).toBeLessThanOrEqual(1);
    }
  });

  it('stays inert until live: structureParts gives a non-live kind its single outline part', () => {
    for (const kind of POWER) {
      // The Solar went live (structure shapes A-solar): its parts are pinned in
      // structureStyleC.solarParts.test.ts and the hit-parity B rows.
      if (kind === 'solar') continue;
      if ((STRUCTURE_B_SHAPES_LIVE as ReadonlySet<string>).has(kind)) expect(structureParts(kind), kind).toBe(structureBParts(kind));
      else expect(structureParts(kind), kind).toEqual([structureOutline(kind, STRUCTURE_PARTS_STYLE)]);
    }
  });
});
