/**
 * Camera "look" (plan ordnance 4d, the missile row's FOCUS): a glide that
 * swings out to a fixed point, holds, and swings back to the ship. It rides
 * the one-shot glide (`Camera.glideTo` with `holdMs` > 0), so the camera
 * precedence (director > glide > follow > pan) is unchanged.
 *
 * Pure: the eased fraction of the way from the ship to the look point, or
 * -1 once the look is over (follow takes the camera back, already on the
 * ship because the return ends at fraction 0).
 */
export function lookProgress(elapsedMs: number, durMs: number, holdMs: number, ease: (t: number) => number): number {
  if (elapsedMs < durMs) return ease(elapsedMs / durMs);
  if (elapsedMs < durMs + holdMs) return 1;
  const t = (elapsedMs - durMs - holdMs) / durMs;
  return t >= 1 ? -1 : 1 - ease(t);
}
