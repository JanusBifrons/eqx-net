/**
 * Chase a ship that slipped away (sensors S7d; peacetime job `JOB_PURSUE`).
 * Guide: docs/architecture/sensors.md "S7d chase".
 *
 * The target pick sees only SEEN contacts (S7a). When the body target the
 * pilot fought last tick is FADING now and nothing else is picked, the pilot
 * flies to where its SIDE last saw it (`view.lastKnown`: the pose on the last
 * beat the side SAW it, the client's grey ghost, #15), never its live pose.
 * There it flies a small local search (an expanding square, `PURSUE_SEARCH_LEGS`
 * legs of `PURSUE_LEG_SENSOR_MUL` sensor ranges) and gives up. A broadside
 * capital only closes until the spot is inside `PURSUE_BROADSIDE_REACH_FRAC`
 * of its fire reach and holds broadside there for a while. It never fires:
 * this is a peacetime job (player controls only, through the brain's fly-to).
 *
 * Who chases (owner 2026-12-04): Aggressive ships; a Defensive ship only a
 * contact on its retaliation ledger; Hold fire never (but its attack order,
 * S7f); an attack order's target always (one sweep, then the ship's
 * previous job), S7f: even one it never fought, and even GONE (the spot the
 * side last saw it at, while it is still in the sector); a guard post only
 * a spot inside its radius; a follower never on its own; never after a
 * morale roll of Fall back or Flee; never a spot beyond
 * `PURSUE_GIVE_UP_SENSOR_MUL` sensor ranges. The brain ranks it below flock,
 * travel and course (`pilotJob`). A target SEEN again ends the chase (the pick
 * takes it); one given up on is not chased again until it is SEEN again.
 *
 * No allocation: the spot and the search waypoints are fields.
 */
import type { AiEntity, AiWorldView } from '../../contracts/IAiBehaviour.js';
import { MORALE_OUTCOME } from '../tactics/morale.js';
import { DEFAULT_PILOT_PARAMS } from '../virtualPilot.js';
import {
  MOVE_ARRIVE_SLOW_RADIUS,
  PURSUE_BROADSIDE_HOLD_TICKS,
  PURSUE_BROADSIDE_REACH_FRAC,
  PURSUE_GIVE_UP_SENSOR_MUL,
  PURSUE_LEG_SENSOR_MUL,
  PURSUE_SEARCH_LEGS,
} from '../hostileDroneTuning.js';
import {
  MODE_GOAL_FLY, MODE_GOAL_MOVE_TO, type IPilotMode, type PilotModeContext, type PilotModeGoal,
} from '../tactics/manoeuvre.js';

/** The brain's targeting state, as the chase reads it (`PilotTargeting`). */
export interface PursueTargeting {
  readonly holdFire: boolean;
  readonly engageOnSight: boolean;
  readonly orderedTargetId: string | null;
  readonly hostileTo: ReadonlySet<string>;
}

/** The rest of the brain the chase reads (its mode objects, built once). */
export interface PursueBrain {
  readonly tgt: PursueTargeting;
  readonly guard: { readonly on: boolean; readonly x: number; readonly y: number; readonly r: number };
  readonly flock: { readonly leaderId: string | null };
  /** The last morale roll (`PilotMorale.last`, -1 = none yet). */
  readonly morale: { readonly last: number };
}

export class PursueMode implements IPilotMode {
  /** Chasing now. */
  on = false;
  /** The contact being chased (null = none). */
  targetId: string | null = null;
  /** The contact given up on, until it is SEEN again. */
  gaveUpId: string | null = null;
  /** The last-seen spot. */
  readonly spot = { x: 0, y: 0 };
  /** Last tick's body target: a chase starts only from one. */
  private watchId: string | null = null;
  /** 0: flying to the spot; 1..PURSUE_SEARCH_LEGS: the search legs. */
  private leg = 0;
  private dirX = 0;
  private dirY = 1;
  private wpX = 0;
  private wpY = 0;
  /** A capital's hold ends at this tick (-1: not holding yet). */
  private holdUntil = -1;
  /** This tick's view (for the claim), set by `sense`. */
  private view: AiWorldView | null = null;

  constructor(
    private readonly sensorRange: number,
    private readonly broadside: boolean,
    private readonly fireReach: number,
    private readonly side: string,
    private readonly brain: PursueBrain,
  ) {}

  /** The pick's body target this tick (null = none). A SEEN target ends any
   *  chase and lifts a give-up on it. */
  track(id: string | null): void {
    if (id === null) return;
    this.watchId = id;
    if (id === this.gaveUpId) this.gaveUpId = null;
    this.stop();
  }

  /** A tick with no target: start a chase of last tick's target if it is
   *  FADING now and this pilot may chase it. */
  sense(self: AiEntity, view: AiWorldView): void {
    this.view = view;
    let id = this.watchId;
    this.watchId = null;
    // S7f: no target last tick ⇒ an attack order's target, FADING or GONE.
    const orGone = id === null;
    if (orGone) id = this.brain.tgt.orderedTargetId;
    if (id === null) return;
    if (this.on || id === this.gaveUpId || view.lastKnown === undefined || !this.allowed(id)) return;
    const s = this.spot;
    if (!view.lastKnown(self.id, id, s, orGone)) return; // still SEEN, or GONE (dead, warped; GONE ok for an order)
    const reach = PURSUE_GIVE_UP_SENSOR_MUL * this.sensorRange;
    const dx = s.x - self.x, dy = s.y - self.y;
    if (dx * dx + dy * dy > reach * reach) return;
    const g = this.brain.guard;
    if (g.on && id !== this.brain.tgt.orderedTargetId) {
      const gx = s.x - g.x, gy = s.y - g.y;
      if (gx * gx + gy * gy > g.r * g.r) return; // a guard chases only inside its radius
    }
    this.on = true;
    this.targetId = id;
    this.leg = 0;
    this.holdUntil = -1;
    this.wpX = s.x;
    this.wpY = s.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    this.dirX = len > 1e-6 ? dx / len : -Math.sin(self.angle);
    this.dirY = len > 1e-6 ? dy / len : Math.cos(self.angle);
  }

  /** Stance, hold fire (an attack order excepted, S7f), follower and morale
   *  gates (owner 2026-12-04). */
  private allowed(id: string): boolean {
    const b = this.brain, t = b.tgt;
    if ((t.holdFire && id !== t.orderedTargetId) || b.flock.leaderId !== null) return false;
    if (b.morale.last === MORALE_OUTCOME.FallBack || b.morale.last === MORALE_OUTCOME.Flee) return false;
    return id === t.orderedTargetId || t.engageOnSight || t.hostileTo.has(id);
  }

  /** End the chase (hold fire, a higher job, the target SEEN again). */
  stop(): void {
    this.on = false;
    this.targetId = null;
  }

  begin(_ctx: PilotModeContext): void {}

  writeGoal(ctx: PilotModeContext, out: PilotModeGoal): void {
    const self = ctx.self;
    if (this.targetId !== null) this.view?.claims?.claim(self.id, this.side, this.targetId);
    if (this.broadside && this.capitalHold(ctx, out)) return;
    const d = PURSUE_LEG_SENSOR_MUL * this.sensorRange;
    for (let i = 0; i < 2; i++) {
      const dx = this.wpX - self.x, dy = this.wpY - self.y;
      if (dx * dx + dy * dy > MOVE_ARRIVE_SLOW_RADIUS * MOVE_ARRIVE_SLOW_RADIUS) break;
      if (this.leg >= PURSUE_SEARCH_LEGS) { this.giveUp(); break; }
      // Next leg: turn 90° left after the first, lengths d, d, 2d, 2d.
      if (this.leg > 0) { const t = this.dirX; this.dirX = -this.dirY; this.dirY = t; }
      this.leg++;
      const len = (Math.floor((this.leg - 1) / 2) + 1) * d;
      this.wpX += this.dirX * len;
      this.wpY += this.dirY * len;
    }
    out.kind = MODE_GOAL_MOVE_TO;
    out.tx = this.on ? this.wpX : self.x;
    out.ty = this.on ? this.wpY : self.y;
    out.cruiseCap = -1;
    out.boost = false;
  }

  /** A broadside capital: close until the spot is inside its reach share,
   *  then hold broadside on it (stopped) and give up when the hold ends.
   *  False ⇒ still closing (fly to the spot). */
  private capitalHold(ctx: PilotModeContext, out: PilotModeGoal): boolean {
    const self = ctx.self, s = this.spot;
    const dx = s.x - self.x, dy = s.y - self.y;
    const r = PURSUE_BROADSIDE_REACH_FRAC * this.fireReach;
    if (this.holdUntil < 0) {
      if (dx * dx + dy * dy > r * r) return false;
      this.holdUntil = ctx.tick + PURSUE_BROADSIDE_HOLD_TICKS;
    }
    if (ctx.tick >= this.holdUntil) this.giveUp();
    out.kind = MODE_GOAL_FLY;
    out.facing = Math.atan2(-dx, dy) + Math.PI / 2; // side on to the spot
    out.vx = 0;
    out.vy = 0;
    out.boost = false;
    out.params = DEFAULT_PILOT_PARAMS;
    return true;
  }

  private giveUp(): void {
    this.gaveUpId = this.targetId;
    this.stop();
  }

  isDone(_ctx: PilotModeContext): boolean {
    return !this.on;
  }
}
