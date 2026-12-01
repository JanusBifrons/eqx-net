/**
 * Sensor ranges (sensors plan, slice S0). ONE shared source, read by the
 * server (authority) and the client (prediction, HUD) alike (#15):
 *
 *  - RADAR range: `roleSensorRange(role, fireRange)`, the AI pilot's sighting
 *    range (moved here from `core/ai/tactics/roleProfiles.ts`, which
 *    re-exports it). Per-role multiplier × the hull's fire range, floored at
 *    `ON_SIGHT_ENGAGE_RANGE` (`allegiances.ts`).
 *  - EYE range: `eyeRangeFor(kind, mode)`, the radius (u) of the circle the
 *    flying view can show around its own ship at today's zoom-out limit.
 *  - DETECTION: `detects(range, signature, distance)`: a range scaled by the
 *    target's lock signature (`signatureFor`) relative to a fighter's.
 *
 * Pure: no gameplay reads these yet except the existing radar-range callers.
 */

import { ON_SIGHT_ENGAGE_RANGE } from '../allegiances.js';
import { NAVAL_RANGE, type NavalRangeMode } from '../combat/navalRange.js';
import { signatureFor } from '../combat/lockProfile.js';
import { FIGHTER } from '../shipKinds/fighters.js';
import type { AiRole } from '../shipKinds/types.js';
import { GAMEPLAY_MIN_ZOOM, gunneryViewHalfExtent, hullZoomFactor, type ZoomKind } from '../shipScale/tuning.js';

export { ON_SIGHT_ENGAGE_RANGE };

// ---------------------------------------------------------------- radar range

/** Radar range = this × the ship's fire range (floored at
 *  `ON_SIGHT_ENGAGE_RANGE`). `RoleProfile.sensorRangeMul` reads this table. */
export const ROLE_SENSOR_RANGE_MUL: Readonly<Record<AiRole, number>> = Object.freeze({
  scout: 5, // wide eyes: sees far, harasses, runs early
  interceptor: 4,
  fighter: 3.5,
  gunship: 3,
  missileBoat: 2,
  capital: 1.5, // fire range is already the main battery's reach, so 1.5× is far
  robot: 3.5,
  civilian: 2,
});

/** Sensor range (world units) for a ship of `role` whose fire range is
 *  `fireRange`. Floored at `ON_SIGHT_ENGAGE_RANGE` so the cap never drops a
 *  contact the on-sight stance would engage. */
export function roleSensorRange(role: AiRole, fireRange: number): number {
  const r = ROLE_SENSOR_RANGE_MUL[role] * fireRange;
  return r > ON_SIGHT_ENGAGE_RANGE ? r : ON_SIGHT_ENGAGE_RANGE;
}

// ------------------------------------------------------------------ eye range

/** Half the SHORTER side, in CSS px, of the reference flying view: a Pixel 7
 *  held sideways (915 × 412), the phone the game is tuned for. The eye range
 *  is the circle that fits the view (the camera is north-up, so a contact may
 *  lie in any direction): the shorter half, as `zoomFloorForView` fits a
 *  capital's gun reach. A screen-free constant, so both sides agree (#15). */
export const EYE_VIEW_HALF_PX = 206;

/**
 * Eye range (u): the radius of the circle the flying view of `kind` can show
 * at its zoom-out limit on the reference view (`EYE_VIEW_HALF_PX`).
 *
 * Mirrors `zoomFloorForView`: the floor is the hull floor
 * `GAMEPLAY_MIN_ZOOM / hullZoomFactor`, lowered for a capital in `real` naval
 * mode until the short half shows `gunneryViewHalfExtent` exactly. So:
 *  - the per-hull FLOOR, `EYE_VIEW_HALF_PX × hullZoomFactor / GAMEPLAY_MIN_ZOOM`,
 *    is what every hull sees at the hull floor (~1,373 u for every sub-cap; a
 *    big capital's `hullZoomFactor` widens it). It covers unarmed hulls, for
 *    which `gunneryViewHalfExtent` is 0;
 *  - a capital in `real` mode sees its gun reach (`gunneryViewHalfExtent`, the
 *    circle the live camera fits to the short side) when that is further.
 * `mode` defaults to this process's `NAVAL_RANGE`, which the server stamps on
 * every welcome and the client checks, so both sides pass the same value.
 */
export function eyeRangeFor(kind: ZoomKind, mode: NavalRangeMode = NAVAL_RANGE): number {
  const hullFloor = (EYE_VIEW_HALF_PX * hullZoomFactor(kind)) / GAMEPLAY_MIN_ZOOM;
  const gun = gunneryViewHalfExtent(kind, mode);
  return gun > hullFloor ? gun : hullFloor;
}

// ------------------------------------------------------------------ detection

/** The signature a sensor range is quoted for: a fighter's (`signatureFor`,
 *  i.e. its hull radius at this ship scale). A fighter-sized target is seen at
 *  exactly the sensor's range; a hull with twice the signature at twice it. */
export const REFERENCE_SIGNATURE = signatureFor(FIGHTER);

/** The distance (u) at which a sensor of `sensorRange` sees a target of
 *  `targetSignature`: linear in signature ÷ `REFERENCE_SIGNATURE`. */
export function detectionRange(sensorRange: number, targetSignature: number): number {
  return (sensorRange * targetSignature) / REFERENCE_SIGNATURE;
}

/** Whether a sensor of `sensorRange` sees a target of `targetSignature` at
 *  `distance` (inclusive at the edge). */
export function detects(sensorRange: number, targetSignature: number, distance: number): boolean {
  return distance <= detectionRange(sensorRange, targetSignature);
}

/** As `detects`, on a squared distance (hot loops: no sqrt, no allocation). */
export function detectsSq(sensorRange: number, targetSignature: number, distanceSq: number): boolean {
  const r = detectionRange(sensorRange, targetSignature);
  return distanceSq <= r * r;
}
