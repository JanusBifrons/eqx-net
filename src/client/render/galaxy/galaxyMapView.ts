/**
 * Galaxy map view math (pure): the whole-map fit, the zoom limits and the
 * opening view. The map is ~250 sectors at scale, so fitting all of it to a
 * phone makes each hex a few pixels wide; instead it OPENS zoomed on the
 * current sector (~{@link OPEN_HEXES_ACROSS} hexes across the short side) and
 * the player pans/zooms out from there (both map modes, one {@link Camera}).
 *
 * Units: positions are in the layer's `clusterRoot` space (pointy-top hex
 * centres at radius `hexR`); a scale is `clusterRoot.scale`. "Hexes across"
 * counts centre-to-centre pitches (`√3 · hexR`) along the screen's short side.
 * Not per frame — runs on resize / open / mode change only.
 */

import { NAME_MIN_PX } from './galaxyMapLod.js';

/** Hexes across the short side the map opens at (current sector centred). */
export const OPEN_HEXES_ACROSS = 5;
/**
 * The opening view is never closer than this to the names threshold: hexes
 * open at least `NAME_MIN_PX × OPEN_NAME_HEADROOM` px wide, so a short phone
 * (or a taller status bar) still opens with names (6 across a 360 px side
 * sat exactly on the threshold and showed none).
 */
export const OPEN_NAME_HEADROOM = 1.2;
/** Zoom-in limit: about this many hexes across the short side. */
export const MAX_ZOOM_HEXES_ACROSS = 3;

const SQRT3 = Math.sqrt(3);

export interface MapBounds { minX: number; minY: number; maxX: number; maxY: number }
export interface MapView { scale: number; cx: number; cy: number }
export interface ZoomLimits { min: number; max: number }

/** Bounds of every hex (centre ± `hexR`). Empty input → a zero box at 0,0. */
export function hexBounds(centres: Iterable<{ readonly x: number; readonly y: number }>, hexR: number): MapBounds {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of centres) {
    if (p.x - hexR < minX) minX = p.x - hexR;
    if (p.x + hexR > maxX) maxX = p.x + hexR;
    if (p.y - hexR < minY) minY = p.y - hexR;
    if (p.y + hexR > maxY) maxY = p.y + hexR;
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

/** Scale at which the whole map fits in `fraction` of the short side. */
export function fitScale(b: MapBounds, screenW: number, screenH: number, fraction: number): number {
  const target = Math.min(screenW, screenH) * fraction;
  return Math.min(target / Math.max(b.maxX - b.minX, 1), target / Math.max(b.maxY - b.minY, 1));
}

/** Scale that shows `n` hexes across the short side. */
export function scaleForHexesAcross(n: number, screenW: number, screenH: number, hexR: number): number {
  return Math.min(screenW, screenH) / (n * SQRT3 * hexR);
}

/**
 * Gesture zoom range: out to the whole-map fit, in to ~3 hexes across.
 * `floorMax` raises the zoom-in limit for a programmatic view that must reach
 * further (the selector's one-hex focus view). Always `min ≤ max`.
 */
export function zoomLimits(fit: number, screenW: number, screenH: number, hexR: number, floorMax = 0): ZoomLimits {
  const max = Math.max(scaleForHexesAcross(MAX_ZOOM_HEXES_ACROSS, screenW, screenH, hexR), floorMax, fit);
  return { min: fit, max };
}

export function clampZoom(scale: number, lim: ZoomLimits): number {
  return Math.max(lim.min, Math.min(lim.max, scale));
}

/**
 * The opening view: the current sector centred at ~{@link OPEN_HEXES_ACROSS}
 * hexes across (clamped — a small map never opens zoomed out past its fit);
 * no current sector → the whole map fitted and centred.
 */
export function initialView(
  current: { readonly x: number; readonly y: number } | null,
  b: MapBounds, fit: number, lim: ZoomLimits,
  screenW: number, screenH: number, hexR: number,
): MapView {
  if (current === null) return { scale: fit, cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2 };
  const named = (NAME_MIN_PX * OPEN_NAME_HEADROOM) / (SQRT3 * hexR);
  const scale = clampZoom(Math.max(scaleForHexesAcross(OPEN_HEXES_ACROSS, screenW, screenH, hexR), named), lim);
  return { scale, cx: current.x, cy: current.y };
}

/** Margin kept between a dragged map that fits on screen and the screen edge, per side. */
export const PAN_EDGE_MARGIN = 0.075;

/**
 * Allowed view centre on one axis. A map wider than the screen always covers
 * the screen centre, the allowed band narrowing continuously to the map's
 * middle as it shrinks to the screen's size. A map that fits on the axis can
 * still be dragged, but never past {@link PAN_EDGE_MARGIN} from the screen
 * edge, so a small map (or the whole-map landing view) is never pan-locked.
 * `visible` is the screen extent in world units.
 */
export function clampCentreAxis(c: number, visible: number, min: number, max: number): number {
  const span = max - min;
  if (visible > span) {
    const half = Math.max(0, visible * (1 - 2 * PAN_EDGE_MARGIN) - span) / 2;
    const mid = (min + max) / 2;
    return Math.max(mid - half, Math.min(mid + half, c));
  }
  const inset = Math.max(0, visible - span / 2);
  return Math.max(min + inset, Math.min(max - inset, c));
}

/**
 * Clamp a camera target (`clusterRoot`) so its view centre obeys
 * {@link clampCentreAxis} on both axes. Per frame, allocates nothing.
 */
export function clampPanInto(
  t: { x: number; y: number; readonly scale: { readonly x: number } }, b: MapBounds, screenW: number, screenH: number,
): void {
  const s = t.scale.x;
  if (!(s > 0) || b.maxX <= b.minX) return;
  const cx = clampCentreAxis((screenW / 2 - t.x) / s, screenW / s, b.minX, b.maxX);
  const cy = clampCentreAxis((screenH / 2 - t.y) / s, screenH / s, b.minY, b.maxY);
  t.x = screenW / 2 - cx * s;
  t.y = screenH / 2 - cy * s;
}
