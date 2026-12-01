/**
 * Sound spike: where a sound sits relative to the listener (the camera).
 *
 * The listener is the camera centre. Distance is measured in "view halves"
 * (the world distance from the screen centre to its side edge), so the same
 * fight sounds the same at any zoom: a ship at the screen edge is always one
 * view-half away. Full volume inside the inner circle, then a smooth fall to
 * silence at the sound's `radius` (in view halves). Zooming far out also
 * turns the whole world down a little (`zoomGain`), so a wide view of a big
 * fight is not a wall of noise.
 *
 * Stereo only (Howler `stereo()`): left/right from screen x. No HRTF.
 */

/** Inside this many view-halves a sound plays at full gain. */
export const FULL_GAIN_HALVES = 0.6;
/** The view-half the game opens at in flight (world units); wider views are turned down. */
export const REF_VIEW_HALF = 900;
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

/** World turned down as the view widens past the opening zoom (never up). */
export function zoomGain(l: Listener): number {
  if (l.half <= REF_VIEW_HALF) return 1;
  return Math.pow(REF_VIEW_HALF / l.half, 0.35);
}

/** -MAX_PAN..MAX_PAN from the sound's screen x. */
export function panFor(l: Listener, x: number): number {
  const half = l.half > 1 ? l.half : 1;
  const p = (x - l.x) / half;
  return (p < -1 ? -1 : p > 1 ? 1 : p) * MAX_PAN;
}
