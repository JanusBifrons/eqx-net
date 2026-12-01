import { describe, it, expect } from 'vitest';
import { aimOffsetX, aimOffsetY, insideHull, pickMissileAimOffset } from './missileAimPoint.js';
import { shipCollisionParts } from '../geometry/shipHullDecomp.js';

/** mulberry32 — deterministic [0, 1) stream for the pick. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('pickMissileAimOffset', () => {
  it('keeps the centre for a non-capital, unknown or missing kind', () => {
    for (const kind of ['fighter', 'no-such-kind', null, undefined]) {
      const out = { aimLx: 5, aimLy: 5 };
      pickMissileAimOffset(kind, seeded(1), out);
      expect(out).toEqual({ aimLx: 0, aimLy: 0 });
    }
  });

  it('puts every capital aim point inside the battleship hull', () => {
    const parts = shipCollisionParts('battleship');
    const rng = seeded(7);
    const out = { aimLx: 0, aimLy: 0 };
    for (let i = 0; i < 200; i++) {
      pickMissileAimOffset('battleship', rng, out);
      expect(insideHull(out.aimLx, out.aimLy, parts)).toBe(true);
    }
  });

  it('spreads a 20-missile salvo along the hull length, not one point', () => {
    const parts = shipCollisionParts('battleship');
    let minY = Infinity; let maxY = -Infinity; let minX = Infinity; let maxX = -Infinity;
    for (const p of parts) for (const v of p) {
      minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
      minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
    }
    const along = maxY - minY >= maxX - minX ? 'y' : 'x';
    const length = along === 'y' ? maxY - minY : maxX - minX;
    const rng = seeded(42);
    const out = { aimLx: 0, aimLy: 0 };
    const coords: number[] = [];
    for (let i = 0; i < 20; i++) {
      pickMissileAimOffset('battleship', rng, out);
      coords.push(along === 'y' ? out.aimLy : out.aimLx);
    }
    expect(Math.max(...coords) - Math.min(...coords)).toBeGreaterThan(length * 0.4);
  });

  it('is deterministic for the same rng seed', () => {
    const a = { aimLx: 0, aimLy: 0 };
    const b = { aimLx: 0, aimLy: 0 };
    pickMissileAimOffset('battleship', seeded(3), a);
    pickMissileAimOffset('battleship', seeded(3), b);
    expect(a).toEqual(b);
  });
});

describe('aimOffsetX / aimOffsetY', () => {
  it('turns the local offset by the target heading', () => {
    expect(aimOffsetX(10, 0, 0)).toBeCloseTo(10);
    expect(aimOffsetY(10, 0, 0)).toBeCloseTo(0);
    expect(aimOffsetX(10, 0, Math.PI / 2)).toBeCloseTo(0);
    expect(aimOffsetY(10, 0, Math.PI / 2)).toBeCloseTo(10);
    expect(aimOffsetX(0, 10, Math.PI / 2)).toBeCloseTo(-10);
  });
});
