/**
 * Hunt search (peacetime job `JOB_SEARCH`): an expanding square (the standard
 * search pattern) round where the search began, legs `HUNT_LEG_SPACING_MUL`
 * sighting ranges apart (d, d, 2d, 2d, 3d, ...; each turn 90° left), the
 * first leg along the nose. Each leg is the brain's plain fly-to (player
 * controls); a leg counts as flown once inside the arrive radius, so the ship
 * rolls on without stopping. Waypoints are clamped inside the sector; once
 * the square outgrows the sector the search starts again from where the ship
 * is. A fight that ends restarts it from there (`reset`, set by the brain's
 * combat branch and `setHunt`).
 *
 * Sensors S7f, search where last seen (docs/architecture/sensors.md "S7f
 * search where last seen"): with nothing SEEN, a Hunt pilot first searches
 * the freshest hostile FADING spot its SIDE knows (`view.fadingContacts`, the
 * client ghost's exact spot) within `HUNT_SPOT_REACH_SENSOR_MUL` sensor
 * ranges, while fewer than `HUNT_SPOT_CAP` (fighters) / `HUNT_SPOT_CAP_CAPITAL`
 * (capitals) of its side claim that contact (`view.claims`). It flies to the
 * spot, then ONE small expanding square from it (the S7d sweep's
 * `PURSUE_SEARCH_LEGS` legs of `PURSUE_LEG_SENSOR_MUL` sensor ranges), the
 * first leg turned by (id hash % 4) × 90° so the searchers of one spot sweep
 * different quarters. It gives up when the square is flown, when the contact
 * is SEEN (the pick takes it) or when a fresher spot appears; the plain
 * square then resumes from the ship. Not Defensive, not Hold fire, not a
 * follower, not a guard post, not after a Fall back / Flee roll, not while
 * the S7d chase runs (and never its contact). No allocation.
 */
import { SECTOR_PLAYABLE_HALF_EXTENT } from '../../../shared-types/sectorBounds.js';
import type { AiEntity, AiFadingContact, AiWorldView } from '../../contracts/IAiBehaviour.js';
import { fnv1a32 } from '../../random/rng.js';
import { MORALE_OUTCOME } from '../tactics/morale.js';
import {
  HUNT_EDGE_FRAC, HUNT_LEG_SPACING_MUL, HUNT_SPOT_CAP, HUNT_SPOT_CAP_CAPITAL, HUNT_SPOT_FRESHER_SEC,
  HUNT_SPOT_REACH_SENSOR_MUL, MOVE_ARRIVE_SLOW_RADIUS, PURSUE_LEG_SENSOR_MUL, PURSUE_SEARCH_LEGS, TRAVEL_NONE,
} from '../hostileDroneTuning.js';
import {
  MODE_GOAL_MOVE_TO, type IPilotMode, type PilotModeContext, type PilotModeGoal, type PilotOrderModes,
} from '../tactics/manoeuvre.js';
import type { PursueBrain } from './pursueMode.js';

/** The brain as the spot search reads it (built once). */
export interface HuntSpotBrain extends PursueBrain {
  /** The S7d chase: its contact (and a given-up one) is never a search spot. */
  readonly pursue: { readonly on: boolean; readonly targetId: string | null; readonly gaveUpId: string | null };
  /** The brain's claim side (its allegiance). */
  readonly side: string;
  readonly capital: boolean;
  /** The range-free foe test (`TargetPick.isFoe`, on sight). */
  isFoe(id: string, allegiance: string, ownerId: string | null, view: AiWorldView): boolean;
}

export class SearchMode implements IPilotMode {
  /** Hunt (RTS Part B slice 6, `setHunt`): no leash, on-sight engagement out
   *  to the sensor range, and with nothing to fight the ship searches the
   *  sector in an expanding square round where the search began. */
  on = false;
  /** The search (re)starts from where the ship is on its next idle tick. */
  reset = true;
  /** S7f: the contact whose last-seen spot is being searched (null = none). */
  spotId: string | null = null;
  /** S7f: this ship's quarter (id hash % 4): the spot square's first leg
   *  turns by `quarter` × 90° from north. */
  quarter = 0;
  /** Current leg (0-based), its unit direction and its end point. */
  private leg = 0;
  private dirX = 0;
  private dirY = 1;
  private wpX = 0;
  private wpY = 0;
  /** S7f: game time (s) the spot was last seen; the spot given up on last. */
  private spotSeenAt = 0;
  private doneId: string | null = null;
  private doneSeenAt = 0;
  /** S7f: the fading list's beat last read (re-pick once a beat). */
  private listBeat = -1;
  private hashedId = '';
  private view: AiWorldView | null = null;

  /** `sensorRange`: the brain's sighting range (fixed per brain). */
  constructor(private readonly sensorRange: number, private readonly brain: HuntSpotBrain | null = null) {}

  /** Hunt on / off (`setHunt`): on lifts the guard leash, the move target,
   *  a travel and a follower role; a search not running restarts. */
  hunt(on: boolean, o: PilotOrderModes): void {
    if (on) {
      o.guard.on = false;
      o.course.moveTarget = null;
      o.travel.state = TRAVEL_NONE;
      o.flock.leaderId = null;
      o.course.leaderCruise = false;
      if (!this.on) this.reset = true;
    }
    this.on = on;
    if (!on) this.spotId = null;
  }

  /** A fight (the brain's combat branch): the search restarts from wherever
   *  it ends, and a spot search is over (the pick took over). */
  fought(): void {
    if (!this.on) return;
    this.reset = true;
    this.spotId = null;
  }

  /**
   * S7f, each peacetime tick (before the job is chosen): end the spot search
   * when the contact is SEEN, a fight reset the search or the pilot may no
   * longer search; once a beat, take the freshest hostile FADING spot in
   * reach whose claim count is under the cap.
   */
  sense(self: AiEntity, view: AiWorldView): void {
    this.view = view;
    const b = this.brain;
    if (b === null) return;
    if (this.reset || !this.on || !this.allowed(b)) this.spotId = null;
    else if (this.spotId !== null && view.sees?.(self.id, this.spotId) === true) this.endSpot();
    if (!this.on || view.fadingContacts === undefined || !this.allowed(b)) return;
    const list = view.fadingContacts(self.id);
    if (list === undefined || list.beat === this.listBeat) return;
    this.listBeat = list.beat;
    const now = view.tick * view.dtSec, reach = HUNT_SPOT_REACH_SENSOR_MUL * this.sensorRange;
    const cap = b.capital ? HUNT_SPOT_CAP_CAPITAL : HUNT_SPOT_CAP;
    let best: AiFadingContact | null = null, bestAt = -Infinity;
    for (const c of list.items) {
      const at = now - c.ageSec;
      if (at <= bestAt || (this.spotId !== null && at <= this.spotSeenAt + HUNT_SPOT_FRESHER_SEC)) continue;
      if (c.id === b.pursue.targetId || c.id === b.pursue.gaveUpId) continue;
      if (c.id === this.doneId && at <= this.doneSeenAt + HUNT_SPOT_FRESHER_SEC) continue;
      const dx = c.x - self.x, dy = c.y - self.y;
      if (dx * dx + dy * dy > reach * reach) continue;
      if (c.id !== this.spotId && view.claims !== undefined && view.claims.count(b.side, c.id) >= cap) continue;
      if (!b.isFoe(c.id, c.allegiance, c.ownerId, view)) continue;
      best = c; bestAt = at;
    }
    if (best !== null) this.startSpot(self, best, bestAt);
  }

  /** Aggressive, not holding fire, not a follower or a guard, not running,
   *  not chasing (S7d). */
  private allowed(b: HuntSpotBrain): boolean {
    const m = b.morale.last;
    return b.tgt.engageOnSight && !b.tgt.holdFire && b.flock.leaderId === null && !b.guard.on && !b.pursue.on
      && m !== MORALE_OUTCOME.FallBack && m !== MORALE_OUTCOME.Flee;
  }

  /** Fly to `c`'s spot, then one square from it, first leg in my quarter. */
  private startSpot(self: AiEntity, c: AiFadingContact, seenAt: number): void {
    if (self.id !== this.hashedId) { this.hashedId = self.id; this.quarter = fnv1a32(self.id) % 4; }
    this.spotId = c.id;
    this.spotSeenAt = seenAt;
    this.reset = false;
    this.leg = 0;
    this.wpX = c.x;
    this.wpY = c.y;
    // North (0, 1) turned `quarter` × 90° left: (0,1), (-1,0), (0,-1), (1,0).
    const q = this.quarter;
    this.dirX = q === 1 ? -1 : q === 3 ? 1 : 0;
    this.dirY = q === 0 ? 1 : q === 2 ? -1 : 0;
  }

  /** The spot search is over: not again until the contact is seen later. */
  private endSpot(): void {
    this.doneId = this.spotId;
    this.doneSeenAt = this.spotSeenAt;
    this.spotId = null;
    this.reset = true;
  }

  begin(_ctx: PilotModeContext): void {}

  writeGoal(ctx: PilotModeContext, out: PilotModeGoal): void {
    const self = ctx.self;
    const lim = SECTOR_PLAYABLE_HALF_EXTENT * HUNT_EDGE_FRAC;
    if (this.spotId !== null && this.spotGoal(self, lim)) {
      this.view?.claims?.claim(self.id, this.brain!.side, this.spotId);
      out.kind = MODE_GOAL_MOVE_TO;
      out.tx = this.wpX;
      out.ty = this.wpY;
      out.cruiseCap = -1;
      out.boost = false;
      return;
    }
    const d = HUNT_LEG_SPACING_MUL * this.sensorRange;
    if (this.reset) {
      this.reset = false;
      this.leg = 0;
      this.dirX = -Math.sin(self.angle);
      this.dirY = Math.cos(self.angle);
      this.wpX = self.x;
      this.wpY = self.y;
      this.nextLeg(d, lim);
    }
    // This leg flown (or clamped to where the ship already is): the next.
    for (let i = 0; i < 4; i++) {
      const dx = this.wpX - self.x;
      const dy = this.wpY - self.y;
      if (dx * dx + dy * dy > MOVE_ARRIVE_SLOW_RADIUS * MOVE_ARRIVE_SLOW_RADIUS) break;
      this.leg++;
      // Turn 90° left: (x, y) → (-y, x).
      const t = this.dirX;
      this.dirX = -this.dirY;
      this.dirY = t;
      if ((Math.floor(this.leg / 2) + 1) * d > 2 * lim) {
        // The square covers the sector: a new one from here.
        this.leg = 0;
        this.wpX = self.x;
        this.wpY = self.y;
      }
      this.nextLeg(d, lim);
    }
    out.kind = MODE_GOAL_MOVE_TO;
    out.tx = this.wpX;
    out.ty = this.wpY;
    out.cruiseCap = -1;
    out.boost = false;
  }

  /** S7f: advance the spot square (leg 0 = flying to the spot; then d, d,
   *  2d, 2d, the first in my quarter, each next 90° left). False once it is
   *  flown: the plain square resumes from the ship (`reset`). */
  private spotGoal(self: AiEntity, lim: number): boolean {
    const d = PURSUE_LEG_SENSOR_MUL * this.sensorRange;
    for (let i = 0; i < 2; i++) {
      const dx = this.wpX - self.x, dy = this.wpY - self.y;
      if (dx * dx + dy * dy > MOVE_ARRIVE_SLOW_RADIUS * MOVE_ARRIVE_SLOW_RADIUS) break;
      if (this.leg >= PURSUE_SEARCH_LEGS) { this.endSpot(); return false; }
      if (this.leg > 0) { const t = this.dirX; this.dirX = -this.dirY; this.dirY = t; }
      this.leg++;
      this.nextLeg(d, lim, this.leg - 1);
    }
    return true;
  }

  /** Open-ended: the hunt ends by order, not by the search. */
  isDone(_ctx: PilotModeContext): boolean {
    return false;
  }

  /** The end of leg `leg` from the last waypoint, clamped inside the sector. */
  private nextLeg(d: number, lim: number, leg = this.leg): void {
    const len = (Math.floor(leg / 2) + 1) * d;
    let x = this.wpX + this.dirX * len;
    let y = this.wpY + this.dirY * len;
    if (x > lim) x = lim; else if (x < -lim) x = -lim;
    if (y > lim) y = lim; else if (y < -lim) y = -lim;
    this.wpX = x;
    this.wpY = y;
  }
}
