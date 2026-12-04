/**
 * Shots from the dark, slice C (sensors rooms only). Guide:
 * docs/architecture/sensors.md "Shots from the dark — slice C".
 *
 * A shot whose shooter is GONE for a side is still sent to that side while
 * the SHOT itself is inside one of the side's (or an ally's) eyes plus
 * `SHOT_SIGHT_MARGIN_U`, with its owner masked as `HIDDEN_SHOOTER`, so it is
 * drawn without the shooter ever being named. Shared (#15): the client reads
 * the sentinel as "a shooter you cannot see".
 */
import { SENSOR_BEAT_MS } from './spotting.js';

/** The owner id a masked shot carries: never a real id (record ids, pilot
 *  ids, hull keys and `swarm-<n>` wire ids are never `'?'`). */
export const HIDDEN_SHOOTER = '?';

/** The fastest hull's top speed (u/s) the margin is sized for (950 u/s, a
 *  heavy-class hull, rounded up). */
const EYE_DRIFT_SPEED_U_PER_S = 1000;

/**
 * Margin (u) added to the eye ranges for the shot-in-sight test. The eyes
 * are the last beat's: an eye can move up to one beat's travel of the
 * fastest hull before the next beat, so a shot just inside a live eye may
 * lie that far outside the beat's eye. The client trims a masked shot to its
 * live eyes, so the margin only costs bytes, never a leak of the shooter.
 */
export const SHOT_SIGHT_MARGIN_U = (EYE_DRIFT_SPEED_U_PER_S * SENSOR_BEAT_MS) / 1000;
