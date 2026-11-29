import { describe, expect, it } from 'vitest';
import {
  FLOWER_CHAMBER_DOOR_HALF,
  FLOWER_CHAMBER_FLOOR,
  FLOWER_CHAMBER_FLOOR_POLY,
  FLOWER_CHAMBER_OUTLINE,
  FLOWER_CHAMBER_PARTS,
  FLOWER_CHAMBER_WALL,
  FLOWER_TOWER_CENTERS,
  FLOWER_TOWER_NORMALS,
  FLOWER_TOWER_SIDE,
  HEX_CHAMBER_DOOR_HALF,
  HEX_CHAMBER_FLOOR,
  HEX_CHAMBER_OUTER,
  HEX_CHAMBER_PARTS,
  flowerFloorHalfWidth,
  hexFloorHalfWidth,
  onFlowerFloor,
  onHexFloor,
  padArrivalOffsetInto,
  padPushDir,
} from './teleportPadFloor.js';

const signedArea = (p: ReadonlyArray<{ x: number; y: number }>): number => {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const q = p[i]!, r = p[(i + 1) % p.length]!; a += q.x * r.y - r.x * q.y; }
  return a / 2;
};

describe('hex chamber floor (S7)', () => {
  it('is the flat-top hex of inradius 439: flat at ±y, vertices at ±x', () => {
    const r = HEX_CHAMBER_FLOOR, c = (2 * r) / Math.sqrt(3);
    expect(onHexFloor(r, 0, r - 1)).toBe(true);
    expect(onHexFloor(r, 0, r + 1)).toBe(false);
    expect(onHexFloor(r, c - 1, 0)).toBe(true);
    expect(onHexFloor(r, c + 1, 0)).toBe(false);
    expect(onHexFloor(r, c * 0.75, r * 0.75)).toBe(false); // outside the slanted side
    expect(hexFloorHalfWidth(r, 0)).toBeCloseTo(c);
    expect(hexFloorHalfWidth(r, r)).toBeCloseTo(c / 2);
  });

  it('walls, stubs and towers are 14 convex CCW parts outside the floor', () => {
    expect(HEX_CHAMBER_PARTS).toHaveLength(14);
    for (const part of HEX_CHAMBER_PARTS) {
      expect(signedArea(part)).toBeGreaterThan(0);
      for (const p of part) expect(Math.abs(p.y)).toBeLessThanOrEqual(HEX_CHAMBER_OUTER + 41);
    }
  });

  it('leaves the two doorways open (no part covers the ±y door gap)', () => {
    for (const s of [1, -1]) {
      const y = s * (HEX_CHAMBER_FLOOR + HEX_CHAMBER_OUTER) / 2;
      for (const part of HEX_CHAMBER_PARTS) {
        const xs = part.map((p) => p.x), ys = part.map((p) => p.y);
        const covers = Math.min(...xs) < HEX_CHAMBER_DOOR_HALF - 1 && Math.max(...xs) > -HEX_CHAMBER_DOOR_HALF + 1
          && Math.min(...ys) <= y && Math.max(...ys) >= y;
        expect(covers).toBe(false);
      }
    }
  });

  it('the doorway push uses the hex width at the ship’s height', () => {
    const out = { x: 0, y: 0 };
    // Straddling the +y doorway, centre on the floor: pushed in (−y), unturned pad.
    expect(padPushDir(0, 0, HEX_CHAMBER_FLOOR, 0, HEX_CHAMBER_FLOOR - 5, 20, out, 0, false, 'hex')).toBe(true);
    expect(out.x).toBeCloseTo(0);
    expect(out.y).toBeCloseTo(-1);
    // Past the hex's half width at the flat side (c/2 ≈ 253) but inside the square: no push.
    expect(padPushDir(0, 0, HEX_CHAMBER_FLOOR, 300, HEX_CHAMBER_FLOOR - 5, 20, out, 0, false, 'hex')).toBe(false);
    expect(padPushDir(0, 0, HEX_CHAMBER_FLOOR, 300, HEX_CHAMBER_FLOOR - 5, 20, out, 0, false, 'square')).toBe(true);
  });
});

const isConvex = (p: ReadonlyArray<{ x: number; y: number }>): boolean => {
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!, b = p[(i + 1) % p.length]!, c = p[(i + 2) % p.length]!;
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) < -1e-6) return false;
  }
  return true;
};

describe('plate chamber floor (P10)', () => {
  it('fills the seven-hex plate: 18-point flower, doorway ends on ±y', () => {
    expect(FLOWER_CHAMBER_OUTLINE).toHaveLength(18);
    expect(FLOWER_CHAMBER_FLOOR_POLY).toHaveLength(18);
    expect(signedArea(FLOWER_CHAMBER_OUTLINE)).toBeGreaterThan(0);
    expect(signedArea(FLOWER_CHAMBER_FLOOR_POLY)).toBeGreaterThan(0);
    // The floor's reach along the doorway axis is the pad radius; the keep
    // line (walls' outer face) is one wall band further out.
    expect(FLOWER_CHAMBER_FLOOR).toBe(1739);
    expect(Math.max(...FLOWER_CHAMBER_FLOOR_POLY.map((p) => p.y))).toBeCloseTo(FLOWER_CHAMBER_FLOOR, 6);
    expect(Math.max(...FLOWER_CHAMBER_OUTLINE.map((p) => p.y))).toBeCloseTo(FLOWER_CHAMBER_FLOOR + FLOWER_CHAMBER_WALL, 6);
  });

  it('onFlowerFloor: the centre, the petals and the doorway end; not the notches', () => {
    expect(onFlowerFloor(0, 0)).toBe(true);
    expect(onFlowerFloor(0, FLOWER_CHAMBER_FLOOR - 5)).toBe(true);
    expect(onFlowerFloor(0, FLOWER_CHAMBER_FLOOR + 5)).toBe(false);
    expect(onFlowerFloor(1500, 650)).toBe(true); // a side petal
    expect(onFlowerFloor(1500, 0)).toBe(false); // the notch between petals
    expect(flowerFloorHalfWidth(FLOWER_CHAMBER_FLOOR)).toBeCloseTo(253.46, 1);
    expect(flowerFloorHalfWidth(0)).toBeCloseTo(1257.47, 1);
  });

  it('walls, door stubs and 8 towers are 28 convex CCW parts inside the keep line', () => {
    expect(FLOWER_CHAMBER_PARTS).toHaveLength(28);
    expect(FLOWER_TOWER_CENTERS).toHaveLength(8);
    const keep = FLOWER_CHAMBER_FLOOR + FLOWER_CHAMBER_WALL;
    for (const part of FLOWER_CHAMBER_PARTS) {
      expect(signedArea(part)).toBeGreaterThan(0);
      expect(isConvex(part)).toBe(true);
      for (const p of part) expect(Math.abs(p.y)).toBeLessThanOrEqual(keep + 1e-6);
    }
    // Each tower stands in a petal-tip corner, its outer face in the wall band.
    for (const [i, [x, y]] of FLOWER_TOWER_CENTERS.entries()) {
      const [nx, ny] = FLOWER_TOWER_NORMALS[i]!, h = FLOWER_TOWER_SIDE / 2;
      expect(onFlowerFloor(x + nx * h, y + ny * h)).toBe(false);
      expect(onFlowerFloor(x - nx * 2 * h, y - ny * 2 * h)).toBe(true);
    }
  });

  it('leaves the two doorways open (no part covers the ±y door gap)', () => {
    for (const s of [1, -1]) {
      const y = s * (FLOWER_CHAMBER_FLOOR + FLOWER_CHAMBER_WALL / 2);
      for (const part of FLOWER_CHAMBER_PARTS) {
        const xs = part.map((p) => p.x), ys = part.map((p) => p.y);
        const covers = Math.min(...xs) < FLOWER_CHAMBER_DOOR_HALF - 1 && Math.max(...xs) > -FLOWER_CHAMBER_DOOR_HALF + 1
          && Math.min(...ys) <= y && Math.max(...ys) >= y;
        expect(covers).toBe(false);
      }
    }
  });

  it('the doorway push uses the flower width at the ship’s height', () => {
    const out = { x: 0, y: 0 };
    const y = FLOWER_CHAMBER_FLOOR - 5;
    expect(padPushDir(0, 0, FLOWER_CHAMBER_FLOOR, 0, y, 40, out, 0, false, 'flower')).toBe(true);
    expect(out.x).toBeCloseTo(0);
    expect(out.y).toBeCloseTo(-1);
    // Past the flower's half width at the doorway end (≈253): no push.
    expect(padPushDir(0, 0, FLOWER_CHAMBER_FLOOR, 300, y, 40, out, 0, false, 'flower')).toBe(false);
    expect(padPushDir(0, 0, FLOWER_CHAMBER_FLOOR, 300, y, 40, out, 0, false, 'square')).toBe(true);
  });
});

describe('padArrivalOffsetInto (S7: arrival in the partner pad’s frame)', () => {
  it('0° to 0°: the offset is unchanged', () => {
    const o = padArrivalOffsetInto(0, 0, 100, 250, { x: 0, y: 0 });
    expect(o.x).toBeCloseTo(100);
    expect(o.y).toBeCloseTo(250);
  });

  it('0° to 90°: a rider by the +y doorway lands by the turned pad’s +y doorway (world −x)', () => {
    const o = padArrivalOffsetInto(0, Math.PI / 2, 0, 400, { x: 0, y: 0 });
    expect(o.x).toBeCloseTo(-400);
    expect(o.y).toBeCloseTo(0);
  });

  it('90° to 90°: same turn both ends keeps the world offset', () => {
    const o = padArrivalOffsetInto(Math.PI / 2, Math.PI / 2, -400, 30, { x: 0, y: 0 });
    expect(o.x).toBeCloseTo(-400);
    expect(o.y).toBeCloseTo(30);
  });
});
