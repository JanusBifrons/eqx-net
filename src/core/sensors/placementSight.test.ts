/**
 * Sensors S11b: no placing buildings into fog. The shared rule (one source
 * for the server's placement check and the client ghost, #15).
 */
import { describe, expect, it } from 'vitest';
import { EyeCircles, outOfSight, structureEyeRange } from './placementSight.js';
import { structureSenses } from './kindSenses.js';
import { placementRejection, placementRejectionNotice } from '../structures/placementRules.js';
import { BatchPlacementChecker, batchPlacementRejections } from '../structures/batchPlacement.js';
import { STRUCTURE_KINDS_LIST } from '../../shared-types/structureKinds.js';
import type { PlacementRejection } from '../structures/placementRules.js';

function eyesAt(...pts: [number, number, number][]): EyeCircles {
  const e = new EyeCircles();
  for (const [x, y, r] of pts) e.add(x, y, r);
  return e;
}

describe('placement sight (Sensors S11b)', () => {
  it('a structure eye is the sensor picture eye (structureSenses), every kind', () => {
    for (const k of STRUCTURE_KINDS_LIST) expect(structureEyeRange(k.id), k.id).toBe(structureSenses(k.id).eye);
  });

  it('covers: inside or on an eye circle, not past it', () => {
    const e = eyesAt([0, 0, 1000], [5000, 0, 500]);
    expect(e.count).toBe(2);
    expect(e.covers(0, 999)).toBe(true);
    expect(e.covers(1000, 0)).toBe(true);
    expect(e.covers(1001, 0)).toBe(false);
    expect(e.covers(5400, 0)).toBe(true);
    e.reset();
    expect(e.count).toBe(0);
    expect(e.covers(0, 0)).toBe(false);
  });

  it('no sight given (switch off): never out of sight', () => {
    expect(outOfSight(null, 'connector', 1e6, 1e6)).toBe(false);
    expect(outOfSight(undefined, 'connector', 1e6, 1e6)).toBe(false);
  });

  it('the first Capital: a side with no eyes at all may place it anywhere; nothing else', () => {
    const none = new EyeCircles();
    expect(outOfSight(none, 'capital', 1e5, 0)).toBe(false);
    expect(outOfSight(none, 'connector', 0, 0)).toBe(true);
    expect(outOfSight(none, 'solar', 0, 0)).toBe(true);
    // With an eye, the Capital needs sight like the rest.
    const one = eyesAt([0, 0, 1000]);
    expect(outOfSight(one, 'capital', 1e5, 0)).toBe(true);
    expect(outOfSight(one, 'capital', 500, 0)).toBe(false);
  });

  it('placementRejection: out of every eye = out-of-sight; inside = legal; no sight = legal', () => {
    const e = eyesAt([0, 0, 1000]);
    expect(placementRejection('connector', 500, 0, [], null, 0, false, null, e)).toBeNull();
    expect(placementRejection('connector', 3000, 0, [], null, 0, false, null, e)).toBe('out-of-sight');
    expect(placementRejection('connector', 3000, 0, [], null, 0, false, null, null)).toBeNull();
    expect(placementRejection('connector', 3000, 0, [])).toBeNull();
    expect(placementRejectionNotice('out-of-sight')).toMatch(/^Can't build here: /);
  });

  it('an overlap is still reported first (its reason wins)', () => {
    const e = new EyeCircles();
    const cap = { x: 9000, y: 0, radius: 600, kind: 'capital' };
    expect(placementRejection('solar', 9000, 0, [cap], null, 0, false, null, e)).toBe('overlap-structure');
  });

  it('a batch: an earlier Capital sees for the items after it (it lands built)', () => {
    const none = new EyeCircles();
    const checker = new BatchPlacementChecker();
    const items = [
      { kind: 'capital', x: 20_000, y: 0, rot: 0 },
      { kind: 'connector', x: 20_000 + 3000, y: 0, rot: 0 }, // past the Capital's footprint, inside its ~4.3 km eye
      { kind: 'connector', x: 20_000 + structureEyeRange('capital') + 500, y: 0, rot: 0 },
    ];
    const idx: number[] = [], code: PlacementRejection[] = [];
    batchPlacementRejections(checker, items, [], null, idx, code, undefined, none);
    expect(idx).toEqual([2]);
    expect(code).toEqual(['out-of-sight']);
    // A blueprint is no eye: a connector first sees for nothing.
    const items2 = [
      { kind: 'connector', x: 0, y: 0, rot: 0 },
      { kind: 'connector', x: 400, y: 0, rot: 0 },
    ];
    batchPlacementRejections(checker, items2, [], null, idx, code, undefined, none);
    expect(idx).toEqual([0, 1]);
    // Switch off (no sight): unchanged.
    batchPlacementRejections(checker, items, [], null, idx, code);
    expect(idx).toEqual([]);
  });

  it('allocates nothing once warm (#14)', () => {
    const e = eyesAt([0, 0, 1000]);
    for (let i = 0; i < 100; i++) e.add(i * 10, 0, 100);
    e.reset();
    const before = (e as unknown as { xyr: Float64Array }).xyr;
    for (let i = 0; i < 100; i++) e.add(i * 10, 0, 100);
    expect((e as unknown as { xyr: Float64Array }).xyr).toBe(before);
  });
});
