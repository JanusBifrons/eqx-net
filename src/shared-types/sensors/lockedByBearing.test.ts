import { describe, it, expect } from 'vitest';
import { decodeLockedByBearing, encodeLockedByBearing, LOCKED_BY_BEARING_STEPS } from './lockedByBearing.js';

const HALF_STEP = Math.PI / LOCKED_BY_BEARING_STEPS;

/** Smallest angle between two bearings. */
function angDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % (Math.PI * 2);
  return d > Math.PI ? Math.PI * 2 - d : d;
}

describe('lockedByBearing wire codec (sensors S4)', () => {
  it('round-trips every bearing to within half a step, as an integer in range', () => {
    for (let i = -720; i <= 720; i++) {
      const rad = (i / 360) * Math.PI * 2 + 0.0013 * i;
      const q = encodeLockedByBearing(rad);
      expect(Number.isInteger(q)).toBe(true);
      expect(q).toBeGreaterThanOrEqual(0);
      expect(q).toBeLessThan(LOCKED_BY_BEARING_STEPS);
      expect(angDiff(decodeLockedByBearing(q), rad)).toBeLessThanOrEqual(HALF_STEP + 1e-9);
    }
  });

  it('survives the JSON snapshot path unchanged', () => {
    const q = [encodeLockedByBearing(-Math.PI / 2), encodeLockedByBearing(Math.PI)];
    const back = (JSON.parse(JSON.stringify({ lockedByB: q })) as { lockedByB: number[] }).lockedByB;
    expect(back).toEqual(q);
    expect(decodeLockedByBearing(back[0]!)).toBeCloseTo((3 * Math.PI) / 2, 9);
    expect(decodeLockedByBearing(back[1]!)).toBeCloseTo(Math.PI, 9);
  });
});
