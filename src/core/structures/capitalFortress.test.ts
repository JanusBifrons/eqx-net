/**
 * Structure shapes SCAP: the Capital is the ring fortress (owner pick "Ring
 * fortress (B · PICKED)"). Its parts are live: they are its hits, collider
 * and footprint, and they fill its own deck plate.
 */
import { describe, expect, it } from 'vitest';
import {
  CAPITAL_BOARD_SCALE, CAPITAL_FORTRESS_PARTS, CAPITAL_GATE_DEG, CAPITAL_GATE_HALF_WIDTH, CAPITAL_KEEP_RADIUS, CAPITAL_WALL_INNER_RADIUS,
} from '../../shared-types/structureKinds/capitalFortress.js';
import {
  STRUCTURE_B_SHAPES_LIVE, STRUCTURE_PARTS_STYLE, getStructureKind, snapPlayerStructureRotation, structureHalfExtents, structureOutline, structureParts,
} from '../../shared-types/structureKinds.js';
import { pixelToAxialInto, type AxialHex } from '../hex/hex.js';
import { DECK_HEX_SIZE, plateCentreWorldInto, plateHexes, plateOfHexInto, deckHexCentreInto, type PlateIndex } from '../hex/plates.js';
import { placementRejection } from './placementRules.js';
import { structureColliderPolygons, structureHitBound, structureShapeParts } from './structureHitParts.js';

type P = { x: number; y: number };

function area(poly: readonly P[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** Points along every edge of every part (vertices included). */
function edgeSamples(parts: readonly (readonly P[])[], step = 30): P[] {
  const out: P[] = [];
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      const a = part[i]!, b = part[(i + 1) % part.length]!;
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
      for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
    }
  }
  return out;
}

const hex: AxialHex = { q: 0, r: 0 };
const plate: PlateIndex = { i: 0, j: 0 };
function plateAt(x: number, y: number): string {
  pixelToAxialInto(x, y, DECK_HEX_SIZE, hex);
  plateOfHexInto(hex.q, hex.r, plate);
  return `${plate.i},${plate.j}`;
}

/** Does segment a→b cross the convex CCW polygon (interior, not a touch)? */
function segmentHitsConvex(a: P, b: P, poly: readonly P[]): boolean {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    // Outward normal of a CCW edge.
    const nx = q.y - p.y, ny = -(q.x - p.x);
    const num = (p.x - a.x) * nx + (p.y - a.y) * ny;
    const den = dx * nx + dy * ny;
    if (Math.abs(den) < 1e-12) { if (num < 1e-9) return false; continue; }
    const t = num / den;
    if (den < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    if (t0 >= t1 - 1e-9) return false;
  }
  return true;
}

describe('the Capital ring fortress (structure shapes SCAP)', () => {
  it('maps the board plate hex (circumradius 60) onto the deck hex', () => {
    expect(CAPITAL_BOARD_SCALE * 60).toBeCloseTo(DECK_HEX_SIZE, 9);
  });

  it('is live: three wall segments, three bastions, six gate posts and the keep, nothing of the old outline', () => {
    expect(STRUCTURE_B_SHAPES_LIVE.has('capital')).toBe(true);
    const parts = structureParts('capital');
    expect(parts.length).toBe(13);
    expect(parts.map((p) => p.length)).toEqual([10, 10, 10, 6, 6, 6, 4, 4, 4, 4, 4, 4, 6]);
    const outline = structureOutline('capital', STRUCTURE_PARTS_STYLE);
    for (const p of parts) {
      expect(area(p)).toBeGreaterThan(0); // CCW
      expect(p).not.toEqual(outline);
    }
    expect(parts.map((p) => p.map((v) => ({ x: v.x, y: v.y })))).toEqual(CAPITAL_FORTRESS_PARTS);
    // The concave wall segments split convex (convexParts never null).
    expect(structureShapeParts('capital').length).toBeGreaterThan(parts.length);
  });

  it('keeps the board sizes: keep, gate opening and wall band', () => {
    expect(CAPITAL_KEEP_RADIUS).toBeCloseTo(46 * CAPITAL_BOARD_SCALE, 9);
    expect(CAPITAL_GATE_HALF_WIDTH * 2).toBeCloseTo(325.2, 1);
    expect(CAPITAL_WALL_INNER_RADIUS).toBeCloseTo(1150.9, 1);
    expect(CAPITAL_GATE_DEG).toEqual([60, 180, 300]);
  });

  it('its footprint is the parts bbox, and its radius and hit bound enclose every part', () => {
    let hw = 0, hh = 0, reach = 0;
    for (const p of structureParts('capital')) for (const v of p) { hw = Math.max(hw, Math.abs(v.x)); hh = Math.max(hh, Math.abs(v.y)); reach = Math.max(reach, Math.hypot(v.x, v.y)); }
    expect(structureHalfExtents('capital', 0)).toEqual({ hw, hh });
    expect(structureHalfExtents('capital', 90)).toEqual({ hw: hh, hh: hw });
    expect(Math.round(hw * 2)).toBe(3753);
    expect(Math.round(hh * 2)).toBe(3425);
    expect(getStructureKind('capital').radius).toBeGreaterThanOrEqual(reach);
    expect(getStructureKind('capital').radius - reach).toBeLessThan(1);
    expect(structureHitBound('capital')).toBeCloseTo(reach, 6);
  });

  it('its collider is its convex parts (mirror flips x, stays CCW)', () => {
    const c = structureColliderPolygons('capital')!;
    expect(c).toEqual(structureShapeParts('capital').map((p) => p.map((v) => ({ x: v.x, y: v.y }))));
    for (const p of structureColliderPolygons('capital', true)!) expect(area(p)).toBeGreaterThan(0);
    expect(structureColliderPolygons('shield_pylon')).toBeNull(); // a kind with no option-B shape (S3 made cargo_bay live)
  });

  it('sits wholly on its own deck plate at the plate centre, at every turn the deck allows', () => {
    const c = { x: 0, y: 0 };
    for (const [i, j] of [[0, 0], [1, 0], [-1, 2]] as const) {
      plateCentreWorldInto(i, j, c);
      for (const rot of [0, 60, 120, 180, 240, 300]) {
        const a = (rot * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
        for (const s of edgeSamples(structureParts('capital'))) {
          // Pull 0.5 u toward the centre: a sample on the plate rim rounds either way.
          const k = 1 - 0.5 / Math.max(1, Math.hypot(s.x, s.y));
          const wx = c.x + (s.x * cos - s.y * sin) * k, wy = c.y + (s.x * sin + s.y * cos) * k;
          expect(plateAt(wx, wy), `${i},${j} rot ${rot}`).toBe(`${i},${j}`);
        }
      }
    }
  });

  it('snaps to the plate centre and turns by 60° on a deck, so it never leaves its plate', () => {
    expect(getStructureKind('capital').deckSlot).toBe('plate');
    expect(snapPlayerStructureRotation(30, true, 'capital')).toBe(60);
    expect(snapPlayerStructureRotation(80, true, 'capital')).toBe(60);
    expect(snapPlayerStructureRotation(100, true, 'capital')).toBe(120);
    expect(snapPlayerStructureRotation(29, true, 'capital')).toBe(0);
  });

  it('takes the whole plate, as designed: no other building fits on any of its seven hexes', () => {
    const cap = { x: 0, y: 0, radius: getStructureKind('capital').radius, halfW: structureHalfExtents('capital').hw, halfH: structureHalfExtents('capital').hh, kind: 'capital' };
    const pt = { x: 0, y: 0 };
    for (const h of plateHexes(0, 0)) {
      deckHexCentreInto(h.q, h.r, pt);
      expect(placementRejection('cargo_bay', pt.x, pt.y, [cap]), `${h.q},${h.r}`).toBe('overlap-structure');
    }
  });

  it('a ship flies straight in through each gate to the drop yard without touching a part', () => {
    const convex = structureShapeParts('capital');
    const yard = (CAPITAL_KEEP_RADIUS + CAPITAL_WALL_INNER_RADIUS) / 2;
    for (const deg of CAPITAL_GATE_DEG) {
      const a = (deg * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a), nx = -uy, ny = ux;
      // A corridor 200 u wide (the opening is ~325 u): its centre line and both edges.
      for (const off of [0, -100, 100]) {
        const from = { x: ux * 2600 + nx * off, y: uy * 2600 + ny * off };
        const to = { x: ux * yard + nx * off, y: uy * yard + ny * off };
        for (const p of convex) expect(segmentHitsConvex(from, to, p), `gate ${deg} offset ${off}`).toBe(false);
      }
    }
  });

  it('the walls are solid between the gates: a straight line in at a bastion or a wall hits a part', () => {
    const convex = structureShapeParts('capital');
    for (const deg of [0, 30, 90, 120, 150, 240]) {
      const a = (deg * Math.PI) / 180;
      const from = { x: Math.cos(a) * 2600, y: Math.sin(a) * 2600 };
      const to = { x: Math.cos(a) * 800, y: Math.sin(a) * 800 };
      expect(convex.some((p) => segmentHitsConvex(from, to, p)), `${deg}`).toBe(true);
    }
  });
});
