/**
 * Sensors S4: the "locked by an unseen ship" bearing (#15: one codec for both
 * sides). In a sensors room the server names a locker only when the pilot's
 * side can see it (SEEN or FADING); for one it cannot see it sends just the
 * DIRECTION, quantised to `LOCKED_BY_BEARING_STEPS` steps, on the own-ship
 * `lockedByB` key. No id ever rides with it, so the client learns nothing
 * but "something over there has a lock on you".
 *
 * Bearing convention: game space, radians, `atan2(locker.y - pilot.y,
 * locker.x - pilot.x)` (y up). Guide: docs/architecture/sensors.md.
 */

/** Steps in a full turn (~5.6° each): enough for an edge-radar tick, too
 *  coarse to pin a far locker down. */
export const LOCKED_BY_BEARING_STEPS = 64;

const TAU = Math.PI * 2;

/** Server: a bearing (radians, any range) → its wire step `0..STEPS-1`. */
export function encodeLockedByBearing(rad: number): number {
  const q = Math.round((rad / TAU) * LOCKED_BY_BEARING_STEPS) % LOCKED_BY_BEARING_STEPS;
  return q < 0 ? q + LOCKED_BY_BEARING_STEPS : q;
}

/** Client: a wire step → its bearing in radians, `[0, 2π)`. */
export function decodeLockedByBearing(q: number): number {
  return (q / LOCKED_BY_BEARING_STEPS) * TAU;
}
