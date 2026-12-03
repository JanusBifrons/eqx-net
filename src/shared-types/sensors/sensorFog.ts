/**
 * Sensors S2: the client fog rule. ONE pure predicate for the world, the edge
 * radar, the labels and the Contacts list (via `src/client/sensors/
 * sensorFogView.ts`). Guide: docs/architecture/sensors.md "S2 client fog".
 *
 * Fogged = an enemy MOVER (another side's ship, sub-cap, capital or swarm
 * drone; capital hulls joined at S9, M5's ship step). Own and
 * allied entities, projectiles and FX are never fogged. Another side's
 * structures are fogged from client memory instead (S8, `fogOfStructure`:
 * remembered = drawn stale, never seen = hidden; a broadcasting main building,
 * S9, always live). With the
 * room's sensors switch off everything draws LIVE (pixel-identical).
 */
import { codeAgeSec, codeState } from './sensorWire.js';
import { FADE_SECONDS, SENSOR_FADING, SENSOR_SEEN } from './spotting.js';

/** Draw the live entity, as today. */
export const FOG_LIVE = 0;
/** Draw a ghost: frozen pip at the last-seen pose + a "could be here" ring. */
export const FOG_GHOST = 1;
/** Draw nothing. */
export const FOG_HIDDEN = 2;
export type FogDraw = typeof FOG_LIVE | typeof FOG_GHOST | typeof FOG_HIDDEN;

/** Largest "could be here" ring radius (u): 4 km, past which it says nothing. */
export const GHOST_RING_MAX = 4000;
/** A ghost pip's alpha at the moment it starts fading. */
export const GHOST_ALPHA_START = 0.8;
/** S8: a remembered (stale) enemy structure's alpha while it is unseen. It
 *  does not fade: the memory holds until the side sees the spot again. */
export const STALE_STRUCTURE_ALPHA = 0.45;
/** S8: the grey-blue wash on everything a remembered structure draws (its
 *  silhouette, its deck paint and plates): the art's own colours read "live". */
export const STALE_STRUCTURE_TINT = 0x7f8a99;

/**
 * How to draw an entity whose last received code is `code` (undefined = not
 * in the picture), `elapsedSec` game seconds after that list arrived.
 */
export function sensorFogDraw(sensorsOn: boolean, fogged: boolean, code: number | undefined, elapsedSec: number): FogDraw {
  if (!sensorsOn || !fogged) return FOG_LIVE;
  const st = codeState(code);
  if (st === SENSOR_SEEN) return FOG_LIVE;
  if (st === SENSOR_FADING && codeAgeSec(code!) + elapsedSec < FADE_SECONDS) return FOG_GHOST;
  return FOG_HIDDEN;
}

/** Drawn at all (live or as a ghost). */
export function isDrawnUnderSensors(draw: FogDraw): boolean {
  return draw !== FOG_HIDDEN;
}

/** The "could be here" ring: last speed × age, at least the hull, capped. */
export function ghostRingRadius(speed: number, ageSec: number, hullRadius: number): number {
  const r = speed * (ageSec > 0 ? ageSec : 0);
  const capped = r < GHOST_RING_MAX ? r : GHOST_RING_MAX;
  return capped > hullRadius ? capped : hullRadius;
}

/** A ghost's alpha: fades linearly to 0 over `FADE_SECONDS`. */
export function ghostAlpha(ageSec: number): number {
  const t = (ageSec > 0 ? ageSec : 0) / FADE_SECONDS;
  return t >= 1 ? 0 : GHOST_ALPHA_START * (1 - t);
}
