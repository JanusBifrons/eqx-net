/**
 * Structure shapes S8a: the freight dock's option-B parts, apron and two
 * crane pivots (span11.json). Inert until the dock joins
 * `STRUCTURE_B_SHAPES_LIVE`, so these checks read the B table directly.
 */
import { describe, it, expect } from 'vitest';
import { STRUCTURE_PARTS_STYLE, structureOutline, structureParts } from '../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES_LIVE, structureBApron, structureBCranes, structureBParts } from '../../shared-types/structureKinds/outline.js';
import { convexParts } from '../geometry/shipHullDecomp.js';
import { DECK_HEX_INRADIUS } from '../hex/deckCorners.js';
import { DOCK_CRANE_BOOM, DOCK_CRANE_JIB } from '../articulation/craneRig.js';

type P = { readonly x: number; readonly y: number };
const KIND = 'freight_dock';
/** The deck slot's room to its edge (deckSlot.test.ts MIN_ROOM). */
const SLOT_ROOM = 130;

function isConvexCcw(poly: readonly P[]): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!, c = poly[(i + 2) % poly.length]!;
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) < -1e-9) return false;
  }
  return true;
}

/** Point in a pointy-top hex of inradius `r` centred on the origin. */
function inHex(p: P, r: number): boolean {
  return Math.abs(p.x) <= r + 1e-6 && Math.abs(p.x) * 0.5 + Math.abs(p.y) * (Math.sqrt(3) / 2) <= r + 1e-6;
}

describe('structure shapes S8a: freight dock parts, apron and cranes', () => {
  const parts = structureBParts(KIND)!;
  const apron = structureBApron(KIND)!;
  const cranes = structureBCranes(KIND);

  it('every part is convex and CCW, and convexParts accepts it', () => {
    expect(parts.length).toBe(9);
    for (const part of parts) {
      expect(isConvexCcw(part)).toBe(true);
      expect(convexParts(part.map((p) => ({ x: p.x, y: p.y })))).not.toBeNull();
    }
  });

  it("the core is today's dock at half size (span11's 500 x 200 island)", () => {
    const outline = structureOutline(KIND, STRUCTURE_PARTS_STYLE);
    const core = parts[0]!;
    for (let i = 0; i < core.length; i++) expect(core[i]!.x).toBeCloseTo(outline[i]!.x * 0.5, 6);
    expect(Math.max(...core.map((p) => Math.abs(p.x)))).toBeCloseTo(250, 6);
    expect(Math.max(...core.map((p) => Math.abs(p.y)))).toBeCloseTo(100, 6);
  });

  it('the apron is the deck slot keep line: a pointy-top hex, inradius 650 - 130', () => {
    expect(apron.length).toBe(6);
    expect(isConvexCcw(apron)).toBe(true);
    expect(apron[0]!.x).toBeCloseTo(0, 9); // top vertex: pointy-top, like the deck
    expect(Math.abs(apron[1]!.x)).toBeCloseTo(DECK_HEX_INRADIUS - SLOT_ROOM, 6); // flat sides
  });

  it('every part lies inside the apron', () => {
    for (const part of parts) for (const p of part) expect(inHex(p, DECK_HEX_INRADIUS - SLOT_ROOM), `${p.x},${p.y}`).toBe(true);
  });

  it('two cranes, each on a crane base part, mirror images about the centre', () => {
    expect(cranes.length).toBe(2);
    for (const c of cranes) {
      const base = parts.find((part) => {
        const xs = part.map((p) => p.x), ys = part.map((p) => p.y);
        return Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - c.x) < 1 && Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - c.y) < 1;
      });
      expect(base, `crane at ${c.x},${c.y}`).toBeDefined();
    }
    expect(cranes[0]!.x).toBeCloseTo(-cranes[1]!.x, 9);
    expect(cranes[0]!.y).toBeCloseTo(cranes[1]!.y, 9);
  });

  it('each crane reaches every point of its half of the apron (its channel)', () => {
    const reach = DOCK_CRANE_BOOM + DOCK_CRANE_JIB;
    const samples: P[] = [];
    for (let i = 0; i < 6; i++) {
      const a = apron[i]!, b = apron[(i + 1) % 6]!;
      for (let k = 0; k <= 20; k++) samples.push({ x: a.x + ((b.x - a.x) * k) / 20, y: a.y + ((b.y - a.y) * k) / 20 });
    }
    for (const c of cranes) {
      const mine = samples.filter((p) => Math.sign(p.x) === Math.sign(c.x) || Math.abs(p.x) < 1e-6);
      expect(mine.length).toBeGreaterThan(20);
      for (const p of mine) expect(Math.hypot(p.x - c.x, p.y - c.y), `${p.x},${p.y}`).toBeLessThanOrEqual(reach);
    }
  });

  it('stays inert until live: structureParts gives the dock its single outline part', () => {
    if ((STRUCTURE_B_SHAPES_LIVE as ReadonlySet<string>).has(KIND)) expect(structureParts(KIND)).toBe(parts);
    else expect(structureParts(KIND)).toEqual([structureOutline(KIND, STRUCTURE_PARTS_STYLE)]);
  });

  it('kinds without an apron or cranes get null / none', () => {
    expect(structureBApron('reactor')).toBeNull();
    expect(structureBCranes('reactor')).toEqual([]);
    expect(structureBApron('nope')).toBeNull();
  });
});
