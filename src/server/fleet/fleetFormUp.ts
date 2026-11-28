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
import { FLOCK_SLOT_HEADING_MIN_FRAC, FORM_UP_TURN_COS } from '../../core/ai/hostileDroneTuning.js';
import { facingOf } from '../../core/ai/virtualPilot.js';
import type { FleetEntry, FleetPose as Pose, TempFormUp } from './fleetCommandTypes.js';
import { fillSquadSlotSizes } from './squadFollowSlot.js';

/** Slots a temporary squad can have (≥ `FLEET_SQUAD_MAX`, which lives in
 *  `FleetCommandSubsystem.ts`; importing it here would be a cycle). */
const FLEET_SQUAD_SLOTS_MAX = 64;
import {
  DEFAULT_GROUP_MOVE_SHAPE, formationSlotOffset,
  type FleetFormationShape, type FleetSpreadScratch, type FormationSlotOffset,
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
 * After `spreadMoveSlots(n, ...)` on `movers`: pick the leader (largest
 * `spacing`, ties to the first), give it the lead slot (slot 0, the goal) by
 * swapping with the mover that had it, and write the squad order into
 * `memberIds`: the leader, then the others by slot. Returns the leader's index.
 */
export function layOutTempSquad(movers: readonly (FleetEntry | null)[], n: number, s: FleetSpreadScratch, memberIds: string[]): number {
  let lead = 0;
  for (let i = 1; i < n; i++) if (movers[i]!.spacing > movers[lead]!.spacing) lead = i;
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
const slotPt = makeFormationSlotPoint();
const SIZE_SCRATCH = new Float64Array(FLEET_SQUAD_SLOTS_MAX);
let sizeById: ReadonlyMap<string, FleetEntry> | undefined;
const entrySize = (id: string): number => sizeById?.get(id)?.spacing ?? 0;

/**
 * The worst follower-to-slot distance of a temporary squad: each follower's
 * slot beside the leader's live pose, laid out exactly as it flies it
 * (`squadFollowSlot` + the brain's `formationSlotPoint`: per-ship slot
 * sizes, the squad's fixed travel `heading` frame) in the
 * squad's `shape` (formations F4; keepShape makes no temporary squad, so it
 * never reaches here: it reads as the default). -1 when the leader pose
 * cannot be read. `leaderPose` / `pose` are the caller's scratch. `out`
 * gets the worst gap in units of that follower's OWN spacing (the wait's
 * on-slot test, `stepFormUp`).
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
  fillSquadSlotSizes(memberIds, leaderId, entrySize, SIZE_SCRATCH);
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
    formationSlotOffset(k, sizes, slots, offset);
    const lp = leaderPose;
    formationSlotPoint(lp.x, lp.y, lp.vx, lp.vy, heading ?? lp.angle, offset.along, offset.across,
      heading === undefined ? m.cruiseSpeed * FLOCK_SLOT_HEADING_MIN_FRAC : Infinity, slotPt);
    const d = Math.hypot(pose.x - slotPt.x, pose.y - slotPt.y);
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
