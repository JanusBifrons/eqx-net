import { describe, expect, it } from 'vitest';
import { distanceGain, panFor, MAX_PAN } from './spatial.js';

const L = { x: 0, y: 0, half: 1000 };

describe('sound spike spatial', () => {
  it('is full near the centre, silent past the radius, and falls in between', () => {
    expect(distanceGain(L, 300, 0, 2)).toBe(1);
    expect(distanceGain(L, 2500, 0, 2)).toBe(0);
    const edge = distanceGain(L, 1400, 0, 2);
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
    expect(distanceGain(L, 1800, 0, 2)).toBeLessThan(edge);
  });
  it('scales with zoom: the screen edge is the screen edge at any zoom', () => {
    expect(distanceGain({ x: 0, y: 0, half: 4000 }, 6000, 0, 2)).toBeCloseTo(distanceGain(L, 1500, 0, 2));
  });
  it('UI sounds (radius 0) ignore distance', () => {
    expect(distanceGain(L, 1e6, 0, 0)).toBe(1);
  });
  it('is full volume anywhere on screen, at any zoom (owner: on screen = max)', () => {
    expect(distanceGain(L, 1000, 0, 2)).toBe(1);
    expect(distanceGain({ x: 0, y: 0, half: 40_000 }, 39_000, 0, 4.5)).toBe(1);
  });
  it('pans by screen x, capped short of hard left/right', () => {
    expect(panFor(L, 0)).toBe(0);
    expect(panFor(L, 5000)).toBe(MAX_PAN);
    expect(panFor(L, -500)).toBeCloseTo(-MAX_PAN / 2);
  });
});
