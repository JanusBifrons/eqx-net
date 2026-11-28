/**
 * Form up, then go (formations F3): the squad leader-wait holds the leader
 * until every follower is on its FORMATION SLOT (within
 * `FORM_UP_SLOT_TOL_MUL` spacings), or the wait's time budget runs out (so a
 * stuck ship never freezes the group). Budget = `FORM_UP_TIMEOUT_MUL` × the
 * time the farthest follower needs at the group pace (at least one spacing).
 */
import { describe, it, expect } from 'vitest';
import { beginFormUp, makeFormUpWait, stepFormUp } from './formUpWait.js';
import { FORM_UP_REGROUP_MUL, FORM_UP_SLOT_TOL_MUL, FORM_UP_TIMEOUT_MUL } from './hostileDroneTuning.js';

const SPACING = 150;
const PACE = 100; // u/s

describe('formUpWait — the squad leader-wait (formations F3)', () => {
  it('holds while a follower is off its slot and ends once all are on their slots', () => {
    const w = makeFormUpWait();
    beginFormUp(w);
    expect(stepFormUp(w, 0, 2000, SPACING, PACE), 'scattered: the leader waits').toBe(true);
    expect(stepFormUp(w, 500, 800, SPACING, PACE)).toBe(true);
    // Just outside the tolerance: still waiting.
    expect(stepFormUp(w, 1000, FORM_UP_SLOT_TOL_MUL * SPACING + 1, SPACING, PACE)).toBe(true);
    // On the slots: go.
    expect(stepFormUp(w, 1500, FORM_UP_SLOT_TOL_MUL * SPACING * 0.5, SPACING, PACE), 'formed: the leader goes').toBe(false);
    // Small drift on the way is not a new wait.
    expect(stepFormUp(w, 2000, FORM_UP_SLOT_TOL_MUL * SPACING * 2, SPACING, PACE)).toBe(false);
    // Badly strung out again: wait again.
    expect(stepFormUp(w, 2500, FORM_UP_REGROUP_MUL * SPACING + 1, SPACING, PACE)).toBe(true);
  });

  it('ends on the timeout when a follower never reaches its slot', () => {
    const w = makeFormUpWait();
    beginFormUp(w);
    const gap = 3000;
    const budgetMs = FORM_UP_TIMEOUT_MUL * (gap / PACE) * 1000;
    expect(stepFormUp(w, 0, gap, SPACING, PACE)).toBe(true);
    expect(stepFormUp(w, budgetMs * 0.9, gap, SPACING, PACE), 'still inside the budget').toBe(true);
    expect(stepFormUp(w, budgetMs + 1, gap, SPACING, PACE), 'stuck ship: go anyway').toBe(false);
    // The budget is spent: no new wait on this Move.
    expect(stepFormUp(w, budgetMs + 500, gap, SPACING, PACE)).toBe(false);
  });

  it('the budget comes from the first gap and the pace; a fresh Move resets it', () => {
    const w = makeFormUpWait();
    beginFormUp(w);
    const gap = FORM_UP_SLOT_TOL_MUL * SPACING + 10;
    const budgetMs = FORM_UP_TIMEOUT_MUL * (gap / PACE) * 1000;
    expect(stepFormUp(w, 0, gap, SPACING, PACE)).toBe(true);
    expect(stepFormUp(w, budgetMs - 1, gap, SPACING, PACE)).toBe(true);
    expect(stepFormUp(w, budgetMs + 1, gap, SPACING, PACE)).toBe(false);
    beginFormUp(w);
    expect(stepFormUp(w, budgetMs + 2, 2000, SPACING, PACE), 'new Move: waits again').toBe(true);
  });

  it('no pace (or no followers to read) never holds', () => {
    const w = makeFormUpWait();
    beginFormUp(w);
    expect(stepFormUp(w, 0, 2000, SPACING, 0)).toBe(false);
    beginFormUp(w);
    expect(stepFormUp(w, 0, -1, SPACING, PACE)).toBe(false);
  });

  it('a leader still turning onto the heading never holds, nor spends the budget; round, it holds if still scattered', () => {
    const w = makeFormUpWait();
    beginFormUp(w);
    const gap = 3000;
    const budgetMs = FORM_UP_TIMEOUT_MUL * (gap / PACE) * 1000;
    expect(stepFormUp(w, 0, gap, SPACING, PACE, gap / SPACING, true), 'turning: goes').toBe(false);
    expect(stepFormUp(w, budgetMs * 2, gap, SPACING, PACE, gap / SPACING, true)).toBe(false);
    expect(stepFormUp(w, budgetMs * 2 + 500, gap, SPACING, PACE), 'round, scattered: holds (budget unspent)').toBe(true);
    // Followers formed during the turn: no hold once round.
    beginFormUp(w);
    expect(stepFormUp(w, 0, gap, SPACING, PACE, gap / SPACING, true)).toBe(false);
    expect(stepFormUp(w, 500, 10, SPACING, PACE, 10 / SPACING, true)).toBe(false);
    expect(stepFormUp(w, 1000, 2 * SPACING, SPACING, PACE), 'formed while turning: goes').toBe(false);
  });
});
