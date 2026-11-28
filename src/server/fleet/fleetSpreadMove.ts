/**
 * Group-move formation (RTS stop drift 2026-11-14; shapes = formations F2),
 * the pure half of `FleetCommandSubsystem.spreadMove`: a MOVE that sends
 * several ships to one point gives each its own slot of a formation SHAPE
 * laid out at that point. This is the ONE slot generator for a group Move.
 *
 * Travel frame: forward = from the group's centre to the goal (+x when the
 * group already sits on the goal); left = forward turned +90°. The GOAL is
 * the formation's LEAD slot: the wedge tip, the line's centre, the column's
 * head; for `keepShape` the largest hull (the fleet warp's arrival rule,
 * `transit/fleetArrivalPoses.ts`). NEIGHBOURING slots sit the mean of their
 * two ships' sizes apart (`flockSeparation`, #18: no fixed numbers),
 * cumulative along a line / wedge arm / column: a fighter beside a battleship
 * sits just clear of its hull, fighters beside fighters at fighter spacing.
 * A group Move sizes its slots largest first (the lead slot is a largest
 * mover's) and each mover takes only a slot of its own size.
 *
 * Assignment (wedge / line / column): outermost ships pick first, each the
 * free slot nearest its place in the group (formation centre + its offset
 * from the group's centre), then an uncross pass swaps any two ships whose
 * swapped slots are shorter in total, so no two paths cross (a crossing pair
 * is always shorter swapped). `keepShape` keeps every offset, so its paths
 * are parallel and never cross.
 *
 * Allocation-free (#14): the caller owns the scratch.
 */
import {
  fleetArrivalPoses,
  type FleetArrivalPose,
  type FleetHullPose,
} from '../transit/fleetArrivalPoses.js';
import {
  DEFAULT_FLEET_FORMATION_SHAPE,
  type FleetFormationShape,
} from '../../shared-types/messages/fleetStatusMessages.js';

/** The formation a group Move flies into: the SHARED set the client's picker
 *  sends (formations F4, #15), re-exported for the server's callers. */
export type { FleetFormationShape };

/** The shape a group Move uses when none is asked for (the shared default). */
export const DEFAULT_GROUP_MOVE_SHAPE: FleetFormationShape = DEFAULT_FLEET_FORMATION_SHAPE;

/** A wedge arm runs back at 45° to travel: a step along it is `spacing`,
 *  so the two rank-1 ships are √2 × spacing apart. */
const WEDGE_ARM = Math.SQRT1_2;

/** Uncross passes stop early once nothing swaps; this bounds the worst case. */
const MAX_UNCROSS_PASSES = 8;

/** Reused arrays, sized for the most ships one command may name. */
export interface FleetSpreadScratch {
  /** In: each mover's position (the target point when unknown). Clobbered. */
  readonly offX: Float64Array;
  readonly offY: Float64Array;
  /** In: each mover's size (`flockSeparation`): it spaces the slots, and
   *  for `keepShape` the largest leads. */
  readonly size: Float64Array;
  /** Each slot's size: the movers' sizes, largest first (slot 0 = lead). */
  readonly slotSize: Float64Array;
  readonly slotX: Float64Array;
  readonly slotY: Float64Array;
  readonly used: Uint8Array;
  readonly done: Uint8Array;
  /** Out: the movers in the order they picked (outermost first). */
  readonly order: Uint8Array;
  /** Out: mover i's own spot. */
  readonly outX: Float64Array;
  readonly outY: Float64Array;
  /** Out: the slot frame's forward unit (group centre to the point); not
   *  written for `keepShape`. */
  readonly fwd: { x: number; y: number };
  /** `keepShape` through `fleetArrivalPoses`: a reused view of `n` hulls,
   *  its poses and anchor. */
  readonly hulls: { length: number; [i: number]: FleetHullPose };
  readonly poses: FleetArrivalPose[];
  readonly anchor: { x: number; y: number };
}

export function makeFleetSpreadScratch(max: number): FleetSpreadScratch {
  const hulls: { length: number; [i: number]: FleetHullPose } = { length: 0 };
  const poses: FleetArrivalPose[] = [];
  for (let i = 0; i < max; i++) { hulls[i] = { x: 0, y: 0, radius: 0 }; poses.push({ x: 0, y: 0 }); }
  return {
    offX: new Float64Array(max), offY: new Float64Array(max), size: new Float64Array(max), slotSize: new Float64Array(max),
    slotX: new Float64Array(max), slotY: new Float64Array(max),
    used: new Uint8Array(max), done: new Uint8Array(max), order: new Uint8Array(max),
    outX: new Float64Array(max), outY: new Float64Array(max),
    fwd: { x: 1, y: 0 }, hulls, poses, anchor: { x: 0, y: 0 },
  };
}

/** A slot's place in the formation's travel frame: `along` (+ = ahead of
 *  the lead slot), `across` (+ = left of it). */
export interface FormationSlotOffset { along: number; across: number }

/** Scratch for `spreadMoveSlots` (#14). */
const slotScratch: FormationSlotOffset = { along: 0, across: 0 };

/**
 * Slot `k` of `shape` in the travel frame, slot 0 the lead at (0, 0). Ranks
 * alternate left, right: k = 1, 2 are rank 1, k = 3, 4 rank 2... The one
 * layout behind `spreadMoveSlots` and a squad's follow slots (formations
 * F2b, `squadFollowSlot.ts`). `keepShape` has no fixed layout.
 *
 * `spacing`: one number = every slot the same size; or each slot's ship size
 * by slot index (`sizes[0]` = the lead's): then each step out along a line /
 * wedge arm / column is the mean of the two neighbouring slots' sizes (the
 * left arm runs 0, 1, 3, 5..., the right 0, 2, 4..., a column 0, 1, 2...).
 */
export function formationSlotOffset(
  k: number, spacing: number | ArrayLike<number>, shape: Exclude<FleetFormationShape, 'keepShape'>, out: FormationSlotOffset,
): FormationSlotOffset {
  const rank = (k + 1) >> 1, side = (k & 1) === 1 ? 1 : -1;
  let reach = 0; // the distance out along the arm / column
  if (typeof spacing === 'number') reach = (shape === 'column' ? k : rank) * spacing;
  else if (shape === 'column') for (let j = 1; j <= k; j++) reach += (spacing[j - 1]! + spacing[j]!) * 0.5;
  else {
    for (let m = 1, prev = 0; m <= rank; m++) {
      const j = side === 1 ? 2 * m - 1 : 2 * m;
      reach += (spacing[prev]! + spacing[j]!) * 0.5;
      prev = j;
    }
  }
  out.along = 0; out.across = 0;
  if (shape === 'wedge') { out.along = -reach * WEDGE_ARM; out.across = side * reach * WEDGE_ARM; }
  else if (shape === 'lineAbreast') out.across = side * reach;
  else out.along = -reach; // column
  return out;
}

/** Give each of the `n` movers (positions in `s.offX/offY`, sizes in
 *  `s.size`) its own slot of `shape` led from (tx, ty), written to
 *  `s.outX/outY`: slots sized largest first, each mover on one of its own
 *  size (so the lead slot, the goal, is a largest mover's). */
export function spreadMoveSlots(
  n: number, tx: number, ty: number, s: FleetSpreadScratch,
  shape: FleetFormationShape = DEFAULT_GROUP_MOVE_SHAPE,
): void {
  if (shape === 'keepShape') { keepShapeSlots(n, tx, ty, s); return; }
  const sz = s.slotSize;
  for (let i = 0; i < n; i++) { // insertion sort, largest first (n is small)
    const v = s.size[i]!;
    let j = i;
    while (j > 0 && sz[j - 1]! < v) { sz[j] = sz[j - 1]!; j--; }
    sz[j] = v;
  }
  const ox = s.offX, oy = s.offY;
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) { cx += ox[i]!; cy += oy[i]!; }
  cx /= n; cy /= n;
  for (let i = 0; i < n; i++) { ox[i] = ox[i]! - cx; oy[i] = oy[i]! - cy; s.done[i] = 0; }
  // Travel frame: forward (fx, fy), left (lx, ly).
  let fx = tx - cx, fy = ty - cy;
  const len = Math.hypot(fx, fy);
  if (len > 1e-9) { fx /= len; fy /= len; } else { fx = 1; fy = 0; }
  const lx = -fy, ly = fx;
  s.fwd.x = fx; s.fwd.y = fy;
  const sx = s.slotX, sy = s.slotY, used = s.used;
  let scx = 0, scy = 0;
  for (let k = 0; k < n; k++) {
    const o = formationSlotOffset(k, sz, shape, slotScratch);
    sx[k] = tx + fx * o.along + lx * o.across;
    sy[k] = ty + fy * o.along + ly * o.across;
    used[k] = 0;
    scx += sx[k]!; scy += sy[k]!;
  }
  scx /= n; scy /= n;
  for (let k = 0; k < n; k++) {
    let pick = -1, far = -1;
    for (let i = 0; i < n; i++) {
      if (s.done[i] === 1) continue;
      const d = ox[i]! * ox[i]! + oy[i]! * oy[i]!;
      if (d > far) { far = d; pick = i; }
    }
    const wx = scx + ox[pick]!, wy = scy + oy[pick]!;
    let best = -1, bestD = Infinity;
    for (let j = 0; j < n; j++) {
      if (used[j] === 1 || sz[j] !== s.size[pick]) continue;
      const dx = sx[j]! - wx, dy = sy[j]! - wy;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = j; }
    }
    used[best] = 1;
    s.outX[pick] = sx[best]!;
    s.outY[pick] = sy[best]!;
    s.done[pick] = 1;
    s.order[k] = pick;
  }
  uncross(n, cx, cy, s);
}

/** Path length from mover i (at centre + offset) to (x, y). */
function pathLen(i: number, cx: number, cy: number, x: number, y: number, s: FleetSpreadScratch): number {
  return Math.hypot(x - (cx + s.offX[i]!), y - (cy + s.offY[i]!));
}

/** Swap slots between any two same-size movers whose total path is shorter
 *  swapped, until none is (a crossing pair always is: triangle inequality). */
function uncross(n: number, cx: number, cy: number, s: FleetSpreadScratch): void {
  const outX = s.outX, outY = s.outY;
  for (let pass = 0; pass < MAX_UNCROSS_PASSES; pass++) {
    let swapped = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (s.size[i] !== s.size[j]) continue;
        const now = pathLen(i, cx, cy, outX[i]!, outY[i]!, s) + pathLen(j, cx, cy, outX[j]!, outY[j]!, s);
        const alt = pathLen(i, cx, cy, outX[j]!, outY[j]!, s) + pathLen(j, cx, cy, outX[i]!, outY[i]!, s);
        if (alt < now - 1e-6) {
          const x = outX[i]!, y = outY[i]!;
          outX[i] = outX[j]!; outY[i] = outY[j]!;
          outX[j] = x; outY[j] = y;
          swapped = true;
        }
      }
    }
    if (!swapped) return;
  }
}

/** `keepShape`: the group's layout translated so its largest hull lands on
 *  the goal, the fleet warp's arrival rule (`fleetArrivalPoses`). */
function keepShapeSlots(n: number, tx: number, ty: number, s: FleetSpreadScratch): void {
  const hulls = s.hulls;
  hulls.length = n;
  for (let i = 0; i < n; i++) {
    const h = hulls[i]!;
    h.x = s.offX[i]!; h.y = s.offY[i]!; h.radius = s.size[i]!;
    s.order[i] = i;
  }
  s.anchor.x = tx; s.anchor.y = ty;
  fleetArrivalPoses(hulls, s.anchor, s.poses);
  for (let i = 0; i < n; i++) { s.outX[i] = s.poses[i]!.x; s.outY[i] = s.poses[i]!.y; }
}
