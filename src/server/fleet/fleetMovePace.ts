/**
 * Group Move pace (formations F1 "Group keeps pace"), the pure half of
 * `FleetCommandSubsystem.spreadMove`: one Move to ships of different kinds
 * flies the group at its slowest ship's pace, so fighters don't race off and
 * leave the capitals behind.
 *
 * The pace is the slowest mover's NO-BOOST top speed (`cruiseSpeed` of the
 * AI pilot's own `makePilotHandling`, the speed thrust alone holds; #18). A
 * sub-cap's thrust-only speed is about half its boosted top speed, so pacing
 * on `maxSpeed` would let the slowest ship (fraction 1) boost away from the
 * rest. Each ship's factor is pace / own `maxSpeed` (TravelMode caps at
 * `speedFrac × maxSpeed`); a factor below 1 also keeps that pilot off boost
 * (TravelMode boosts only at full), so no paced ship boosts. A group whose
 * ships all have the same speeds is not paced (factor 1, boost as before).
 *
 * Allocation-free (#14): factors are written onto the movers' own fields.
 */
import { makePilotHandling, pilotTurnRadius } from '../../core/ai/virtualPilot.js';
import type { ShipKind } from '../../shared-types/shipKinds/types.js';
import { shipBodyMass } from '../../shared-types/shipScale/tuning.js';

/** What pacing reads and writes on a fleet entry. */
export interface FleetPaced {
  /** Top speed as flown (upgrades in), the TravelMode cap's base. */
  readonly topSpeed: number;
  /** Thrust-only (no-boost) top speed as flown. */
  readonly cruiseSpeed: number;
  /** Turning radius at that speed (`pilotTurnRadius`, u): the form-up check. */
  readonly turnRadius: number;
  /** Multiplier on the Move's speed fraction; 1 = not paced. */
  paceFactor: number;
}

/** The speeds pacing needs, from the kind as this ship flies it (low
 *  frequency: at attach). */
export function fleetPaceSpeeds(flownKind: ShipKind): { topSpeed: number; cruiseSpeed: number; turnRadius: number } {
  const h = makePilotHandling(flownKind, shipBodyMass(flownKind));
  return { topSpeed: h.maxSpeed, cruiseSpeed: h.cruiseSpeed, turnRadius: pilotTurnRadius(h) };
}

const SAME_SPEED_EPS = 1e-6;

/** Set `paceFactor` on the first `n` movers (all non-null) for one group Move. */
export function paceGroupMove(movers: readonly (FleetPaced | null)[], n: number): void {
  let pace = Infinity;
  let uniform = true;
  const first = movers[0]!;
  for (let i = 0; i < n; i++) {
    const e = movers[i]!;
    if (e.cruiseSpeed < pace) pace = e.cruiseSpeed;
    if (Math.abs(e.topSpeed - first.topSpeed) > SAME_SPEED_EPS
      || Math.abs(e.cruiseSpeed - first.cruiseSpeed) > SAME_SPEED_EPS) uniform = false;
  }
  for (let i = 0; i < n; i++) {
    const e = movers[i]!;
    if (uniform || !(pace > 0) || !(e.topSpeed > 0)) { e.paceFactor = 1; continue; }
    const f = pace / e.topSpeed;
    e.paceFactor = f < 1 ? f : 1;
  }
}
