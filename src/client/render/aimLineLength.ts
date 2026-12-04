/**
 * Pure aim-line-length policy (Equinox R2 WS-3 / R2.14).
 *
 * The dotted "where will this mount fire" preview used to be a hardcoded
 * `AIM_LINE_LENGTH = 500` for EVERY mount, so e.g. the interceptor's beam
 * (hitscan range 250) drew a guide line twice as long as the beam could
 * actually reach — the smoke report "interceptor aim-line longer than range."
 *
 * The length is now derived per-mount from the mount's fire-gate reach, the
 * shared `mountWeaponReach` (the weapon's `weaponAutoFireRange`: hitscan →
 * `range`; projectile → 0.85 × max travel; missile → 0.5 × max travel; a
 * mining tool scaled by its mount size), so the guide always traces the
 * distance the mount may fire to. Kept Pixi-free so it is unit-testable
 * without loading the renderer.
 *
 * A reach longer than the widest view any pilot can pull the camera out to
 * (`shellViewHalfExtent`, corner to corner) is drawn only that far: past it
 * the guide is never on screen. A cruise missile reaches the whole sector
 * (`SECTOR_SPAN_REACH`, ~5,657 km at the default solar scale), and its dashed
 * guide (a dash every 10 u) drawn that far froze the page for tens of seconds.
 */
import { mountWeaponReach } from '../../core/combat/mountReach.js';
import { SHIP_KINDS_LIST, type WeaponMount } from '../../shared-types/shipKinds.js';
import { shellViewHalfExtent } from '../../shared-types/shipScale/tuning.js';

let widestView = 0;
/** The longest on-screen distance from a ship: the corner of the widest view
 *  any kind's pilot can pull out to. Computed once. It covers Command view
 *  too: its zoom-out floor (`zoomFloorFor`, command) is the lowest of every
 *  kind's floor, so its widest view is the widest of theirs. Any geometry
 *  whose COUNT grows with a weapon's reach (aim-line dashes, tactical
 *  distance arcs and ruler marks) is built no farther than this. */
export function widestViewReach(): number {
  if (widestView === 0) for (const k of SHIP_KINDS_LIST) widestView = Math.max(widestView, shellViewHalfExtent(k) * Math.SQRT2);
  return widestView;
}

/** World-unit length of a mount's aim-line preview = its fire-gate reach,
 *  drawn no farther than the widest view. */
export function aimLineLengthForMount(mount: WeaponMount): number {
  return Math.min(mountWeaponReach(mount), widestViewReach());
}
