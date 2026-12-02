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

/**
 * Take-controls glide curve: cubic ease-in-out (zero slope at both ends, so the
 * camera neither lurches off the start nor brakes hard into the ship).
 * `t` in [0, 1] → eased fraction in [0, 1].
 */
export function glideEase(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** One glide frame's output: the world centre, and the zoom (0 = leave it). */
export interface GlideFrame { x: number; y: number; scale: number }

/**
 * The camera's one-shot glide (WS-A2) and look state: the centre eases from
 * `from` to `to` over `durMs`, driven by elapsed ms (never pose interpolation).
 * `toScale` > 0 also eases the zoom (log space). `holdMs` > 0 makes it a look:
 * out, hold, back to the ship (`lookProgress`). `Camera` owns one.
 */
export class OneShotGlide {
  active = false;
  private fromScale = 1;
  private toScale = 0;
  private fromX = 0;
  private fromY = 0;
  private toX = 0;
  private toY = 0;
  private durMs = 1;
  private elapsedMs = 0;
  private holdMs = 0;

  start(fromX: number, fromY: number, fromScale: number, toX: number, toY: number, durationMs: number, toScale: number, holdMs: number): void {
    this.fromX = fromX; this.fromY = fromY; this.fromScale = fromScale;
    this.toX = toX; this.toY = toY; this.toScale = toScale;
    this.durMs = Math.max(1, durationMs);
    this.holdMs = Math.max(0, holdMs);
    this.elapsedMs = 0;
    this.active = true;
  }

  /** Advance `dtMs` and write this frame into `out`. False once a look is
   *  over (follow takes the camera from there); a plain glide owns its
   *  landing frame too. `follow` is the live follow target, if any. */
  step(dtMs: number, follow: { x: number; y: number } | null, out: GlideFrame): boolean {
    this.elapsedMs += dtMs;
    if (this.holdMs > 0) {
      // Look (FOCUS): the centre between the live ship and the look point.
      const p = lookProgress(this.elapsedMs, this.durMs, this.holdMs, glideEase);
      if (p < 0) { this.active = false; this.holdMs = 0; return false; }
      const bx = follow !== null ? follow.x : this.fromX;
      const by = follow !== null ? follow.y : this.fromY;
      out.x = bx + (this.toX - bx) * p; out.y = by + (this.toY - by) * p; out.scale = 0;
      return true;
    }
    const t = Math.min(1, this.elapsedMs / this.durMs);
    const e = glideEase(t);
    out.scale = this.toScale > 0 ? this.fromScale * Math.pow(this.toScale / this.fromScale, e) : 0;
    // Glide to the LIVE follow target when there is one (the ship you just
    // took keeps flying during the glide): a fixed end point left the camera
    // that far behind, and the follow snapped it on at the end (a jump the
    // size of the ship's travel over the glide; RTS Part A seamless hand-over).
    const toX = follow !== null ? follow.x : this.toX;
    const toY = follow !== null ? follow.y : this.toY;
    out.x = this.fromX + (toX - this.fromX) * e; out.y = this.fromY + (toY - this.fromY) * e;
    if (t >= 1) this.active = false;
    return true;
  }
}
