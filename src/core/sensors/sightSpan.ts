/**
 * Shots from the dark D: the part of a beam inside a side's sight. ONE
 * geometry for the server's clip (`SensorPicture.sideEyeClip`, the eyes plus
 * `SHOT_SIGHT_MARGIN_U`) and the client's (`EyeCircles.clipSegment`, my live
 * eyes) (#15). Guide: docs/architecture/sensors.md "Shots from the dark —
 * slice D".
 *
 * A segment from (x0, y0) to (x1, y1) is in sight from its FIRST entry into
 * any eye circle to its LAST exit from any, or to its end if it ends inside
 * one (one span: a beam is drawn as one line, so a gap between two eyes is
 * drawn too, never the muzzle side of the first entry). A tangent touch is no
 * span. One quadratic per circle; the result is written into a caller-owned
 * {@link SightSpan} (no allocation, #14).
 */

/** The in-sight span of a segment: parameters along it (0 = from, 1 = to)
 *  and the end points they give. */
export interface SightSpan {
  t0: number;
  t1: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

export function newSightSpan(): SightSpan {
  return { t0: 0, t1: 0, fromX: 0, fromY: 0, toX: 0, toY: 0 };
}

/** Start a clip: an empty span. */
export function spanBegin(s: SightSpan): void {
  s.t0 = Infinity; s.t1 = -Infinity;
}

/**
 * Widen `s` by the part of the segment (x0, y0) + t·(dx, dy), t in [0, 1],
 * inside the circle at (cx, cy) of radius `r`. One quadratic.
 */
export function spanAddCircle(s: SightSpan, x0: number, y0: number, dx: number, dy: number, cx: number, cy: number, r: number): void {
  const fx = x0 - cx, fy = y0 - cy;
  const a = dx * dx + dy * dy;
  const c = fx * fx + fy * fy - r * r;
  if (a === 0) { // a point: in or out
    if (c <= 0) { if (s.t0 > 0) s.t0 = 0; if (s.t1 < 1) s.t1 = 1; }
    return;
  }
  const b = fx * dx + fy * dy;
  const disc = b * b - a * c;
  if (disc <= 0) return; // a miss, or a tangent touch
  const sq = Math.sqrt(disc);
  let ta = (-b - sq) / a, tb = (-b + sq) / a;
  if (tb < 0 || ta > 1) return;
  if (ta < 0) ta = 0;
  if (tb > 1) tb = 1;
  if (ta < s.t0) s.t0 = ta;
  if (tb > s.t1) s.t1 = tb;
}

/** Finish a clip: write the span's end points; false when nothing of the
 *  segment is in sight. */
export function spanEnd(s: SightSpan, x0: number, y0: number, dx: number, dy: number): boolean {
  if (!(s.t1 > s.t0)) return false;
  s.fromX = x0 + dx * s.t0; s.fromY = y0 + dy * s.t0;
  s.toX = x0 + dx * s.t1; s.toY = y0 + dy * s.t1;
  return true;
}
