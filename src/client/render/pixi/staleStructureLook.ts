/**
 * Sensors S8: the "Fog lighter" look of a remembered (stale) enemy structure,
 * as the world draws it (`structureGhosts.ts` silhouettes, the deck floor's
 * ghost plates in `structureDeckPlates.ts`). Guide: docs/architecture/sensors.md
 * "S8 structure memory".
 *
 * A Pixi tint only multiplies, so tinting the structures' dark steel art grey
 * and then dimming it left a near-black smudge on the dark sky. Instead the
 * ghost is REPAINTED in light greys (each plan colour mapped by its
 * brightness, so the building's own shapes still read) and then dimmed: it
 * reads as "something is there, last seen here", clearly dimmer than the
 * live, coloured and lit building. Pure numbers, build time only.
 */

/** The sky behind a base (the darkest backdrop the ghost must stand out from). */
export const SPACE_BG = 0x0b1220;

/** Group alpha of a remembered silhouette (a blueprint draws at a share of it). */
export const STALE_GHOST_ALPHA = 0.7;

/** Ghost deck plate: light grey fill, seams and a lighter rim, at this alpha. */
export const STALE_PLATE_FILL = 0x5a6472;
export const STALE_PLATE_SEAM = 0x434b57;
export const STALE_PLATE_OUTLINE = 0x9aa5b4;
export const STALE_PLATE_ALPHA = 0.6;

/** Relative luminance (0..1, Rec. 709 weights on the 8-bit channels). */
export function lumaOf(color: number): number {
  const r = (color >> 16) & 0xff, g = (color >> 8) & 0xff, b = color & 0xff;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** Luma of `fg` drawn at `alpha` over `bg` (straight alpha blend). */
export function overLuma(fg: number, alpha: number, bg: number): number {
  return alpha * lumaOf(fg) + (1 - alpha) * lumaOf(bg);
}

/** The ghost's grey for one plan colour: brightness lifted into a light,
 *  cool grey band (dark steel → mid grey, light parts → pale grey), hue dropped. */
export function staleGrey(color: number): number {
  const v = Math.round(255 * (0.5 + 0.38 * lumaOf(color)));
  const r = v - 6, g = v, b = Math.min(255, v + 12);
  return (r << 16) | (g << 8) | b;
}
