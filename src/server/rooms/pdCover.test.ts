/**
 * `PdCover`: a point-defence gun sends a batch at a missile, then walks on
 * (owner take 10: "PDCs are effective, they should only let a few through").
 */
import { describe, expect, it } from 'vitest';
import { PD_SHARED_COST } from '../../core/combat/pointDefence.js';
import { PD_ROUNDS_PER_MISSILE, PdCover } from './pdCover.js';

describe('PdCover', () => {
  it('a missile another gun holds ranks farther; a free one does not', () => {
    const c = new PdCover();
    expect(c.cost('h', ['m1', null], 1, 'm1', 0)).toBe(PD_SHARED_COST);
    expect(c.cost('h', ['m1', null], 1, 'm2', 0)).toBe(1);
    expect(c.cost('h', ['m1', null], 0, 'm1', 0), 'its own target is not shared').toBe(1);
  });

  it('after its batch the gun lets go, and the missile is covered for the rounds\' flight', () => {
    const c = new PdCover();
    for (let k = 1; k < PD_ROUNDS_PER_MISSILE; k++) expect(c.shot('h', 2, 0, 'm1', 2, 100)).toBe(false);
    expect(c.shot('h', 2, 0, 'm1', 2, 100)).toBe(true);
    // Covered for every gun, itself too, until the rounds have flown.
    expect(c.cost('h', [null, null], 0, 'm1', 150)).toBe(PD_SHARED_COST);
    expect(c.cost('h', [null, null], 1, 'm1', 150)).toBe(PD_SHARED_COST);
    expect(c.cost('h', [null, null], 1, 'm1', 100 + 120 + 7)).toBe(1);
  });

  it('switching targets restarts the batch; forget drops the hull', () => {
    const c = new PdCover();
    for (let k = 1; k < PD_ROUNDS_PER_MISSILE; k++) c.shot('h', 1, 0, 'm1', 1, 0);
    expect(c.shot('h', 1, 0, 'm2', 1, 0)).toBe(false);
    c.forget('h');
    expect(c.cost('h', [null], 0, 'm2', 0)).toBe(1);
  });
});
