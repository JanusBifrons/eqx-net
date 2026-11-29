/**
 * Form up, then go (formations F3): the pieces of a TEMPORARY squad that
 * `FleetCommandSubsystem` calls. A group Move of loose ships becomes a squad
 * on the squad path: the largest hull leads (ties: the first mover) and flies
 * the Move from the lead slot; the others follow in their formation slots
 * (F2b, `squadFollowSlot.ts`), in the order of the slots the ONE group-Move
 * generator gave them (`spreadMoveSlots`), so when the squad dissolves at the
 * goal each flies its own Move to exactly that slot. The leader holds until
 * the followers are on their slots (`core/ai/formUpWait.ts`).
 *
 * Command-time pieces run on `onMessage`, the gap on the room tick: all
 * allocation-free (#14), over reused scratch.
 */
import { beginFormUp, makeFormUpWait, stepFormUp } from '../../core/ai/formUpWait.js';
import { formationSlotPoint, makeFormationSlotPoint } from '../../core/ai/flocking.js';
import { FLOCK_SLOT_HEADING_MIN_FRAC, FORM_UP_TURN_COS, FORM_UP_TURN_LEG_MUL } from '../../core/ai/hostileDroneTuning.js';
import { facingOf } from '../../core/ai/virtualPilot.js';
import type { FleetEntry, FleetPose as Pose, TempFormUp } from './fleetCommandTypes.js';
import { fillSquadSlotKinds, fillSquadSlotSizes } from './squadFollowSlot.js';

/** Slots a temporary squad can have (≥ `FLEET_SQUAD_MAX`, which lives in
 *  `FleetCommandSubsystem.ts`; importing it here would be a cycle). */
const FLEET_SQUAD_SLOTS_MAX = 64;
import {
  DEFAULT_GROUP_MOVE_SHAPE, groupSlotOffset, spreadMoveSlots,
  type EscortRingOut, type FleetFormationShape, type FleetSpreadScratch, type FormationSlotOffset,
} from './fleetSpreadMove.js';

export function makeTempFormUp(): TempFormUp {
  return { ...makeFormUpWait(), spacing: 0, gapSpacings: 0, issuedHold: false };
}

/** A fresh temporary squad (or a new Move for one): wait again. */
export function beginTempFormUp(f: TempFormUp, spacing: number): void {
  beginFormUp(f);
  f.spacing = spacing;
  f.issuedHold = false;
}

/**
 * After `spreadMoveSlots(n, ...)`: may this Move form up? False when a
 * follower (any mover but the first largest hull, the leader-to-be) has a
 * trip to its slot (its pose to `outX/Y`) shorter than
 * `FORM_UP_TURN_LEG_MUL` of its turning radii: it could not turn into the
 * formation and back on the way, so the group flies straight to its slots.
 * `pose` is the caller's scratch; an unread pose does not block.
 */
export function formUpFits(
  movers: readonly (FleetEntry | null)[], n: number, s: FleetSpreadScratch, readPose: (id: string, out: Pose) => boolean, pose: Pose,
): boolean {
  let lead = 0;
  for (let i = 1; i < n; i++) if (movers[i]!.spacing > movers[lead]!.spacing) lead = i;
  for (let i = 0; i < n; i++) {
    if (i === lead || !readPose(movers[i]!.id, pose)) continue;
    const leg = Math.hypot(s.outX[i]! - pose.x, s.outY[i]! - pose.y);
    if (leg < FORM_UP_TURN_LEG_MUL * movers[i]!.turnRadius) return false;
  }
  return true;
}

/**
 * After `spreadMoveSlots(n, ...)` on `movers`: pick the leader (largest
 * `spacing`; ties to the mover the spread gave the lead slot, else the
 * first: ties to the first put a line's END ship in the lead, and the rest
 * crossed behind it to reach their wedge slots), give it the lead slot (slot 0, the goal) by
 * swapping with the mover that had it, and write the squad order into
 * `memberIds`: the leader, then the others by slot. Returns the leader's index.
 * `forcedLead` (a standing squad, `uncrossSquadOrder`): that mover leads,
 * whatever its size.
 */
export function layOutTempSquad(
  movers: readonly (FleetEntry | null)[], n: number, s: FleetSpreadScratch, memberIds: string[], forcedLead = -1,
): number {
  let lead = 0;
  for (let i = 1; i < n; i++) if (movers[i]!.spacing > movers[lead]!.spacing) lead = i;
  if (forcedLead >= 0) lead = forcedLead;
  const used = s.used, bySlot = s.order;
  for (let k = 0; k < n; k++) used[k] = 0;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < n; k++) {
      if (used[k] === 1 || s.outX[i] !== s.slotX[k] || s.outY[i] !== s.slotY[k]) continue;
      used[k] = 1; bySlot[k] = i;
      break;
    }
  }
  const had = bySlot[0]!;
  if (forcedLead < 0 && movers[had]!.spacing === movers[lead]!.spacing) lead = had;
  if (had !== lead) {
    let k = 1;
    while (bySlot[k] !== lead) k++;
    bySlot[k] = had; bySlot[0] = lead;
    s.outX[had] = s.slotX[k]!; s.outY[had] = s.slotY[k]!;
    s.outX[lead] = s.slotX[0]!; s.outY[lead] = s.slotY[0]!;
  }
  memberIds.length = 0;
  for (let k = 0; k < n; k++) memberIds.push(movers[bySlot[k]!]!.id);
  return lead;
}

/**
 * A STANDING squad's member order (formations F2b): `members` are its `n`
 * attached members (the caller's scratch), `lead` the leader's index. The
 * followers take the slots of `shape` the ONE group-Move generator gives
 * them (`spreadMoveSlots`: nearest slot + uncross pass, so no two paths
 * cross) and `memberIds` is rewritten leader first, then by slot (the order
 * `squadFollowSlot` reads). Frame: the group centre to the goal (gx, gy) for
 * a Move; NaN = the leader's facing (`formSquad`; the match is translation-
 * invariant, so a goal one leader spacing ahead of the centre does).
 * Unchanged (false) for `keepShape` or when a pose cannot be read.
 */
export function uncrossSquadOrder(
  members: readonly (FleetEntry | null)[], n: number, lead: number, s: FleetSpreadScratch, shape: FleetFormationShape,
  readPose: (id: string, out: Pose) => boolean, pose: Pose, memberIds: string[], gx: number, gy: number,
): boolean {
  if (shape === 'keepShape' || n < 2) return false;
  let cx = 0, cy = 0, angle = 0;
  for (let i = 0; i < n; i++) {
    const e = members[i]!;
    if (!readPose(e.id, pose)) return false;
    s.size[i] = e.spacing; s.kind[i] = e.kindId; s.offX[i] = pose.x; s.offY[i] = pose.y;
    cx += pose.x; cy += pose.y;
    if (i === lead) angle = pose.angle;
  }
  if (Number.isNaN(gx) || Number.isNaN(gy)) {
    const step = members[lead]!.spacing; // forward = (-sin, cos) of the ship angle (`facingOf`)
    gx = cx / n - Math.sin(angle) * step; gy = cy / n + Math.cos(angle) * step;
  }
  spreadMoveSlots(n, gx, gy, s, shape);
  layOutTempSquad(members, n, s, memberIds, lead);
  return true;
}

/** The group's travel heading for a temporary squad (formations F3): from
 *  the leader's pose to its Move goal, in the ship angle convention
 *  (`facingOf`); undefined when the pose cannot be read or it sits on the
 *  goal. The slot frame while the leader holds (`FlockSlotOffset.heading`). */
export function travelHeading(
  readPose: (id: string, out: Pose) => boolean, leaderId: string, gx: number, gy: number, pose: Pose,
): number | undefined {
  if (!readPose(leaderId, pose)) return undefined;
  const dx = gx - pose.x, dy = gy - pose.y;
  return dx * dx + dy * dy > 1 ? facingOf(dx, dy) : undefined;
}

/** Turn the slots `spreadMoveSlots` laid (`slotX/Y`, `outX/Y`; frame `s.fwd`)
 * round the goal (tx, ty) into the leader's `heading` (`travelHeading`), the
 * frame the squad flies them in, so at the goal each follower's own Move
 * slot is the slot it already holds. Without it a leader far from the group
 * centre (a battleship behind its fighters) put every follower on a line
 * turned from the one it flew, a long cross-over after the squad dissolved. */
export function turnSlotsToHeading(n: number, tx: number, ty: number, s: FleetSpreadScratch, heading: number): void {
  const gx = -Math.sin(heading), gy = Math.cos(heading);
  const c = s.fwd.x * gx + s.fwd.y * gy, sn = s.fwd.x * gy - s.fwd.y * gx;
  if (c > 0 && Math.abs(sn) < 1e-9) return; // already the leader's frame
  for (let i = 0; i < n; i++) {
    let dx = s.slotX[i]! - tx, dy = s.slotY[i]! - ty;
    s.slotX[i] = tx + dx * c - dy * sn; s.slotY[i] = ty + dx * sn + dy * c;
    dx = s.outX[i]! - tx; dy = s.outY[i]! - ty;
    s.outX[i] = tx + dx * c - dy * sn; s.outY[i] = ty + dx * sn + dy * c;
  }
  s.fwd.x = gx; s.fwd.y = gy;
}

const offset: FormationSlotOffset = { along: 0, across: 0 };
const ring: EscortRingOut = { along: 0, across: 0, radius: 0 };
const slotPt = makeFormationSlotPoint();
const ringPt = makeFormationSlotPoint();
const SIZE_SCRATCH = new Float64Array(FLEET_SQUAD_SLOTS_MAX);
const KIND_SCRATCH: string[] = Array.from({ length: FLEET_SQUAD_SLOTS_MAX }, () => '');
let sizeById: ReadonlyMap<string, FleetEntry> | undefined;
const entrySize = (id: string): number => sizeById?.get(id)?.spacing ?? 0;
const entryKind = (id: string): string => sizeById?.get(id)?.kindId ?? '';

/**
 * The worst follower-to-slot distance of a temporary squad: each follower's
 * slot beside the leader's live pose, laid out exactly as it flies it
 * (`squadFollowSlot` + the brain's `formationSlotPoint`: per-ship slot
 * sizes, the squad's fixed travel `heading` frame) in the
 * squad's `shape` (formations F4; keepShape makes no temporary squad, so it
 * never reaches here: it reads as the default). -1 when the leader pose
 * cannot be read. `leaderPose` / `pose` are the caller's scratch. `out`
 * gets the worst gap in units of that follower's OWN spacing (the wait's
 * on-slot test, `stepFormUp`). A mixed squad's escort (`groupSlotOffset`)
 * counts only its distance off its RING (radial): the wait is for the
 * capitals' shape plus a ring near enough, never each escort's own station
 * (it slides round the ring on the way).
 */
export function formUpGap(
  memberIds: readonly string[], leaderId: string, byId: ReadonlyMap<string, FleetEntry>,
  readPose: (id: string, out: Pose) => boolean, leaderPose: Pose, pose: Pose,
  shape: FleetFormationShape = DEFAULT_GROUP_MOVE_SHAPE, heading?: number, out?: { gapSpacings: number },
): number {
  if (out !== undefined) out.gapSpacings = 0;
  if (!readPose(leaderId, leaderPose)) return -1;
  const slots = shape === 'keepShape' ? 'wedge' : shape;
  sizeById = byId;
  const n = fillSquadSlotSizes(memberIds, leaderId, entrySize, SIZE_SCRATCH);
  fillSquadSlotKinds(memberIds, leaderId, entryKind, KIND_SCRATCH);
  sizeById = undefined;
  const sizes = SIZE_SCRATCH;
  let k = 0, worst = 0;
  for (let i = 0; i < memberIds.length; i++) {
    const id = memberIds[i]!;
    if (id === leaderId) continue;
    k++;
    const m = byId.get(id);
    if (m === undefined || !readPose(id, pose)) continue;
    if (k >= sizes.length) break;
    groupSlotOffset(k, n, sizes, KIND_SCRATCH, slots, offset, ring);
    const lp = leaderPose, minV = heading === undefined ? m.cruiseSpeed * FLOCK_SLOT_HEADING_MIN_FRAC : Infinity;
    formationSlotPoint(lp.x, lp.y, lp.vx, lp.vy, heading ?? lp.angle, offset.along, offset.across, minV, slotPt);
    if (ring.radius > 0) {
      formationSlotPoint(lp.x, lp.y, lp.vx, lp.vy, heading ?? lp.angle, ring.along, ring.across, minV, ringPt);
      const off = Math.abs(Math.hypot(pose.x - ringPt.x, pose.y - ringPt.y) - ring.radius);
      if (off > worst) worst = off;
      const own = sizes[k]!;
      if (out !== undefined && own > 0 && off / own > out.gapSpacings) out.gapSpacings = off / own;
      continue;
    }
    // Ahead of its slot along the travel frame only its sideways error is
    // waited for: the leader setting off brings the slot to it (it waits for
    // it, never flies back: `FlockMode.slotGoal`). Holding for the whole
    // error turned six destroyers abreast round to wedge slots behind them;
    // ignoring it all left them 5000 u wide of the wedge (group Move).
    const ex = pose.x - slotPt.x, ey = pose.y - slotPt.y, along = ex * slotPt.fx + ey * slotPt.fy;
    const d = along > 0 ? Math.abs(ex * slotPt.fy - ey * slotPt.fx) : Math.hypot(ex, ey);
    if (d > worst) worst = d;
    const own = sizes[k]!;
    if (out !== undefined && own > 0 && d / own > out.gapSpacings) out.gapSpacings = d / own;
  }
  return worst;
}

/** One leader-wait check (after `formUpGap` wrote `f.gapSpacings`): true
 *  while the leader of the Move `leader` flies should hold. The pace is the
 *  leader's own paced speed (u/s). A leader whose `leaderAngle` is still
 *  turning onto the travel `heading` never holds (`FORM_UP_TURN_COS`). */
export function stepTempFormUp(
  f: TempFormUp, nowMs: number, gap: number, leader: FleetEntry, leaderAngle = 0, heading?: number,
): boolean {
  const turning = heading !== undefined && Math.cos(leaderAngle - heading) < FORM_UP_TURN_COS;
  return stepFormUp(f, nowMs, gap, f.spacing, leader.moveOrder.speed * leader.topSpeed, f.gapSpacings, turning);
}
