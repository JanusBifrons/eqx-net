/** Sensors S10: the shared base-cluster sums and size classes. */
import { describe, expect, it } from 'vitest';
import { BaseClusterBox, baseSizeClass, BASE_SIZE_BOUNDS, BASE_SIZE_HUGE, BASE_SIZE_LABELS, BASE_SIZE_LARGE, BASE_SIZE_MEDIUM, BASE_SIZE_SMALL } from './baseCluster.js';
import { REFERENCE_SIGNATURE } from './sensorRanges.js';

describe('BaseClusterBox', () => {
  it('signature is the sum; the circle holds every member hull', () => {
    const b = new BaseClusterBox();
    b.add(0, 0, 100, 100);
    b.add(1000, 0, 50, 50);
    b.add(500, 400, 200, 200);
    expect(b.n).toBe(3);
    expect(b.signature).toBe(350);
    expect(b.centreX).toBe(475); // box -100..1050
    expect(b.centreY).toBe(250); // box -100..600
    for (const [x, y, r] of [[0, 0, 100], [1000, 0, 50], [500, 400, 200]] as const) {
      expect(Math.hypot(x - b.centreX, y - b.centreY) + r).toBeLessThanOrEqual(b.radius + 1e-9);
    }
    b.reset();
    b.add(10, 20, 5, 7);
    expect([b.n, b.signature, b.centreX, b.centreY]).toEqual([1, 7, 10, 20]);
  });
});

describe('baseSizeClass', () => {
  it('by signature over a fighter\'s, at the bounds', () => {
    const at = (s: number): number => baseSizeClass(s * REFERENCE_SIGNATURE);
    expect(at(1)).toBe(BASE_SIZE_SMALL);
    expect(at(BASE_SIZE_BOUNDS[0]!)).toBe(BASE_SIZE_MEDIUM);
    expect(at(BASE_SIZE_BOUNDS[1]!)).toBe(BASE_SIZE_LARGE);
    expect(at(BASE_SIZE_BOUNDS[2]!)).toBe(BASE_SIZE_HUGE);
    expect(BASE_SIZE_LABELS[at(BASE_SIZE_BOUNDS[2]!)]).toBe('huge');
  });
});
