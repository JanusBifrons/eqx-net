/**
 * Why a weapon group is not firing: one code per refusal of the real fire
 * gates (`PlayerFireResolver.fireCore`, its mount check
 * `FireControlLocks.mountFireHold`). The server records the code where the gate
 * refuses, so the log and (later) the Command readout read the same answer
 * the gate gave and never re-derive it (#15).
 *
 * Wire format: the index is the code. APPEND ONLY.
 *
 * The mount codes (`no_lock` .. `friendly_in_line`) are ordered from furthest
 * to closest to firing: a group whose mounts all refuse reports the highest
 * code any mount gave (the one nearest to shooting).
 */
export const FIRE_HOLD_REASONS = [
  'firing',
  'no_guns',
  'no_lock',
  'out_of_reach',
  'off_bearing',
  'line_blocked',
  'friendly_in_line',
  'reloading',
  'no_energy',
  'charging',
] as const;

export type FireHoldReason = (typeof FIRE_HOLD_REASONS)[number];

/** The code (index into {@link FIRE_HOLD_REASONS}) of each reason. */
export const FIRE_HOLD = {
  firing: 0,
  noGuns: 1,
  noLock: 2,
  outOfReach: 3,
  offBearing: 4,
  lineBlocked: 5,
  friendlyInLine: 6,
  reloading: 7,
  noEnergy: 8,
  /** A charge weapon is winding up (or holds a full charge): it fires by
   *  itself when the charge completes and its mount bears. */
  charging: 9,
} as const;

export type FireHoldCode = (typeof FIRE_HOLD)[keyof typeof FIRE_HOLD];
