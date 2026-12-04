/**
 * Sensors S11a: the build-mode camera bound (docs/architecture/sensors.md,
 * "S11a build camera"). Not a new camera: a bound the existing `Camera`
 * applies after its own tick (pan, glide, momentum, pinch all run first, then
 * the centre is pulled back inside) and a zoom-out floor its `clampScale`
 * honours. Pixi space (Y down), like the Camera. Allocation-free.
 */

/** One axis: keep the view centre `c` (half extent `half`) inside [lo, hi].
 *  A view wider than the box is centred on it. */
export function clampAxis(c: number, half: number, lo: number, hi: number): number {
  if (hi - lo <= 2 * half) return (lo + hi) / 2;
  if (c < lo + half) return lo + half;
  if (c > hi - half) return hi - half;
  return c;
}

/** The camera scale (px per world unit) at which a `w` × `h` box just fits a
 *  `screenW` × `screenH` screen (0 when either is empty): the zoom-out floor. */
export function boundsFitScale(w: number, h: number, screenW: number, screenH: number): number {
  if (w <= 0 || h <= 0 || screenW <= 0 || screenH <= 0) return 0;
  return Math.min(screenW / w, screenH / h);
}

/** The Pixi-like target the Camera moves. */
interface BoundTarget {
  x: number;
  y: number;
  readonly scale: { readonly x: number; readonly y: number };
}

/** The bound one Camera holds (off by default). */
export class CameraBounds {
  on = false;
  x0 = 0;
  y0 = 0;
  x1 = 0;
  y1 = 0;
  /** Zoom-out floor while on (the box fits the screen). */
  fit = 0;

  /** Set (or clear, `on` false) the box. Returns true when the zoom-out floor
   *  rose (the caller eases the zoom up to it). */
  set(on: boolean, x0: number, y0: number, x1: number, y1: number, screenW: number, screenH: number): boolean {
    this.on = on;
    this.x0 = x0; this.y0 = y0; this.x1 = x1; this.y1 = y1;
    const fit = on ? boundsFitScale(x1 - x0, y1 - y0, screenW, screenH) : 0;
    const rose = fit > this.fit;
    this.fit = fit;
    return rose;
  }

  /** The zoom-out floor to use: the camera's own `min`, raised to the fit
   *  while on, never past the zoom-in cap `max`. */
  floor(min: number, max: number): number {
    return this.on && this.fit > min ? Math.min(this.fit, max) : min;
  }

  /** Pull the view centre back inside the box (no-op while off). */
  clampTarget(t: BoundTarget, screenW: number, screenH: number): void {
    if (!this.on || screenW <= 0 || screenH <= 0 || t.scale.x <= 0 || t.scale.y <= 0) return;
    const cx = (screenW / 2 - t.x) / t.scale.x;
    const cy = (screenH / 2 - t.y) / t.scale.y;
    const nx = clampAxis(cx, screenW / 2 / t.scale.x, this.x0, this.x1);
    const ny = clampAxis(cy, screenH / 2 / t.scale.y, this.y0, this.y1);
    if (nx !== cx) t.x = screenW / 2 - nx * t.scale.x;
    if (ny !== cy) t.y = screenH / 2 - ny * t.scale.y;
  }
}
