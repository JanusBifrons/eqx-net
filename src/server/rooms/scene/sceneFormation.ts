/**
 * Where ship `i` of a scene `spawn` / `fleet` step starts: the step's
 * `spread` disc (`scenePoint`), or, with `formation`, its slot in the
 * fleet's own formation (the group Move's one slot generator,
 * `fleetSpreadMove.formationSlotOffset`, turned into the step's `heading`
 * frame by the flock's `formationSlotPoint`). No slot maths of its own.
 *
 * Spacing: the kind's `flockSeparation` (what a group Move spaces it by,
 * #18), floored so neighbouring lanes along the travel frame sit at least
 * one hull width plus `LANE_MARGIN_RADII` hull radii apart: a ship behind
 * never has a sister in its forward lane (fixed forward racks, battle wings).
 * A column has no sideways step, so it gets no floor (its lanes are one).
 *
 * Called at step time only (one step's ships), not per tick.
 */
import { formationSlotPoint, makeFormationSlotPoint } from '../../../core/ai/flocking.js';
import { getShipKind, type ShipKindId } from '../../../shared-types/shipKinds.js';
import { shipTuning } from '../../../shared-types/shipScale/tuning.js';
import { formationSlotOffset, type FormationSlotOffset } from '../../fleet/fleetSpreadMove.js';

export type SceneFormationShape = 'wedge' | 'lineAbreast' | 'column';

/** Clear space between two neighbouring lanes, in hull radii (on top of the
 *  hull width that keeps the hulls themselves apart). */
export const LANE_MARGIN_RADII = 1;

/** The step-shaped input (a parsed spawn / fleet step). */
export interface SceneGroupStep {
  kind: string; count: number; spread?: number | undefined;
  formation?: SceneFormationShape | undefined; heading?: number | undefined;
}

const off: FormationSlotOffset = { along: 0, across: 0 };
const pt = makeFormationSlotPoint();

/** Deterministic disc placement: a sunflower spiral, no RNG. */
export function scenePoint(i: number, count: number, spread: number, out: { x: number; y: number }): void {
  if (count <= 1 || spread <= 0) { out.x = 0; out.y = 0; return; }
  const r = spread * Math.sqrt((i + 0.5) / count);
  const a = i * 2.399963229728653; // golden angle
  out.x = Math.cos(a) * r;
  out.y = Math.sin(a) * r;
}

/** Slot spacing of `kind` in `shape` (see header). */
export function sceneFormationSpacing(kind: ShipKindId, shape: SceneFormationShape): number {
  const k = getShipKind(kind);
  const sep = shipTuning(k).flockSeparation;
  const across = Math.abs(formationSlotOffset(1, 1, shape, off).across); // sideways step per unit spacing
  return across > 0 ? Math.max(sep, ((2 + LANE_MARGIN_RADII) * k.radius) / across) : sep;
}

/** Ship `i`'s offset from the step's (x, y) into `out`. */
export function sceneGroupPoint(step: SceneGroupStep, i: number, out: { x: number; y: number }): void {
  if (step.formation === undefined) { scenePoint(i, step.count, step.spread ?? 0, out); return; }
  formationSlotOffset(i, sceneFormationSpacing(step.kind as ShipKindId, step.formation), step.formation, off);
  formationSlotPoint(0, 0, 0, 0, step.heading ?? 0, off.along, off.across, Infinity, pt);
  out.x = pt.x; out.y = pt.y;
}
