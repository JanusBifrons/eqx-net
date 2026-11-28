/**
 * Structure shapes A-power: a live B-shape power kind's style-C art draws
 * its parts from `structureParts` (core scaled by `coreScale`, every extra
 * part filling its own box) and nothing outside `structureFootprintHalf`.
 */
import { describe, expect, it } from 'vitest';
import { buildStructureVisual } from './structureVisuals.js';
import { partBoxesPx, structureArtCoreScale, type PartBox } from './structurePartsArt.js';
import { BANK_PARTS, BATTERY_PARTS, REACTOR_PARTS, kindGauges } from './structureStyleC.powerParts.js';
import {
  STRUCTURE_B_SHAPES, getStructureKind, structureFootprintHalf, structureParts, type StructureKindId,
} from '../../../shared-types/structureKinds.js';
import type { Pts } from './structureStyleKit.js';

const KINDS: readonly StructureKindId[] = ['reactor', 'battery_bank', 'battery'];
const COUNTS: Record<string, number> = { reactor: REACTOR_PARTS.count, battery_bank: BANK_PARTS.count, battery: BATTERY_PARTS.count };
const EPS = 1e-6;

function plan(kind: StructureKindId) {
  return buildStructureVisual(kind, { accent: getStructureKind(kind).color, style: 'c', seed: 3, built: true, powered: true, livery: true });
}

function bounds(pts: Pts): PartBox {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}

const near = (a: PartBox, b: PartBox, tol = 1e-6): boolean =>
  Math.abs(a.x0 - b.x0) <= tol && Math.abs(a.y0 - b.y0) <= tol && Math.abs(a.x1 - b.x1) <= tol && Math.abs(a.y1 - b.y1) <= tol;

describe.each(KINDS)('%s B-part art', (kind) => {
  const vis = plan(kind);
  const half = structureFootprintHalf(kind);
  const parts = structureParts(kind);

  it('reads the parts from structureParts (y flipped into Pixi)', () => {
    const boxes = partBoxesPx(kind);
    expect(boxes.length).toBe(parts.length);
    expect(boxes.length).toBe(COUNTS[kind]);
    parts.forEach((part, i) => {
      const b = bounds(part.map((p) => [p.x, -p.y] as const));
      expect(near(boxes[i]!, b)).toBe(true);
    });
  });

  it('sizes the plan to the live footprint and scales the core by coreScale', () => {
    expect(vis.footprint.w).toBeCloseTo(2 * half.hw, 6);
    expect(vis.footprint.h).toBeCloseTo(2 * half.hh, 6);
    expect(structureArtCoreScale(kind)).toBe(STRUCTURE_B_SHAPES[kind]!.coreScale);
    // The deck plate (the first poly) is the core part exactly.
    const deck = vis.polys![0]!;
    expect(near(bounds(deck.pts), partBoxesPx(kind)[0]!, 1e-6)).toBe(true);
  });

  it('draws every extra part filling its own box', () => {
    const boxes = partBoxesPx(kind);
    const polys = vis.polys!;
    for (let i = 1; i < boxes.length; i++) {
      const hit = polys.some((p) => near(bounds(p.pts), boxes[i]!, 0.5));
      expect(hit, `part ${i}`).toBe(true);
    }
  });

  it('draws nothing outside structureFootprintHalf', () => {
    for (const p of vis.polys!) {
      for (const [x, y] of p.pts) {
        expect(Math.abs(x)).toBeLessThanOrEqual(half.hw + EPS);
        expect(Math.abs(y)).toBeLessThanOrEqual(half.hh + EPS);
      }
    }
    for (const l of vis.lights) {
      expect(Math.abs(l.x) + l.r).toBeLessThanOrEqual(half.hw + EPS);
      expect(Math.abs(l.y) + l.r).toBeLessThanOrEqual(half.hh + EPS);
    }
    for (const s of vis.sigils ?? []) {
      expect(Math.abs(s.x) + s.r).toBeLessThanOrEqual(half.hw + EPS);
      expect(Math.abs(s.y) + s.r).toBeLessThanOrEqual(half.hh + EPS);
    }
    for (const b of vis.bands ?? []) for (const [x, y] of b.pts ?? []) {
      expect(Math.abs(x)).toBeLessThanOrEqual(half.hw + EPS);
      expect(Math.abs(y)).toBeLessThanOrEqual(half.hh + EPS);
    }
  });

  it('keeps every gauge segment inside its gauge part', () => {
    for (const g of kindGauges(kind)) {
      for (let j = 0; j < g.n; j++) {
        const x = g.segs[4 * j]!, y = g.segs[4 * j + 1]!, w = g.segs[4 * j + 2]!, h = g.segs[4 * j + 3]!;
        expect(x).toBeGreaterThanOrEqual(g.box.x0);
        expect(y).toBeGreaterThanOrEqual(g.box.y0);
        expect(x + w).toBeLessThanOrEqual(g.box.x1 + EPS);
        expect(y + h).toBeLessThanOrEqual(g.box.y1 + EPS);
      }
    }
  });
});

describe('non-live kinds keep the catalogue footprint', () => {
  it('connector (B shape, not live) is unchanged', () => {
    const vis = buildStructureVisual('connector', { accent: 0x888888, style: 'c', seed: 1 });
    expect(vis.footprint).toEqual(getStructureKind('connector').footprint);
    expect(structureArtCoreScale('connector')).toBe(1);
  });
  it('the old art (no style) keeps the catalogue footprint for a live kind', () => {
    const vis = buildStructureVisual('reactor', { accent: 0x888888, seed: 1 });
    expect(vis.footprint).toEqual(getStructureKind('reactor').footprint);
  });
});
