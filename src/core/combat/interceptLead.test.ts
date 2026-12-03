/**
 * `interceptLeadTime`: the true intercept, not distance / speed (owner take
 * 10: PDC streams "just missing" a missile flying at the gun).
 */
import { describe, expect, it } from 'vitest';
import { interceptLeadTime } from './mountFireControl.js';

/** Where a shell fired along the lead meets the target: |d + v·t| = s·t. */
function meets(dx: number, dy: number, vx: number, vy: number, s: number): boolean {
  const t = interceptLeadTime(dx, dy, vx, vy, s);
  return Math.abs(Math.hypot(dx + vx * t, dy + vy * t) - s * t) < 1e-6;
}

describe('interceptLeadTime', () => {
  it('a missile flying straight at the gun is met sooner than distance / speed', () => {
    // 4000 u out, closing at 900 u/s, shell 1700 u/s: meets at 4000 / 2600 s.
    expect(interceptLeadTime(4000, 0, -900, 0, 1700)).toBeCloseTo(4000 / 2600, 9);
    expect(interceptLeadTime(4000, 0, -900, 0, 1700)).toBeLessThan(4000 / 1700);
  });

  it('a crossing or receding target is met exactly', () => {
    expect(meets(3000, 500, 0, 900, 1700)).toBe(true);
    expect(meets(-2000, 1500, -400, 300, 1700)).toBe(true);
    expect(interceptLeadTime(1000, 0, 500, 0, 1500)).toBeCloseTo(1000 / 1000, 9);
  });

  it('a still target is distance / speed, an instant shell needs no lead', () => {
    expect(interceptLeadTime(300, 400, 0, 0, 100)).toBeCloseTo(5, 9);
    expect(interceptLeadTime(300, 400, 50, 0, 0)).toBe(0);
  });

  it('a target outrunning the shell falls back to distance / speed', () => {
    expect(interceptLeadTime(1000, 0, 2000, 0, 1000)).toBeCloseTo(1, 9);
  });
});
