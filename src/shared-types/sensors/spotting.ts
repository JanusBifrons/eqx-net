/**
 * Spotting rule (sensors plan, slice S1a). ONE shared source for the server
 * picture (`src/server/sensors/SensorPicture.ts`) and, later, the client's
 * reasoning about it (#15). Guide: docs/architecture/sensors.md.
 *
 *  - Distance is to the target's hull EDGE: centre distance minus the
 *    target's radius, floored at 0 (`edgeDistance`).
 *  - Inside any friendly EYE range (`eyeRangeFor`) spotting is CERTAIN
 *    (`withinEye`).
 *  - Beyond that, out to `detectionRange(radar, signature)` (linear, never
 *    capped), each beat rolls ONE die per (side, target) with
 *    `spotChance(signature)`.
 *  - A target spotted this beat is SEEN; one seen within `FADE_SECONDS` of
 *    game time is FADING; otherwise (or never seen) GONE.
 *
 * Pure, allocation-free.
 */
import { REFERENCE_SIGNATURE } from './sensorRanges.js';

/** One sensor beat, in GAME milliseconds (#20): the picture is rebuilt this
 *  often and the die rolled once per (side, target) per beat. */
export const SENSOR_BEAT_MS = 1000;

/** Seconds of game time a lost contact stays FADING before it is GONE. */
export const FADE_SECONDS = 10;

/** Contact states, as small integers (no per-call allocation). */
export const SENSOR_SEEN = 0;
export const SENSOR_FADING = 1;
export const SENSOR_GONE = 2;
export type SensorState = typeof SENSOR_SEEN | typeof SENSOR_FADING | typeof SENSOR_GONE;

/** Distance (u) from a sensor at centre distance `centreDistance` to the
 *  target's hull edge: never below 0 (the sensor is inside the hull). */
export function edgeDistance(centreDistance: number, targetRadius: number): number {
  const d = centreDistance - targetRadius;
  return d > 0 ? d : 0;
}

/** Certain spotting: the target's edge is inside the eye range. */
export function withinEye(eyeRange: number, edgeDist: number): boolean {
  return edgeDist <= eyeRange;
}

/**
 * Chance a target of `signature` is spotted on one beat, when it is beyond
 * every friendly eye but inside some friendly radar's `detectionRange`:
 * `s / (s + 1)` with `s = signature / REFERENCE_SIGNATURE`. A fighter-sized
 * target rolls 1/2; a battleship (s ≫ 1) is all but certain; a tiny one rare.
 */
export function spotChance(signature: number): number {
  const s = signature / REFERENCE_SIGNATURE;
  return s > 0 ? s / (s + 1) : 0;
}

/**
 * Is a target spotted this beat? The dice are only for ACQUIRING a contact:
 *  - inside a friendly eye: certain;
 *  - inside some friendly detection range and SEEN on the previous beat: held,
 *    no roll (a locked frigate at 1.6 km never flickers);
 *  - inside detection range, not held: `roll < chance` (`roll` in [0, 1));
 *  - outside every detection range: not spotted (it starts FADING).
 * Callers may skip drawing `roll` when it is not needed (`needsRoll`).
 */
export function spotOutcome(
  inEye: boolean, inDetection: boolean, wasSeenLastBeat: boolean, roll: number, chance: number,
): boolean {
  if (inEye) return true;
  if (!inDetection) return false;
  if (wasSeenLastBeat) return true;
  return roll < chance;
}

/** Whether `spotOutcome` reads its `roll` (an acquisition attempt). */
export function needsRoll(inEye: boolean, inDetection: boolean, wasSeenLastBeat: boolean): boolean {
  return !inEye && inDetection && !wasSeenLastBeat;
}

/** The state of a contact last spotted at `lastSeenMs` (NaN = never),
 *  `spottedThisBeat` true when the latest beat spotted it, at `nowMs`. */
export function contactState(lastSeenMs: number, spottedThisBeat: boolean, nowMs: number): SensorState {
  if (spottedThisBeat) return SENSOR_SEEN;
  if (!(lastSeenMs === lastSeenMs)) return SENSOR_GONE; // NaN: never seen
  return (nowMs - lastSeenMs) < FADE_SECONDS * 1000 ? SENSOR_FADING : SENSOR_GONE;
}
