import { SECTOR_SPAN_REACH } from '../../shared-types/sectorBounds.js';

/**
 * Missile flight rules read from its def (plan ordnance cruise 1): speed,
 * launch lock reach and the life clock. Used by `MissileSimulation` (server)
 * and, for speed, `MissileMirror` (client).
 *
 * Speed over a flight. A missile with a boost
 * (`launchSpeed` + `boostTicks` on its `MissileWeaponDef`) leaves the tube at
 * `launchSpeed` and gains speed LINEARLY to its cruise `speed` over
 * `boostTicks`, then holds it: there is no drag in space. A missile without a
 * boost flies at `speed` from launch (the heat-seeker, unchanged).
 *
 * One source for both sides of the wire (#15): the server's `MissileSimulation`
 * sets a missile's speed from `missileSpeedAt` each tick, and the client's
 * `MissileMirror` dead-reckons with `missileMeanSpeedOver`, which is the same
 * ramp seen from a sampled speed. Pure, scalar in/out, allocation-free (#14).
 */

/** The fields of a missile def the speed ramp reads. */
export interface MissileSpeedSpec {
  /** Cruise speed (u/s). */
  speed: number;
  /** Speed at launch (u/s). Absent = no boost. */
  launchSpeed?: number;
  /** Ticks from launch to cruise speed. Absent or 0 = no boost. */
  boostTicks?: number;
}

/** Speed gained per second during the boost (u/s²); 0 for no boost. */
export function missileBoostAccel(def: MissileSpeedSpec): number {
  const ticks = def.boostTicks ?? 0;
  if (def.launchSpeed === undefined || ticks <= 0) return 0;
  return ((def.speed - def.launchSpeed) * 60) / ticks;
}

/** Speed (u/s) of a missile `ageTicks` ticks after launch. */
export function missileSpeedAt(def: MissileSpeedSpec, ageTicks: number): number {
  const ticks = def.boostTicks ?? 0;
  if (def.launchSpeed === undefined || ticks <= 0 || ageTicks >= ticks) return def.speed;
  if (ageTicks <= 0) return def.launchSpeed;
  return def.launchSpeed + ((def.speed - def.launchSpeed) * ageTicks) / ticks;
}

/**
 * Mean speed (u/s) over the next `dtSec` seconds of a missile flying at
 * `speedNow` now: distance flown ÷ `dtSec` on the same ramp as
 * `missileSpeedAt` (it climbs at `missileBoostAccel` until the cruise speed,
 * then holds). Returns `speedNow` unchanged when the missile has no boost, is
 * already at cruise speed, or `dtSec <= 0`.
 */
export function missileMeanSpeedOver(def: MissileSpeedSpec, speedNow: number, dtSec: number): number {
  const a = missileBoostAccel(def);
  if (a <= 0 || dtSec <= 0 || speedNow >= def.speed) return speedNow;
  const tc = (def.speed - speedNow) / a; // seconds until cruise speed
  if (dtSec <= tc) return speedNow + (a * dtSec) / 2;
  return (speedNow * tc + (a * tc * tc) / 2 + def.speed * (dtSec - tc)) / dtSec;
}

/** The fields of a missile def the reach and life rules read. */
export interface MissileLifeSpec extends MissileSpeedSpec {
  lifetimeTicks: number;
  unlimitedReach?: boolean;
  lostTargetTicks?: number;
}

/** How far a missile may lock a target at launch: the finite
 *  `SECTOR_SPAN_REACH` for an `unlimitedReach` missile, else its full-life
 *  travel (`speed * lifetimeTicks / 60`). */
export function missileLockReach(def: MissileLifeSpec): number {
  return def.unlimitedReach === true ? SECTOR_SPAN_REACH : (def.speed * def.lifetimeTicks) / 60;
}

/** Ticks of life a missile starts with: `lifetimeTicks`, or the lost-target
 *  clear-up time for a `lostTargetTicks` missile launched with no target. */
export function missileLifeAtLaunch(def: MissileLifeSpec, hasTarget: boolean): number {
  return def.lostTargetTicks !== undefined && !hasTarget ? def.lostTargetTicks : def.lifetimeTicks;
}

/** Ticks of life left once a missile loses its target: at most
 *  `lostTargetTicks` when set, else unchanged (the heat-seeker). */
export function missileLifeOnLostTarget(def: MissileLifeSpec, ticksRemaining: number): number {
  return def.lostTargetTicks !== undefined ? Math.min(ticksRemaining, def.lostTargetTicks) : ticksRemaining;
}

/** Does the life clock run this tick? Not for a `lostTargetTicks` missile
 *  that has its target: it flies until it hits. */
export function missileLifeRuns(def: MissileLifeSpec, hasTarget: boolean): boolean {
  return def.lostTargetTicks === undefined || !hasTarget;
}

/** Does a missile with no target look for a new one? Only one without
 *  `lostTargetTicks` (the heat-seeker); a cruise missile just coasts. */
export function missileReacquires(def: MissileLifeSpec): boolean {
  return def.lostTargetTicks === undefined;
}

/** The turn (rad) a missile must make off its launch heading before it is
 *  off the line it left on: a quarter turn. Until then it is still flying
 *  FORWARD down that line, so a hull ahead on it is in its path whichever way
 *  it homes (`missileLaunchStretch`). */
export const MISSILE_LAUNCH_TURN_RAD = Math.PI / 2;

/**
 * How far a missile flies, from launch, before it can have turned
 * `MISSILE_LAUNCH_TURN_RAD` at its `turnRate` (on its boost ramp): the
 * stretch of its launch heading an AI pilot must see clear of friends
 * before it launches (`AiFireResolver`, the line-of-fire gate). Derived from
 * the def: the cruise missile ~1.7 km, the torpedo ~1.9 km, the heat-seeker
 * ~0.4 km. Pure.
 */
export function missileLaunchStretch(def: MissileSpeedSpec & { turnRate: number }): number {
  if (!(def.turnRate > 0)) return 0;
  const t = MISSILE_LAUNCH_TURN_RAD / def.turnRate;
  return missileMeanSpeedOver(def, missileSpeedAt(def, 0), t) * t;
}
