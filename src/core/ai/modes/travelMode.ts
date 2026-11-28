/**
 * Travel (peacetime job `JOB_TRAVEL`): an owner's Move / Retreat
 * (`setTravel`) or one leg of their Patrol (`setPatrolLeg`). Fly the leg and
 * arrive at the full cruise; a leg longer than `TRAVEL_LONG_LEG_GUARD_MUL`
 * guard radii asks for the top speed and lets the pilot boost (its own gate:
 * nose on course, a real speed gap, the pool pays), the old wingman's
 * long-leg rule. Arrived (inside `wingmanArrive`, nearly stopped: `isDone`)
 * the brain guards the point. The course is the brain's shared fly-to (nav
 * routes live there).
 *
 * On the way (`fireOnTheWay`) the ship fires only at a target already in its
 * sights; it never turns toward it. A patrol leg that fights hands the fight
 * to the combat branch instead (the brain decides).
 *
 * Holds the order itself (set by the brain's `setTravel` / `setPatrolLeg`):
 * plain fields, so set / clear never allocates (#14).
 */
import { shipTuning } from '../../../shared-types/shipScale/tuning.js';
import { shipHitBound, shipHullDistance } from '../../combat/shipHitShape.js';
import type { AiEntity, AiIntent, AiWorldView } from '../../contracts/IAiBehaviour.js';
import type { MountTargetView } from '../WeaponMountController.js';
import {
  DEFAULT_AIM_RADIUS,
  DRONE_AIM_TOLERANCE,
  DRONE_AIM_TOLERANCE_CLOSE,
  POINT_BLANK_RATIO,
  TRAVEL_ARRIVED,
  TRAVEL_ARRIVE_LEG_FRAC,
  TRAVEL_ARRIVE_MIN_FRAC,
  TRAVEL_ARRIVE_SPEED_FRAC,
  TRAVEL_LONG_LEG_GUARD_MUL,
  TRAVEL_NONE,
  TRAVEL_ON_THE_WAY,
  type TravelState,
} from '../hostileDroneTuning.js';
import { hullFireCone } from '../hullFireCone.js';
import { facingOf, wrapAngle } from '../virtualPilot.js';
import {
  MODE_GOAL_MOVE_TO, type IPilotMode, type PilotModeContext, type PilotModeGoal, type PilotOrderModes,
} from '../tactics/manoeuvre.js';

/** The brain's fixed gun numbers (set once at construction). */
export interface TravelFireTune {
  readonly broadside: boolean;
  readonly fireRange: number;
  readonly leadMuzzleSpeed: number;
  readonly shotRadius: number;
  readonly maxTurretHalfArc: number;
}

/** The brain's reused fire scratch (`AiIntent.fire`). */
export interface TravelFireOut { dirX: number; dirY: number; targetId: string; cone: number }

export class TravelMode implements IPilotMode {
  /** Travel (RTS Part B slice 9, `setTravel`): an owner's Move / Retreat.
   *  On the way the ship flies to (`x`, `y`) and never turns to fight: it
   *  still picks a target (locks, the trigger) and fires only at one already
   *  in its sights. Arrived ⇒ it guards the point. Set / cleared by the
   *  brain's job setters (a guard post, a hunt, a stop). */
  state: TravelState = TRAVEL_NONE;
  x = 0;
  y = 0;
  /** Command speed (the owner's speed telegraph): a fraction of the top
   *  speed the leg is flown at, 1 = full (the cruise / long-leg rule below),
   *  0 = brake and hold short of the point until a new speed comes. */
  speedFrac = 1;
  /** Patrol leg (RTS Part B slice 11, `setPatrolLeg`): a travel that FIGHTS.
   *  The leash is the guard radius round the nearest point of the leg (from
   *  (`legFromX`, `legFromY`) to the travel point): on the route that is the
   *  ship's own position, so it engages what it sees near it (Aggressive) or
   *  answers an attacker (Defensive), and lets go of a target that drags it
   *  a guard radius off its route, then flies the leg on. */
  fights = false;
  legFromX = 0;
  legFromY = 0;
  /** Out of `legLeashCentre`: the nearest point of the leg to the ship. */
  leashX = 0;
  leashY = 0;
  /** The leg length (u): self to the point when the order first flew, NaN
   *  until then; re-measured only when the point moves. Sets the arrival
   *  radius (`arriveRadius`). */
  legLen = NaN;
  /** The lead point of the last `fireOnTheWay` that held the trigger. */
  aimX = 0;
  aimY = 0;

  constructor(private readonly tune: TravelFireTune, private readonly fireOut: TravelFireOut) {}

  begin(_ctx: PilotModeContext): void {}

  /**
   * RTS Part B slice 9 (`setTravel`): an owner's Move (or a Retreat) to (x, y). The ship
   * flies there at its full cruise (a long leg at its top speed, boosting
   * while the pool pays) and does not stop to fight: it still picks a target
   * (its locks and trigger follow it) but fires only at one already in its
   * sights, never turning toward it or chasing. Arrived (inside
   * `shipTuning.wingmanArrive`, nearly stopped) it guards the point
   * (`getTravelState` ⇒ arrived). Ends a hunt and the guard post (the
   * leash would hold it to the old post); a guard post, a hunt or a stop
   * ends the travel. Hold fire still wins (no target, no trigger).
   * Server-only.
   */
  go(x: number, y: number, o: PilotOrderModes, speed = 1): void {
    o.course.setCourse(x, y, false, o);
    o.guard.clear();
    o.search.on = false;
    if (x !== this.x || y !== this.y || this.state === TRAVEL_NONE) this.legLen = NaN;
    this.state = TRAVEL_ON_THE_WAY;
    this.x = x;
    this.y = y;
    this.speedFrac = speed < 0 ? 0 : speed > 1 ? 1 : speed;
    this.fights = false;
  }

  /**
   * RTS Part B slice 11 (`setPatrolLeg`): one leg of an owner's Patrol, from (fromX, fromY) to
   * (x, y) (the room steps the fleet route with `stepRoute`). A travel that
   * fights: Aggressive engages what it sees within its guard radius
   * (`shipTuning.guardRadiusMin`) of the leg, Defensive answers an attacker
   * out to that radius plus its weapon reach, hold fire just flies; a fight
   * is let go a guard radius off the route and the leg flies on. Activity
   * `patrolling`. Arrival is the travel's. Server-only. Leashed at `guardR`
   * (the kind's `guardRadiusMin`).
   */
  patrolLeg(fromX: number, fromY: number, x: number, y: number, guardR: number, o: PilotOrderModes): void {
    this.go(x, y, o);
    this.fights = true;
    this.legFromX = fromX;
    this.legFromY = fromY;
    o.guard.r = guardR;
  }

  /** Patrol leg: the leash centre (`leashX`, `leashY`) = the nearest point
   *  of the leg to the ship. */
  legLeashCentre(self: AiEntity): void {
    const ax = this.legFromX;
    const ay = this.legFromY;
    const bx = this.x - ax;
    const by = this.y - ay;
    const l2 = bx * bx + by * by;
    let t = l2 > 1e-9 ? ((self.x - ax) * bx + (self.y - ay) * by) / l2 : 1;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    this.leashX = ax + bx * t;
    this.leashY = ay + by * t;
  }

  /** The arrival radius: `wingmanArrive`, or a share of a shorter leg
   *  (`TRAVEL_ARRIVE_LEG_FRAC`, never under `TRAVEL_ARRIVE_MIN_FRAC` of
   *  `wingmanArrive`), so a capital told to move less than its own arrival
   *  radius still goes (formations F3 live film). */
  arriveRadius(ctx: PilotModeContext): number {
    const self = ctx.self;
    if (Number.isNaN(this.legLen)) this.legLen = Math.hypot(this.x - self.x, this.y - self.y);
    const w = shipTuning(ctx.kind).wingmanArrive;
    const leg = this.legLen * TRAVEL_ARRIVE_LEG_FRAC;
    return Math.max(w * TRAVEL_ARRIVE_MIN_FRAC, leg < w ? leg : w);
  }

  /** Arrived: inside `arriveRadius` of the travel point, nearly stopped. */
  isDone(ctx: PilotModeContext): boolean {
    const self = ctx.self;
    const r = this.arriveRadius(ctx);
    const dx = this.x - self.x;
    const dy = this.y - self.y;
    return dx * dx + dy * dy <= r * r
      && Math.hypot(self.vx, self.vy) <= ctx.handling.maxSpeed * TRAVEL_ARRIVE_SPEED_FRAC;
  }

  /** The arrival step: arrived (`isDone`) ⇒ guard the travel point through
   *  the brain's post setter `post` (bound once) and mark the travel
   *  arrived. True when it arrived this call. */
  arriveIfDone(ctx: PilotModeContext, post: (x: number, y: number) => void): boolean {
    if (!this.isDone(ctx)) return false;
    post(this.x, this.y);
    this.state = TRAVEL_ARRIVED;
    return true;
  }

  writeGoal(ctx: PilotModeContext, out: PilotModeGoal): void {
    out.kind = MODE_GOAL_MOVE_TO;
    out.tx = this.x;
    out.ty = this.y;
    if (this.isDone(ctx)) {
      // Arrived: the calm fly-to holds the point.
      out.cruiseCap = -1;
      out.boost = false;
      out.arrive = -1;
      return;
    }
    out.arrive = this.arriveRadius(ctx);
    const t = shipTuning(ctx.kind);
    const h = ctx.handling;
    const dx = this.x - ctx.self.x;
    const dy = this.y - ctx.self.y;
    const long = dx * dx + dy * dy > (TRAVEL_LONG_LEG_GUARD_MUL * t.guardRadiusMin) ** 2;
    const cruise = long ? h.maxSpeed : h.cruiseSpeed;
    // Command speed: never above that fraction of the top speed; below full
    // the pilot never boosts. Full flies exactly as before.
    const cap = this.speedFrac * h.maxSpeed;
    out.cruiseCap = cap < cruise ? cap : cruise;
    out.boost = long && this.speedFrac >= 1;
  }

  /**
   * Travel's trigger: hold it at `target` only while the nose (or a turret's
   * arc) already covers the lead point and it is in range, by the same aim
   * rules as the brain's `tickCombat` fire gate (the hull cone for fixed
   * guns, the turret half-arc added for turret kinds). Never steers. A charge
   * weapon has no line to hold here (an owned hull's player pipeline has no
   * wind-up), so the charge rule does not apply. True when the trigger is
   * held (`aimX`, `aimY` = the lead point).
   */
  fireOnTheWay(ctx: PilotModeContext, view: AiWorldView, target: MountTargetView, intent: AiIntent): boolean {
    const tu = this.tune;
    if (tu.broadside) return false;
    const self = ctx.self;
    const rawDx = target.x - self.x;
    const rawDy = target.y - self.y;
    const dist = Math.hypot(rawDx, rawDy);
    if (dist < 1e-3) return false;
    let rangeDist = dist;
    if (target.kindId != null) {
      const far = dist - shipHitBound(target.kindId);
      rangeDist = far > tu.fireRange
        ? far
        : shipHullDistance(target.kindId, target.shieldUp === true, self.x, self.y, target.x, target.y, target.angle ?? 0);
    }
    if (rangeDist > tu.fireRange) return false;
    const lead = dist / tu.leadMuzzleSpeed;
    const aimX = target.x + (target.vx - self.vx) * lead;
    const aimY = target.y + (target.vy - self.vy) * lead;
    const aimDx = aimX - self.x;
    const aimDy = aimY - self.y;
    const aimLen = Math.hypot(aimDx, aimDy);
    view.aims?.write(self.id, aimX, aimY, view.tick);
    const hullCone = hullFireCone(((target as { hitRadius?: number }).hitRadius ?? DEFAULT_AIM_RADIUS) + tu.shotRadius, aimLen);
    const tolerance = tu.maxTurretHalfArc > 0
      ? (rangeDist < tu.fireRange * POINT_BLANK_RATIO ? DRONE_AIM_TOLERANCE_CLOSE : DRONE_AIM_TOLERANCE) + tu.maxTurretHalfArc
      : hullCone;
    if (Math.abs(wrapAngle(facingOf(aimDx, aimDy) - self.angle)) > tolerance) return false;
    this.aimX = aimX;
    this.aimY = aimY;
    const f = this.fireOut;
    if (aimLen > 1e-6) {
      f.dirX = aimDx / aimLen;
      f.dirY = aimDy / aimLen;
    } else {
      f.dirX = -Math.sin(self.angle);
      f.dirY = Math.cos(self.angle);
    }
    f.targetId = target.id;
    f.cone = hullCone;
    intent.fire = f;
    return true;
  }
}
