/**
 * Flock follow (peacetime job `JOB_FLOCK`): leader-led flocking (non-combat
 * herding), the FOLLOWER path. Continuously steer toward a standard boids
 * blend resolved against LIVE poses every tick: COHESION toward the leader
 * with an ARRIVAL ramp (slows as it nears the follow-distance — "slow down
 * once close"), ALIGNMENT with the leader's heading (the herd flies as one
 * along the leader's course), and SEPARATION from squad neighbours (holds
 * spacing, spreads the blob into a herd). The wanted velocity is the calm
 * cruise scaled by the boids magnitude — NO boost: the arrival ramp + the
 * pilot's braking settle the follower into the cluster with no
 * overshoot/fling, and the LEADER is throttled / waits (see
 * `LEADER_CRUISE_THROTTLE` + the director) so a full-cruise follower can
 * catch it. The boids maths lives in `flocking.ts`.
 *
 * FORMATION SLOTS (F2b): a follower given a slot (`setFlockFollow` `slot`,
 * from the group Move's slot generator, `fleetSpreadMove.ts`) holds that
 * slot beside the MOVING leader instead of the cohesion blob: the slot is
 * its offset turned into the leader's travel frame (`formationSlotPoint`),
 * and the wanted velocity is the leader's own velocity (feed-forward) plus
 * an arrive-to-slot correction. Separation from wingmates stays.
 *
 * The brain calls `sense` first: with the leader gone (or no resolver) the
 * ship flies its next job instead (`pilotJob(JOB_ORDER_NO_FLOCK)`).
 */
import type { ShipKind } from '../../../shared-types/shipKinds.js';
import { shipTuning } from '../../../shared-types/shipScale/tuning.js';
import { navHull } from '../../../shared-types/shipScale/navTuning.js';
import type { AiEntity, AiEntityPoseOut, AiWorldView, FlockSlotOffset, IAiNavRoutes } from '../../contracts/IAiBehaviour.js';
import {
  addAlignment,
  addCohesion,
  addSeparation,
  FLOCK_COHESION_GAIN,
  formationSlotPoint,
  leaderDetour,
  makeFlockAccumulator,
  makeFlockOutput,
  makeFormationSlotPoint,
  resetFlock,
  resolveFlock,
  type FlockAccumulator,
  type FlockOutput,
  type FormationSlotPoint,
} from '../flocking.js';
import { CALM_CRUISE_FRAC, FLOCK_ACTIVITY_GAP_MUL, FLOCK_CATCH_UP, FLOCK_LEADER_CLEAR_AIM, FLOCK_SLOT_ACROSS_TAN, FLOCK_SLOT_CLOSE_CRUISE_FRAC, FLOCK_SLOT_EASE_SEPS, FLOCK_SLOT_HEADING_MIN_FRAC, TRAVEL_NONE } from '../hostileDroneTuning.js';
import { arrive, makeSteerOutput, type SteerOutput } from '../steering.js';
import { brakingSpeed, DEFAULT_PILOT_PARAMS, facingOf, type PilotHandling } from '../virtualPilot.js';
import {
  MODE_GOAL_FLY, type IPilotMode, type PilotModeContext, type PilotModeGoal, type PilotOrderModes,
} from '../tactics/manoeuvre.js';
import type { MoveToHelm } from '../pilot/moveTo.js';

export class FlockMode implements IPilotMode {
  /** The leader this ship follows; null = none (it leads or flies alone).
   *  The brain's `pilotJob()` reads it. */
  leaderId: string | null = null;
  /** The last `sense()` found the leader: false ⇒ `tick()` flew the next
   *  job instead, and the panel reports that one. */
  live = false;
  /** Squad member ids for the separation rule. Owned (copied on assignment)
   *  so the director may reuse its source array. */
  private readonly memberIds: string[] = [];
  /** Alloc-free flocking scratch (invariant #14) — all allocated once here. */
  private readonly acc: FlockAccumulator = makeFlockAccumulator();
  private readonly out: FlockOutput = makeFlockOutput();
  private readonly leader: AiEntityPoseOut = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
  private readonly neighbour: AiEntityPoseOut = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
  /** Squared distance to the leader at the last flock tick (Infinity until
   *  one), and the leader it was measured to: the panel's activity. */
  private gap2 = Infinity;
  private leaderPrev: string | null = null;
  /** This tick's resolver and routes (set by `sense`). */
  private resolve: AiWorldView['resolveEntityInto'] = undefined;
  private nav: IAiNavRoutes | null = null;
  /** Reused arrive() output for the single-file route (invariant #14). */
  private readonly steer: SteerOutput = makeSteerOutput();
  /** The formation slot (F2b) in the leader's travel frame; `hasSlot`
   *  false = the cohesion pack. Copied on assignment. */
  private hasSlot = false;
  private slotAlong = 0;
  private slotAcross = 0;
  /** The slot's travel heading (`FlockSlotOffset.heading`), NaN = none:
   *  the frame for a near-stopped leader instead of its facing. */
  private slotHeading = NaN;
  /** Keep this far from the leader's centre (`FlockSlotOffset.leaderClear`). */
  private leaderClear = 0;
  /** The slots' spacing share (`FlockSlotOffset.spacing`): separation scales with it. */
  private slotSpacing = 1;
  /** The brain's fly-to: a formation slot's leg rounds a parked hull on its
   *  hull detour (`MoveToHelm.roundHull`), as a Move does. */
  helm: MoveToHelm | null = null;
  /** This tick's slot point (#14). */
  private readonly slot: FormationSlotPoint = makeFormationSlotPoint();

  /** Follow `leaderId` with squad `memberIds` (`setFlockFollow`), in
   *  `slot` when given (formations F2b). */
  follow(leaderId: string, memberIds: readonly string[], slot?: Readonly<FlockSlotOffset>): void {
    this.leaderId = leaderId;
    this.hasSlot = slot !== undefined;
    this.slotAlong = slot?.along ?? 0;
    this.slotAcross = slot?.across ?? 0;
    this.slotHeading = slot?.heading ?? NaN;
    this.leaderClear = slot?.leaderClear ?? 0;
    this.slotSpacing = slot?.spacing ?? 1;
    if (this.leaderPrev !== leaderId) this.gap2 = Infinity;
    this.leaderPrev = leaderId;
    this.memberIds.length = 0;
    for (let i = 0; i < memberIds.length; i++) this.memberIds.push(memberIds[i]!);
  }

  /** The follow order (`setFlockFollow`): following is the ship's job, so
   *  it ends the course, a travel and a hunt (RTS squads). */
  followOrder(leaderId: string, memberIds: readonly string[], o: PilotOrderModes, slot?: Readonly<FlockSlotOffset>): void {
    o.course.moveTarget = null;
    o.travel.state = TRAVEL_NONE;
    o.search.on = false;
    this.follow(leaderId, memberIds, slot);
    o.course.leaderCruise = false;
  }

  /** Read the leader's live pose; false when it (or the resolver) is gone. */
  sense(view: AiWorldView): boolean {
    const resolve = view.resolveEntityInto;
    this.resolve = resolve;
    this.nav = view.nav ?? null;
    this.live = resolve !== undefined && this.leaderId !== null && resolve(this.leaderId, this.leader);
    return this.live;
  }

  /** Activity: close enough to its pack to count as guarding it. */
  isWithPack(kind: ShipKind): boolean {
    const r = FLOCK_ACTIVITY_GAP_MUL * shipTuning(kind).flockFollow;
    return this.gap2 <= r * r;
  }

  begin(_ctx: PilotModeContext): void {}

  writeGoal(ctx: PilotModeContext, out: PilotModeGoal): void {
    const self = ctx.self;
    const resolve = this.resolve!;
    const leaderX = this.leader.x;
    const leaderY = this.leader.y;
    const acc = this.acc;
    resetFlock(acc);
    // COHESION toward the leader (its position is the herd's anchor — followers
    // bunch AROUND it) with the arrival ramp baked into addCohesion. SEPARATION
    // from every squad neighbour (incl. the leader) so they cluster around it at
    // a spacing rather than piling on. ALIGNMENT with the leader's heading so the
    // herd flies the course as one + keeps pace.
    const tuning = shipTuning(ctx.kind);
    const h = ctx.handling;
    const slotted = this.hasSlot;
    if (slotted) {
      // A travel heading is a fixed frame (never the leader's velocity).
      const l = this.leader, hd = this.slotHeading, fixed = hd === hd;
      formationSlotPoint(leaderX, leaderY, l.vx, l.vy, fixed ? hd : l.angle, this.slotAlong, this.slotAcross, fixed ? Infinity : h.cruiseSpeed * FLOCK_SLOT_HEADING_MIN_FRAC, this.slot);
    } else addCohesion(acc, self.x, self.y, leaderX, leaderY, FLOCK_COHESION_GAIN, tuning.flockFollow);
    // The panel's gap: to the slot when slotted, else to the leader.
    const gx = (slotted ? this.slot.x : leaderX) - self.x;
    const gy = (slotted ? this.slot.y : leaderY) - self.y;
    this.gap2 = gx * gx + gy * gy;
    for (let i = 0; i < this.memberIds.length; i++) {
      const mid = this.memberIds[i]!;
      if (mid === self.id) continue;
      const mx = mid === this.leaderId ? leaderX : (resolve(mid, this.neighbour) ? this.neighbour.x : NaN);
      if (Number.isNaN(mx)) continue;
      const my = mid === this.leaderId ? leaderY : this.neighbour.y;
      addSeparation(acc, self.x, self.y, mx, my, slotted ? tuning.flockSeparation * this.slotSpacing : tuning.flockSeparation);
    }
    if (!slotted) addAlignment(acc, this.leader.angle);
    const lv = Math.hypot(this.leader.vx, this.leader.vy);
    // A slotted follower closes on its slot at its own (no-boost) cruise,
    // whatever the leader does (a leader holding for the form-up is
    // stopped); near the slot the arrive ramp (`brakingSpeed`) hands it to
    // the leader's velocity. The cohesion pack keeps the calm-cruise pace.
    const pace = slotted
      ? Math.min(h.maxSpeed, h.cruiseSpeed * FLOCK_SLOT_CLOSE_CRUISE_FRAC)
      : Math.min(h.maxSpeed, Math.max(h.cruiseSpeed * CALM_CRUISE_FRAC, lv * FLOCK_CATCH_UP));
    out.kind = MODE_GOAL_FLY;
    out.boost = false;
    out.params = DEFAULT_PILOT_PARAMS;
    if (this.singleFile(ctx, self, resolve, leaderX, leaderY, pace, out)) return;
    if (slotted) { this.slotGoal(self, h, pace, tuning.flockSeparation * this.slotSpacing, out); return; }
    const flock = resolveFlock(acc, this.out);
    if (flock.thrustScale <= 1e-4) {
      out.facing = self.angle;
      out.vx = 0;
      out.vy = 0;
      return;
    }
    // Calm cruise scaled by the boids desired-velocity magnitude. As the follower
    // settles at the follow-radius, cohesion ramps to ~0 and separation cancels
    // it, so the magnitude shrinks toward the alignment term alone → the pilot
    // eases off (and brakes the residual). A leader faster than that (a pilot
    // flying the squad's lead ship, RTS Part B slice 10; it cannot be made to
    // wait) sets the pace: a little over its speed so the pack closes up,
    // never over this ship's top speed and never boosting. An AI pilots' pack
    // leader is throttled below the calm cruise, so its pack is unchanged.
    const speed = pace * flock.thrustScale;
    out.facing = facingOf(flock.dirX, flock.dirY);
    out.vx = flock.dirX * speed;
    out.vy = flock.dirY * speed;
  }

  /**
   * Formation slot (F2b): fly the leader's velocity (feed-forward) plus an
   * arrive-to-slot correction (at most `pace`, slow enough to stop on the
   * slot: `brakingSpeed`), plus the separation push from wingmates at the
   * calm cruise (`this.acc` holds only separation here). Capped at the top
   * speed, never boosting. Faces the wanted velocity; settled on a slot of a
   * stopped leader it faces the leader's travel heading. A straight line to
   * the slot through the leader's hull (`leaderClear`) is flown round it
   * (`detour`), and one through any other parked hull on the Move's hull
   * detour (`helm`): a slot path keeps the steering rule, never through a hull.
   */
  private slotGoal(self: AiEntity, h: PilotHandling, pace: number, sep: number, out: PilotModeGoal): void {
    const slot = this.slot;
    const d = Math.hypot(slot.x - self.x, slot.y - self.y);
    const hm = this.helm;
    let tx = slot.x, ty = slot.y, round = this.detour(self);
    if (round) { tx = this.detourPt.x; ty = this.detourPt.y; }
    else if (hm !== null && hm.slotClear(self, tx, ty)) { tx = hm.detour.slotX; ty = hm.detour.slotY; round = true; }
    let ex = tx - self.x, ey = ty - self.y;
    const hull = hm !== null && hm.roundHull(self, tx, ty);
    if (hull) { ex = hm.detour.dirX; ey = hm.detour.dirY; round = true; }
    const e = Math.hypot(ex, ey);
    // Rounding a hull, the leader's velocity is not added: it would carry
    // the follower on through the hull its slot sweeps across.
    let vx = hull ? 0 : this.leader.vx, vy = hull ? 0 : this.leader.vy;
    if (d > 1e-6 && e > 1e-6) {
      const c = Math.min(pace, brakingSpeed(h, d));
      const lv = Math.hypot(this.leader.vx, this.leader.vy);
      const s = hull ? Math.max(c, lv) : c;
      let cx = (ex / e) * s, cy = (ey / e) * s;
      // Beside a FAST leader, ease across onto the slot: the sideways part of
      // the correction is capped near the slot so the nose stays close to the
      // leader's course (a ship turns to slide sideways; a full-pace
      // correction swung the nose ~36° off it and hunted left / right). The
      // speed this ship has to spare over the leader may always go sideways:
      // behind a slow leader the cap never bites.
      if (!round && lv >= h.cruiseSpeed * FLOCK_SLOT_HEADING_MIN_FRAC) {
        const fx = slot.fx, fy = slot.fy;
        const along = cx * fx + cy * fy;
        let across = cy * fx - cx * fy; // + = to the left of the course
        const cap = Math.max(lv * FLOCK_SLOT_ACROSS_TAN, h.cruiseSpeed - lv) * Math.max(1, d / (FLOCK_SLOT_EASE_SEPS * sep));
        if (across > cap) across = cap; else if (across < -cap) across = -cap;
        cx = fx * along - fy * across; cy = fy * along + fx * across;
      }
      vx += cx; vy += cy;
    }
    const calm = h.cruiseSpeed * CALM_CRUISE_FRAC;
    vx += this.acc.x * calm; vy += this.acc.y * calm;
    // Ahead of its slot in a fixed travel frame (a temporary squad), never
    // fly back along it: wait for the slot to come (the leader sets off for
    // it, `formUpGap`). Six destroyers abreast turned round to wedge slots
    // behind them, then round again once the leader went (group Move).
    const along = vx * slot.fx + vy * slot.fy;
    if (!round && this.slotHeading === this.slotHeading && along < 0 && (slot.x - self.x) * slot.fx + (slot.y - self.y) * slot.fy < 0) {
      vx -= along * slot.fx; vy -= along * slot.fy;
    }
    const v = Math.hypot(vx, vy);
    if (v > h.maxSpeed) { vx *= h.maxSpeed / v; vy *= h.maxSpeed / v; }
    const still = v < h.cruiseSpeed * FLOCK_SLOT_HEADING_MIN_FRAC;
    out.facing = still ? facingOf(slot.fx, slot.fy) : facingOf(vx, vy);
    out.vx = vx;
    out.vy = vy;
  }

  /** The point to fly at instead of the slot (#14). */
  private readonly detourPt = { x: 0, y: 0 };

  /** Round the leader's hull (`leaderDetour`): true with `detourPt` set. */
  private detour(self: AiEntity): boolean {
    const r = this.leaderClear;
    return r > 0 && leaderDetour(self.x, self.y, this.slot.x, this.slot.y, this.leader.x, this.leader.y, r, FLOCK_LEADER_CLEAR_AIM, this.detourPt);
  }

  /**
   * Single file round rock (navigation slice 10, owner 2026-11-17): a
   * follower routes to the ship ahead of it in squad order (the one before it
   * in the member list; the first, or one with none found, the leader). Open
   * space answers straight and the herd flocks as before (false). With rock
   * between, it flies that route and stops a follow distance behind the ship
   * ahead, so the squad strings out through the gap one behind the other.
   */
  private singleFile(ctx: PilotModeContext, self: AiEntity, resolve: NonNullable<AiWorldView['resolveEntityInto']>, leaderX: number, leaderY: number, pace: number, out: PilotModeGoal): boolean {
    const nav = this.nav;
    if (nav === null) return false;
    let ax = leaderX, ay = leaderY;
    const ids = this.memberIds;
    for (let i = ids.indexOf(self.id) - 1; i >= 0; i--) {
      const id = ids[i]!;
      if (id === this.leaderId) break;
      if (resolve(id, this.neighbour)) { ax = this.neighbour.x; ay = this.neighbour.y; break; }
    }
    const t = shipTuning(ctx.kind);
    if (!nav.waypoint(self.id, self.x, self.y, ax, ay, navHull(ctx.kind), t.wingmanArrive, true, self.angle)) return false;
    const dx = ax - self.x, dy = ay - self.y;
    if (dx * dx + dy * dy <= t.flockFollow * t.flockFollow) {
      out.facing = self.angle; out.vx = 0; out.vy = 0;
      return true;
    }
    const w = arrive(self.x, self.y, nav.wpX, nav.wpY, 1, this.steer);
    const v = Math.min(pace, brakingSpeed(ctx.handling, nav.ahead), nav.turnSpeed);
    out.facing = facingOf(w.dirX, w.dirY); out.vx = w.dirX * v; out.vy = w.dirY * v;
    return true;
  }

  /** Open-ended: the flock ends by order (a new job setter). */
  isDone(_ctx: PilotModeContext): boolean {
    return false;
  }
}
