/**
 * The one hunt-scoop-home step (robot harvesters and raid parties, F6 R5):
 * full → home; a pod → scoop it; else the prey; looked up lazily in order.
 */
import { describe, expect, it } from 'vitest';
import { lootRunPick } from './lootRun.js';

describe('lootRunPick', () => {
  const pod = { x: 1, y: 2 };
  const prey = { id: 'h', x: 3, y: 4 };

  it('goes home with its load, never looking for pod or prey', () => {
    let looked = 0;
    const r = lootRunPick(80, 100, 0.8, () => { looked++; return pod; }, () => { looked++; return prey; });
    expect(r).toEqual({ go: 'home' });
    expect(looked).toBe(0);
  });

  it('scoops a pod before it hunts (prey never searched)', () => {
    let hunted = false;
    expect(lootRunPick(10, 100, 0.8, () => pod, () => { hunted = true; return prey; })).toEqual({ go: 'pod', at: pod });
    expect(hunted).toBe(false);
  });

  it('hunts the prey when there is no pod, and has nothing to do otherwise', () => {
    expect(lootRunPick(0, 100, 0.8, () => null, () => prey)).toEqual({ go: 'prey', at: prey });
    expect(lootRunPick(50, 100, 0.8, () => null, () => null)).toEqual({ go: 'none' });
  });
});
