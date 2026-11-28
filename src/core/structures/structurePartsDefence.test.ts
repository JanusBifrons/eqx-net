/**
 * Structure shapes S6: the turrets + defence family's option-B parts
 * (fp11.json), live. Their footprint is the parts' symmetric bbox, and every
 * weapon mount still sits on the building (inside one of its parts).
 */
import { describe, it, expect } from 'vitest';
import {
  getStructureKind, structureFootprintHalf, structureHalfExtents, structureHullPoints, structureParts,
} from '../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES_LIVE, structureBParts } from '../../shared-types/structureKinds/outline.js';
import { convexParts } from '../geometry/shipHullDecomp.js';

type P = { readonly x: number; readonly y: number };

/** fp11.json `box` per kind, `[x0, y0, x1, y1]`, Y DOWN as written there
 *  (before the hex kinds' fit scale, `FIT`). */
const FP11_BOX: Record<string, readonly [number, number, number, number]> = {
  shield_pylon: [-270, -117, 328, 117],
  laser_bolt_turret: [-229, -121, 326, 121],
  missile_turret: [-262, -114, 330, 114],
  autocannon_turret: [-270, -118, 270, 118],
  dp_mount_5in: [-211, -117, 328, 117],
  mine_layer: [-270, -117, 328, 117],
  coastal_barbette_16in: [-520, -478, 520, 426],
  territory_lock: [-511, -522, 511, 305],
};
/** The hex-slot kinds are fp11 scaled uniformly so their parts reach 500 u
 *  from the hex centre (150 inside the 650 inradius); the numbers are rounded
 *  inward, so the bbox matches within a couple of units. */
const FIT: Record<string, number> = { coastal_barbette_16in: 500 / Math.hypot(520, 146), territory_lock: 500 / Math.hypot(511, 305) };

/** The Shield Pylon has B data but is not live yet: it is the deck fence
 *  post, and its arms would block the gates and roads at the plate corners. */
const NOT_LIVE = new Set(['shield_pylon']);
const DEFENCE = Object.keys(FP11_BOX).filter((k) => !NOT_LIVE.has(k));

/** The footprint each kind takes (symmetric bbox of its parts, full w × h). */
const FOOTPRINT: Record<string, readonly [number, number]> = {
  shield_pylon: [656, 235],
  laser_bolt_turret: [652, 242],
  // The Missile Turret core is the flat-top hex: its flats sit at ±98.6 u.
  missile_turret: [660, 197],
  autocannon_turret: [540, 236],
  dp_mount_5in: [656, 235],
  mine_layer: [656, 235],
  coastal_barbette_16in: [962, 884],
  territory_lock: [858, 876],
};

function inConvex(poly: readonly P[], x: number, y: number): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < -1e-9) return false;
  }
  return true;
}

describe('structure shapes S6: turrets + defence parts', () => {
  it('every kind is live, its parts are the B parts, and each part splits convex', () => {
    for (const kind of DEFENCE) {
      expect(STRUCTURE_B_SHAPES_LIVE.has(kind as never), kind).toBe(true);
      const parts = structureParts(kind);
      expect(parts, kind).toEqual(structureBParts(kind));
      expect(parts.length, kind).toBeGreaterThan(1);
      for (const part of parts) expect(convexParts(part.map((p) => ({ x: p.x, y: p.y }))), kind).not.toBeNull();
    }
  });

  it('the Shield Pylon keeps its outline (one part) and its catalogue footprint until live', () => {
    expect(STRUCTURE_B_SHAPES_LIVE.has('shield_pylon')).toBe(false);
    expect(structureBParts('shield_pylon')!.length).toBe(4);
    expect(structureParts('shield_pylon').length).toBe(1);
    const { w, h } = getStructureKind('shield_pylon').footprint;
    expect(structureFootprintHalf('shield_pylon')).toEqual({ hw: w / 2, hh: h / 2 });
  });

  it("the parts' bbox is fp11's box with y flipped into game space (Y up)", () => {
    for (const kind of Object.keys(FP11_BOX)) {
      const f = FIT[kind] ?? 1;
      const [x0, y0, x1, y1] = FP11_BOX[kind]!.map((v) => v * f) as [number, number, number, number];
      const tol = f === 1 ? 1 : 2;
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (const part of structureBParts(kind)!) for (const p of part) {
        bx0 = Math.min(bx0, p.x); by0 = Math.min(by0, p.y); bx1 = Math.max(bx1, p.x); by1 = Math.max(by1, p.y);
      }
      expect(Math.abs(bx0 - x0), kind).toBeLessThanOrEqual(tol);
      expect(Math.abs(bx1 - x1), kind).toBeLessThanOrEqual(tol);
      // fp11 bounds the Missile Turret's core as a 228 u box; its real core is
      // the flat-top hex outline, whose flats sit at ±98.6 u, not ±114 u.
      if (kind === 'missile_turret') {
        expect(by1).toBeCloseTo(95 * (Math.sqrt(3) / 2) * 1.199, 3);
        expect(by0).toBeCloseTo(-95 * (Math.sqrt(3) / 2) * 1.199, 3);
        continue;
      }
      expect(Math.abs(by1 - -y0), kind).toBeLessThanOrEqual(tol);
      expect(Math.abs(by0 - -y1), kind).toBeLessThanOrEqual(tol);
    }
  });

  it("the footprint is the parts' symmetric bbox, read by the half extents and the collider", () => {
    for (const kind of DEFENCE) {
      const [w, h] = FOOTPRINT[kind]!;
      const half = structureFootprintHalf(kind);
      expect(Math.abs(2 * half.hw - w), kind).toBeLessThanOrEqual(1);
      expect(Math.abs(2 * half.hh - h), kind).toBeLessThanOrEqual(1);
      expect(structureHalfExtents(kind, 0), kind).toEqual({ hw: half.hw, hh: half.hh });
      expect(structureHalfExtents(kind, 90), kind).toEqual({ hw: half.hh, hh: half.hw });
      const hull = structureHullPoints(kind);
      expect(Math.max(...hull.map((p) => Math.abs(p.x))), kind).toBeCloseTo(half.hw, 6);
      expect(Math.max(...hull.map((p) => Math.abs(p.y))), kind).toBeCloseTo(half.hh, 6);
    }
  });

  it('every weapon mount still sits on the building (inside one of its convex parts)', () => {
    let mounts = 0;
    for (const kind of DEFENCE) {
      const pieces = structureParts(kind).flatMap((part) => convexParts(part.map((p) => ({ x: p.x, y: p.y }))) ?? []);
      for (const m of getStructureKind(kind).mounts ?? []) {
        mounts++;
        // Mount offsets are Pixi-up (forward = -y); the parts are game Y-up.
        expect(pieces.some((poly) => inConvex(poly, m.localX, -m.localY)), `${kind}/${m.id}`).toBe(true);
      }
    }
    expect(mounts).toBeGreaterThan(0);
  });

  it('fits its deck slot: hex kinds reach <= 500 u, small kinds keep 130 u room in their rhombus', () => {
    // The small slot is the rhombus centre-corner-corner-corner of a 1300 u
    // pointy-top hex, long diagonal along the kind's x (the deck snap turns
    // the building to face it): |x| / 650 + |y| / 375.3 <= 1.
    const A = 650, B = 1300 / Math.sqrt(3) / 2, n = Math.hypot(1 / A, 1 / B);
    for (const kind of DEFENCE) {
      const slot = getStructureKind(kind).deckSlot;
      for (const part of structureParts(kind)) for (const p of part) {
        if (slot === 'hex') expect(Math.hypot(p.x, p.y), kind).toBeLessThanOrEqual(500 + 1e-6);
        else expect((1 - Math.abs(p.x) / A - Math.abs(p.y) / B) / n, kind).toBeGreaterThanOrEqual(130);
      }
    }
  });

  it('is one building: every pod is joined to the core through overlapping parts (no part floats)', () => {
    for (const kind of DEFENCE) {
      const pieces = structureParts(kind).map((part) => convexParts(part.map((p) => ({ x: p.x, y: p.y }))) ?? []);
      // Two parts touch when a vertex of one lies in a convex piece of the other.
      const touch = (a: number, b: number): boolean =>
        pieces[a]!.some((pa) => pieces[b]!.some((pb) => pa.some((v) => inConvex(pb, v.x, v.y)) || pb.some((v) => inConvex(pa, v.x, v.y))));
      const seen = new Set([0]);
      for (let grew = true; grew;) {
        grew = false;
        for (let j = 0; j < pieces.length; j++) {
          if (seen.has(j)) continue;
          if ([...seen].some((k) => touch(k, j))) { seen.add(j); grew = true; }
        }
      }
      expect(seen.size, kind).toBe(pieces.length);
    }
  });
});
