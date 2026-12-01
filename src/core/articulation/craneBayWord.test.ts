/** Freight dock D3: the bay word follows the arm's clip and cargo, else the ship on the bay. */
import { describe, expect, it } from 'vitest';
import { BAY_DOCKED, BAY_FREE, BAY_LOADING, BAY_UNLOADING, BAY_WORD_TEXT, craneBayWord } from './craneBayWord.js';
import { CRANE_CARGO_BOTH, CRANE_CARGO_IN, CRANE_CARGO_OUT } from './craneCargo.js';
import { craneBayFor } from './craneRig.js';

describe('craneBayWord', () => {
  const bay = craneBayFor('freight_dock')!;
  const arm = bay.arms[0]!;

  it('has four words', () => {
    expect(BAY_WORD_TEXT).toEqual(['FREE', 'DOCKED', 'UNLOADING', 'LOADING']);
  });

  it('no clip: DOCKED with a ship on the bay, else FREE', () => {
    expect(craneBayWord(bay, null, 0, undefined, undefined, false)).toBe(BAY_FREE);
    expect(craneBayWord(bay, null, 0, undefined, undefined, true)).toBe(BAY_DOCKED);
  });

  it('reach shows the first move: unload first on a mixed dock', () => {
    expect(craneBayWord(bay, arm.reachClip, 3, 0, CRANE_CARGO_IN, false)).toBe(BAY_UNLOADING);
    expect(craneBayWord(bay, arm.reachClip, 3, 0, CRANE_CARGO_OUT, false)).toBe(BAY_LOADING);
    expect(craneBayWord(bay, arm.reachClip, 3, 0, CRANE_CARGO_BOTH, false)).toBe(BAY_UNLOADING);
  });

  it('hold on a mixed dock unloads, then loads; past the end keeps the last move', () => {
    expect(craneBayWord(bay, arm.holdClip, 0, 100, CRANE_CARGO_BOTH, true)).toBe(BAY_UNLOADING);
    expect(craneBayWord(bay, arm.holdClip, 99, 100, CRANE_CARGO_BOTH, true)).toBe(BAY_LOADING);
    expect(craneBayWord(bay, arm.holdClip, 500, 100, CRANE_CARGO_BOTH, true)).toBe(BAY_LOADING);
  });

  it('retract or no cargo falls back to the ship test', () => {
    expect(craneBayWord(bay, arm.retractClip, 0, 0, CRANE_CARGO_IN, true)).toBe(BAY_DOCKED);
    expect(craneBayWord(bay, arm.retractClip, 0, 0, CRANE_CARGO_IN, false)).toBe(BAY_FREE);
    expect(craneBayWord(bay, arm.holdClip, 5, 100, 0, true)).toBe(BAY_DOCKED);
    expect(craneBayWord(bay, 'other-clip', 5, 100, CRANE_CARGO_IN, false)).toBe(BAY_FREE);
  });
});
