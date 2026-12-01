/**
 * Galaxy map level of detail (pure). At ~250 sectors the map can't afford a
 * name + badge row per sector, and most of them are either off screen or too
 * small to read. So detail is decided from two things only:
 *
 *  - the **tier**, from the on-screen size of one hex ({@link pxPerHex}):
 *    shape only → names → names + badges;
 *  - the **visible range**, the screen rectangle in world space, snapped out
 *    to whole hex cells plus a margin ({@link visibleHexRange}).
 *
 * The layer re-binds its pooled labels only when the tier or the range CHANGES,
 * so both functions are allocation-free (they write into caller-owned ranges)
 * and cheap enough to evaluate every frame (CLAUDE.md invariant 14).
 *
 * Units match `galaxyMapView.ts`: world = the layer's `clusterRoot` space,
 * pointy-top hexes of radius `hexR`; px per hex = one centre-to-centre pitch.
 */

/** Sector names show from this many on-screen px per hex. */
export const NAME_MIN_PX = 60;
/** Badges, counts and small icons show from this many px per hex. */
export const BADGE_MIN_PX = 110;

/** Hex fill + outline only. */
export const TIER_SHAPE = 0;
/** + the sector name. */
export const TIER_NAMES = 1;
/** + feature glyphs, count badges, owner sigil, combat mark. */
export const TIER_FULL = 2;
export type DetailTier = typeof TIER_SHAPE | typeof TIER_NAMES | typeof TIER_FULL;

/** Hex cells kept live beyond each screen edge. */
export const RANGE_MARGIN_HEXES = 1;

const SQRT3 = Math.sqrt(3);

/** Inclusive hex-cell range: columns are one pitch (`√3·hexR`) wide, rows
 *  one row step (`1.5·hexR`) tall. Empty when `c0 > c1`. */
export interface HexRange { c0: number; c1: number; r0: number; r1: number }

export function emptyRange(): HexRange {
  return { c0: 0, c1: -1, r0: 0, r1: -1 };
}

/** On-screen px of one hex pitch at camera `scale`. */
export function pxPerHex(scale: number, hexR: number): number {
  return SQRT3 * hexR * scale;
}

/** Float slack on the tier thresholds. The warp map opens at exactly
 *  `OPEN_HEXES_ACROSS` hexes across the short side, and on a 360 px phone that
 *  is exactly NAME_MIN_PX — but √3·hexR·scale comes out a hair under it, which
 *  dropped every name at the opening view. */
const TIER_EPS_PX = 1e-6;

export function detailTier(px: number): DetailTier {
  if (px + TIER_EPS_PX >= BADGE_MIN_PX) return TIER_FULL;
  if (px + TIER_EPS_PX >= NAME_MIN_PX) return TIER_NAMES;
  return TIER_SHAPE;
}

/**
 * The hex cells on screen for a camera at (`rootX`, `rootY`, `scale`) — the
 * `clusterRoot` transform — plus `margin` cells each side, written into `out`.
 * A zero/negative scale or screen gives an empty range.
 */
export function visibleHexRange(
  rootX: number, rootY: number, scale: number, screenW: number, screenH: number,
  hexR: number, out: HexRange, margin = RANGE_MARGIN_HEXES,
): HexRange {
  if (!(scale > 0) || screenW <= 0 || screenH <= 0 || hexR <= 0) {
    out.c0 = 0; out.c1 = -1; out.r0 = 0; out.r1 = -1;
    return out;
  }
  const colW = SQRT3 * hexR;
  const rowH = 1.5 * hexR;
  out.c0 = Math.floor(-rootX / scale / colW) - margin;
  out.c1 = Math.floor((screenW - rootX) / scale / colW) + margin;
  out.r0 = Math.floor(-rootY / scale / rowH) - margin;
  out.r1 = Math.floor((screenH - rootY) / scale / rowH) + margin;
  return out;
}

/** Whether a hex centre (world space) falls in the range's cells. */
export function hexInRange(x: number, y: number, hexR: number, range: HexRange): boolean {
  const c = Math.floor(x / (SQRT3 * hexR));
  const r = Math.floor(y / (1.5 * hexR));
  return c >= range.c0 && c <= range.c1 && r >= range.r0 && r <= range.r1;
}

export function sameRange(a: HexRange, b: HexRange): boolean {
  return a.c0 === b.c0 && a.c1 === b.c1 && a.r0 === b.r0 && a.r1 === b.r1;
}

export function copyRange(dst: HexRange, src: HexRange): void {
  dst.c0 = src.c0; dst.c1 = src.c1; dst.r0 = src.r0; dst.r1 = src.r1;
}
