/**
 * Sensors S5: the Fly-view zoom-out limit in a sensors room. With
 * `mirror.sensors` on, the furthest the flying camera may pull back is the
 * zoom at which your own ship's EYE circle (`shipSenses(kind).eye`, one
 * source #15) meets the screen's SHORTER edge: the whole eye circle fits the
 * screen, and past it is fog (`tacticalFog.ts`). Switch off: today's floor.
 *
 * It only ever RAISES today's floor (`zoomFloorForView`), and never past the
 * zoom-in cap (`zoomCeilingForView`): a battleship's eye is wide, so its
 * eye-fit zoom sits at or under its floor and the floor wins; a tiny or odd
 * viewport can never push the floor above the cap. Pure; called on a change
 * of hull, viewport, view mode or sensors switch only, never per frame.
 * Guide: docs/architecture/sensors.md ("Flying zoom limit").
 */

/** The zoom (world scale) at which a circle of radius `eye` (u) exactly fits
 *  the shorter side of a `viewW × viewH` (CSS px) view. 0 with no size or eye. */
export function eyeFitScale(eye: number, viewW: number, viewH: number): number {
  if (!(eye > 0) || !(viewW > 0) || !(viewH > 0)) return 0;
  return Math.min(viewW, viewH) / 2 / eye;
}

/**
 * The Fly-view zoom-out floor: `floor` (today's) when `sensors` is off;
 * otherwise the eye-fit zoom, but never under `floor` and never over `ceiling`
 * (the zoom-in cap). `ceiling` below `floor` (should not happen) keeps `floor`.
 */
export function sensorZoomFloor(floor: number, ceiling: number, eye: number, viewW: number, viewH: number, sensors: boolean): number {
  if (!sensors) return floor;
  const fit = eyeFitScale(eye, viewW, viewH);
  const raised = fit > floor ? fit : floor;
  return raised < ceiling ? raised : (ceiling > floor ? ceiling : floor);
}
