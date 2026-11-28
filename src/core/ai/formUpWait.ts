/**
 * Form up, then go (formations F3): the squad leader-wait. The leader of a
 * group Move holds until every follower is on its FORMATION SLOT (within
 * `FORM_UP_SLOT_TOL_MUL` spacings), then flies; on the way it holds again if
 * a follower falls `FORM_UP_REGROUP_MUL` spacings behind. A time budget
 * (`FORM_UP_TIMEOUT_MUL` × the time the farthest follower needs at the group
 * pace, set at the first check) ends the waiting for good, so a stuck ship
 * never freezes the group. Pure state + numbers: the caller measures the
 * worst follower-to-slot gap and turns "hold" into the leader's speed.
 * Allocation-free (#14): one record per group, reset in place.
 */
import { FORM_UP_REGROUP_MUL, FORM_UP_SLOT_TOL_MUL, FORM_UP_TIMEOUT_MUL } from './hostileDroneTuning.js';

export interface FormUpWait {
  /** The leader is holding for the followers. */
  holding: boolean;
  /** Game ms spent holding so far (this Move). */
  waitedMs: number;
  /** The wait's budget in game ms; < 0 until the first check. */
  budgetMs: number;
  /** Game time of the last check (NaN before the first). */
  lastMs: number;
}

export function makeFormUpWait(): FormUpWait {
  return { holding: true, waitedMs: 0, budgetMs: -1, lastMs: NaN };
}

/** A fresh group Move: wait for the followers again, with a new budget. */
export function beginFormUp(w: FormUpWait): void {
  w.holding = true;
  w.waitedMs = 0;
  w.budgetMs = -1;
  w.lastMs = NaN;
}

/**
 * One check. `maxGap` = the worst follower-to-slot distance (u; < 0 = none
 * could be read), `spacing` = the formation spacing (u), `paceSpeed` = the
 * group pace (u/s). `gapSpacings` (optional): the worst follower gap in
 * units of THAT follower's own spacing (a mixed group: a fighter is on its
 * slot within a fighter spacing, not a battleship's); absent = `maxGap /
 * spacing`. `turning` (optional): the leader is still turning onto the
 * travel heading (`FORM_UP_TURN_COS`): it does not hold and the budget is
 * not spent, but the wait is not over (it holds after the turn if the
 * followers are still off their slots). Returns true while the leader
 * should hold.
 */
export function stepFormUp(
  w: FormUpWait, nowMs: number, maxGap: number, spacing: number, paceSpeed: number, gapSpacings = maxGap / spacing,
  turning = false,
): boolean {
  if (paceSpeed <= 0 || maxGap < 0) { w.holding = false; w.lastMs = nowMs; return false; }
  if (w.budgetMs < 0) w.budgetMs = FORM_UP_TIMEOUT_MUL * (maxGap / paceSpeed) * 1000;
  if (turning) {
    w.lastMs = nowMs;
    if (w.holding && gapSpacings <= FORM_UP_SLOT_TOL_MUL) w.holding = false;
    return false;
  }
  if (w.holding && w.lastMs === w.lastMs) w.waitedMs += nowMs - w.lastMs;
  w.lastMs = nowMs;
  const spent = w.waitedMs >= w.budgetMs;
  if (w.holding) {
    if (spent || gapSpacings <= FORM_UP_SLOT_TOL_MUL) w.holding = false;
  } else if (!spent && gapSpacings > FORM_UP_REGROUP_MUL) w.holding = true;
  return w.holding;
}
