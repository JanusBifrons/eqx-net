/**
 * Sound spike: where a sound sits relative to the listener (the camera).
 *
 * The listener is the camera centre. Distance is measured in "view halves"
 * (the world distance from the screen centre to its side edge), so the same
 * fight sounds the same at any zoom: a ship at the screen edge is always one
 * view-half away. Anything on screen plays at full volume whatever the zoom
 * (owner: a 1 km gun on screen is max volume); past the screen edge it falls
 * smoothly to silence at the sound's `radius` (in view halves). Busy wide
 * views are kept clear by the voice caps and the hero duck, not by distance.
 *
 * Stereo only (Howler `stereo()`): left/right from screen x. No HRTF.
 */

/** Inside this many view-halves (the screen edge, plus a margin for a big hull's ends) a sound plays at full gain. */
export const FULL_GAIN_HALVES = 1.1;
/** Pan never goes fully hard left/right: one-ear sounds tire on headphones. */
export const MAX_PAN = 0.8;

export interface Listener { x: number; y: number; half: number }

/** 0..1 gain for a sound at (x, y) with the given radius (view halves). */
export function distanceGain(l: Listener, x: number, y: number, radius: number): number {
  if (radius <= 0) return 1; // UI sounds: not placed in the world
  const half = l.half > 1 ? l.half : 1;
  const d = Math.hypot(x - l.x, y - l.y) / half;
  if (d <= FULL_GAIN_HALVES) return 1;
  if (d >= radius) return 0;
  const t = (d - FULL_GAIN_HALVES) / (radius - FULL_GAIN_HALVES);
  const k = 1 - t;
  return k * k; // quadratic: a quick drop past the screen edge, a long quiet tail
}


/** -MAX_PAN..MAX_PAN from the sound's screen x. */
export function panFor(l: Listener, x: number): number {
  const half = l.half > 1 ? l.half : 1;
  const p = (x - l.x) / half;
  return (p < -1 ? -1 : p > 1 ? 1 : p) * MAX_PAN;
}
