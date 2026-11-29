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
 * MIXED groups (owner decision 3): capitals AND sub-caps. The capitals take
 * the shape among themselves; the sub-caps screen them on an escort ring
 * (`groupSlotOffset`) at the flagship escorts' station distance
 * (`escortRing`). Capital vs sub-cap is the kind's `sizeClass`
 * (`isCapitalKindId`).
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
import { isCapitalKindId } from '../../core/combat/capitalHits.js';
import type { ShipKindId } from '../../shared-types/shipKinds.js';
import { escortRing } from '../livingworld/FlagshipDirector.js';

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
  /** In: each mover's ship kind id ('' = unknown: never makes a mixed group). */
  readonly kind: string[];
  /** Each slot's size: the movers' sizes, largest first (slot 0 = lead). */
  readonly slotSize: Float64Array;
  /** Each slot's kind id, in `slotSize` order. */
  readonly slotKind: string[];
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
  const kind: string[] = [], slotKind: string[] = [];
  for (let i = 0; i < max; i++) { hulls[i] = { x: 0, y: 0, radius: 0 }; poses.push({ x: 0, y: 0 }); kind.push(''); slotKind.push(''); }
  return {
    offX: new Float64Array(max), offY: new Float64Array(max), size: new Float64Array(max), kind,
    slotSize: new Float64Array(max), slotKind,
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

/** A mixed group's escort ring in the travel frame: its centre and radius
 *  (`groupSlotOffset`'s `ring` out; radius 0 = the slot is not on one). */
export interface EscortRingOut { along: number; across: number; radius: number }

/** True for a capital kind; '' (unknown) is not. */
const isCap = (kind: string | undefined): boolean => kind !== undefined && kind !== '' && isCapitalKindId(kind);

/** True when the slots' kinds (slot 0 = the lead) make a MIXED group: a
 *  capital lead and at least one (known) sub-cap. */
export function isMixedGroup(n: number, kinds: ArrayLike<string> | undefined): boolean {
  if (kinds === undefined || n < 2 || !isCap(kinds[0])) return false;
  for (let k = 1; k < n; k++) if (kinds[k] !== '' && !isCap(kinds[k])) return true;
  return false;
}

/** `groupSlotOffset` scratch, sized for the most ships one command names. */
const MIXED_MAX = 64;
const capSizes = new Float64Array(MIXED_MAX);
const capAlong = new Float64Array(MIXED_MAX);
const capAcross = new Float64Array(MIXED_MAX);
const capOff: FormationSlotOffset = { along: 0, across: 0 };

/**
 * Slot `k` of `n` (sizes and kinds by slot, slot 0 = the lead) of `shape`:
 * `formationSlotOffset`, except in a MIXED group (`isMixedGroup`, owner
 * decision 3). There the capitals take the shape among themselves (by their
 * order among the capitals) and each sub-cap a station of an escort ring,
 * evenly round from dead ahead (by its order among the sub-caps). The ring
 * is round the capitals' CENTRE (one capital: the lead itself); its radius
 * is the furthest any capital needs, its distance from the centre plus its
 * `escortRing` for this escort, so every station keeps at least its escort
 * distance from every capital: never inside a hull, whatever the shape.
 * `ring` gets the station's ring (radius 0 for a capital or unmixed slot).
 * Order-agnostic: a squad's member order and the spread's slot order give
 * the same slots. Allocation-free (n ≤ 64).
 */
export function groupSlotOffset(
  k: number, n: number, sizes: ArrayLike<number>, kinds: ArrayLike<string> | undefined,
  shape: Exclude<FleetFormationShape, 'keepShape'>, out: FormationSlotOffset, ring?: EscortRingOut,
): FormationSlotOffset {
  if (ring !== undefined) ring.radius = 0;
  if (kinds === undefined || n > MIXED_MAX || !isMixedGroup(n, kinds)) return formationSlotOffset(k, sizes, shape, out);
  let nc = 0, ne = 0, kc = -1, ke = -1;
  for (let i = 0; i < n; i++) {
    if (isCap(kinds[i])) { if (i === k) kc = nc; capSizes[nc++] = sizes[i]!; } else { if (i === k) ke = ne; ne++; }
  }
  if (kc >= 0) return formationSlotOffset(kc, capSizes, shape, out);
  let ca = 0, cx = 0;
  for (let c = 0; c < nc; c++) {
    formationSlotOffset(c, capSizes, shape, capOff);
    capAlong[c] = capOff.along; capAcross[c] = capOff.across;
    ca += capOff.along; cx += capOff.across;
  }
  ca /= nc; cx /= nc;
  let r = 0;
  for (let i = 0, c = 0; i < n; i++) {
    if (!isCap(kinds[i])) continue;
    const need = Math.hypot(capAlong[c]! - ca, capAcross[c]! - cx) + escortRing(kinds[i] as ShipKindId, kinds[k] as ShipKindId);
    if (need > r) r = need;
    c++;
  }
  const a = (2 * Math.PI * ke) / ne;
  out.along = ca + r * Math.cos(a); out.across = cx + r * Math.sin(a);
  if (ring !== undefined) { ring.along = ca; ring.across = cx; ring.radius = r; }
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
  const sz = s.slotSize, sk = s.slotKind;
  for (let i = 0; i < n; i++) { // insertion sort, largest first (n is small)
    const v = s.size[i]!, kd = s.kind[i]!;
    let j = i;
    while (j > 0 && sz[j - 1]! < v) { sz[j] = sz[j - 1]!; sk[j] = sk[j - 1]!; j--; }
    sz[j] = v; sk[j] = kd;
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
    const o = groupSlotOffset(k, n, sz, sk, shape, slotScratch);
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
      if (used[j] === 1 || sz[j] !== s.size[pick] || sk[j] !== s.kind[pick]) continue;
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

/** Swap slots between any two same-size (same-kind) movers whose total path
 *  is shorter swapped, until none is (a crossing pair always is: triangle
 *  inequality). `subCapsOnly`: capitals keep theirs (a mixed keepShape). */
function uncross(n: number, cx: number, cy: number, s: FleetSpreadScratch, subCapsOnly = false): void {
  const outX = s.outX, outY = s.outY;
  for (let pass = 0; pass < MAX_UNCROSS_PASSES; pass++) {
    let swapped = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (s.size[i] !== s.size[j] || s.kind[i] !== s.kind[j] || (subCapsOnly && isCap(s.kind[i]))) continue;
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
  if (mixedMovers(n, s)) { keepShapeMixed(n, tx, ty, s); return; }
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

/** Any capital and any known sub-cap among the movers (in mover order). */
function mixedMovers(n: number, s: FleetSpreadScratch): boolean {
  let cap = false, sub = false;
  for (let i = 0; i < n; i++) {
    if (isCap(s.kind[i])) cap = true;
    else if (s.kind[i] !== '') sub = true;
  }
  return cap && sub;
}

/** `keepShape` for a MIXED group (owner decision 3): the capitals keep
 *  their layout (`fleetArrivalPoses` over the capitals only: the largest on
 *  the goal) and the sub-caps take escort-ring stations round the capitals'
 *  centre, laid in the travel frame (group centre to the goal), radius as
 *  `groupSlotOffset`'s. Each sub-cap, outermost first, takes the free
 *  station nearest it; then the uncross pass. */
function keepShapeMixed(n: number, tx: number, ty: number, s: FleetSpreadScratch): void {
  const hulls = s.hulls, ord = s.order;
  let nc = 0, gx = 0, gy = 0;
  for (let i = 0; i < n; i++) {
    gx += s.offX[i]!; gy += s.offY[i]!; s.done[i] = 0; s.used[i] = 0;
    if (!isCap(s.kind[i])) continue;
    const h = hulls[nc]!;
    h.x = s.offX[i]!; h.y = s.offY[i]!; h.radius = s.size[i]!;
    ord[nc++] = i;
  }
  gx /= n; gy /= n;
  hulls.length = nc;
  s.anchor.x = tx; s.anchor.y = ty;
  fleetArrivalPoses(hulls, s.anchor, s.poses);
  let cx = 0, cy = 0;
  for (let c = 0; c < nc; c++) {
    const i = ord[c]!, p = s.poses[c]!;
    s.outX[i] = p.x; s.outY[i] = p.y; s.done[i] = 1;
    cx += p.x; cy += p.y;
  }
  cx /= nc; cy /= nc;
  let fx = tx - gx, fy = ty - gy;
  const len = Math.hypot(fx, fy);
  if (len > 1e-9) { fx /= len; fy /= len; } else { fx = 1; fy = 0; }
  const ne = n - nc;
  for (let k = nc; k < n; k++) {
    let pick = -1, far = -1;
    for (let i = 0; i < n; i++) {
      if (s.done[i] === 1) continue;
      const d = Math.hypot(s.offX[i]! - gx, s.offY[i]! - gy);
      if (d > far) { far = d; pick = i; }
    }
    let r = 0;
    for (let c = 0; c < nc; c++) {
      const i = ord[c]!;
      const need = Math.hypot(s.outX[i]! - cx, s.outY[i]! - cy) + escortRing(s.kind[i] as ShipKindId, s.kind[pick] as ShipKindId);
      if (need > r) r = need;
    }
    let best = -1, bestD = Infinity, bx = 0, by = 0;
    for (let j = 0; j < ne; j++) {
      if (s.used[j] === 1) continue;
      const a = (2 * Math.PI * j) / ne, ca = Math.cos(a), sa = Math.sin(a);
      const x = cx + r * (fx * ca - fy * sa), y = cy + r * (fy * ca + fx * sa); // left = forward turned +90°
      const d = Math.hypot(x - s.offX[pick]!, y - s.offY[pick]!);
      if (d < bestD) { bestD = d; best = j; bx = x; by = y; }
    }
    s.used[best] = 1;
    s.outX[pick] = bx; s.outY[pick] = by; s.done[pick] = 1;
    ord[k] = pick;
  }
  uncross(n, 0, 0, s, true);
}
