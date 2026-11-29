/**
 * Structure shapes SCAP: the Capital's keep is solid out to ~575 u, so its
 * hover-drop zone reaches into the yard inside the ring wall, where a ship
 * that came in through a gate can hold. `depositRangeOf` uses it once the
 * Capital's B shape is live; until then the old 400 u range stands.
 */
import { describe, expect, it } from 'vitest';
import { CAPITAL_GATE_DEG, CAPITAL_KEEP_RADIUS, CAPITAL_WALL_INNER_RADIUS } from '../../shared-types/structureKinds/capitalFortress.js';
import { structureBParts } from '../../shared-types/structureKinds/outline.js';
import { convexParts } from '../../core/geometry/shipHullDecomp.js';
import { STRUCTURE_B_SHAPES_LIVE } from '../../shared-types/structureKinds.js';
import { CAPITAL_DEPOSIT_RANGE, DEPOSIT_RANGE, depositRangeOf } from './storageReach.js';

function insideConvex(x: number, y: number, poly: ReadonlyArray<{ x: number; y: number }>): boolean {
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    if ((q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x) < 0) return false;
  }
  return true;
}

describe('Capital drop zone (structure shapes SCAP)', () => {
  it('reaches DEPOSIT_RANGE past the keep, and stays inside the ring wall', () => {
    expect(depositRangeOf('capital')).toBe(STRUCTURE_B_SHAPES_LIVE.has('capital') ? CAPITAL_DEPOSIT_RANGE : DEPOSIT_RANGE);
    expect(CAPITAL_DEPOSIT_RANGE).toBeGreaterThanOrEqual(CAPITAL_KEEP_RADIUS + DEPOSIT_RANGE);
    expect(CAPITAL_DEPOSIT_RANGE).toBeLessThan(CAPITAL_WALL_INNER_RADIUS);
    expect(depositRangeOf('cargo_bay')).toBe(DEPOSIT_RANGE);
  });

  it('on each gate line, a stretch of open yard lies in the drop zone', () => {
    const parts = structureBParts('capital')!.flatMap((p) => convexParts(p) ?? []);
    for (const deg of CAPITAL_GATE_DEG) {
      const a = (deg * Math.PI) / 180;
      let open = 0;
      for (let r = 0; r <= CAPITAL_DEPOSIT_RANGE; r += 10) {
        const x = Math.cos(a) * r, y = Math.sin(a) * r;
        if (!parts.some((p) => insideConvex(x, y, p))) open += 10;
      }
      expect(open, `gate ${deg}`).toBeGreaterThanOrEqual(400);
    }
  });
});
