/**
 * Sensors S3a: locks need your side to see the target (CLAUDE.md #19, owner
 * 2026-12-01). ONE predicate for the server (`SensorSubsystem.lockTrackable`,
 * fed into the shared `stepLock`) and the client (`sensorLockSight.ts`: the
 * lock line, the Lock action, `lockSelected`) (#15).
 * Guide: docs/architecture/sensors.md "Locks".
 *
 *  - A lock may START (and an unfinished one keep building) only on a target
 *    the locker's side SEES or sees FADING. GONE fails it.
 *  - A COMPLETED lock is itself a sensor: the server marks its target SEEN
 *    for the locker's whole side each beat while it holds, so it never goes
 *    GONE under its own lock.
 *  - Only contacts are sensed: neutral terrain (rocks, pods, wreck pieces,
 *    `isTerrainLockKind`) is never on a picture and is always lockable.
 *  - Switch off (`sensors` room flag): every target is trackable, as before.
 */
import { codeAgeSec, codeState } from './sensorWire.js';
import { FADE_SECONDS, SENSOR_FADING, SENSOR_GONE, SENSOR_SEEN, type SensorState } from './spotting.js';

/** May a lock start on (or keep building toward) a contact in `state`? */
export function canLockState(state: SensorState): boolean {
  return state === SENSOR_SEEN || state === SENSOR_FADING;
}

/**
 * The state a received wire `code` stands for `elapsedSec` game seconds after
 * its list arrived (the client's live read): SEEN holds until the next beat;
 * a FADING age counts up and turns GONE at `FADE_SECONDS`, as the server's
 * `contactState` does.
 */
export function liveCodeState(code: number | undefined, elapsedSec: number): SensorState {
  const st = codeState(code);
  if (st !== SENSOR_FADING) return st;
  return codeAgeSec(code!) + elapsedSec < FADE_SECONDS ? SENSOR_FADING : SENSOR_GONE;
}
