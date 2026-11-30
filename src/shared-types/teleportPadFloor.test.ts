import { describe, expect, it } from 'vitest';
import {
  HEX_CHAMBER_DOOR_HALF,
  HEX_CHAMBER_FLOOR,
  HEX_CHAMBER_OUTER,
  HEX_CHAMBER_PARTS,
  hexFloorHalfWidth,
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
    expect(padPushDir(0, 0, HEX_CHAMBER_FLOOR, 0, HEX_CHAMBER_FLOOR - 5, 20, out, 0, false, true)).toBe(true);
    expect(out.x).toBeCloseTo(0);
    expect(out.y).toBeCloseTo(-1);
    // Past the hex's half width at the flat side (c/2 ≈ 253) but inside the square: no push.
    expect(padPushDir(0, 0, HEX_CHAMBER_FLOOR, 300, HEX_CHAMBER_FLOOR - 5, 20, out, 0, false, true)).toBe(false);
    expect(padPushDir(0, 0, HEX_CHAMBER_FLOOR, 300, HEX_CHAMBER_FLOOR - 5, 20, out, 0, false, false)).toBe(true);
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
