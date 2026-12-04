/**
 * Formation slots for a squad's followers (formations F2b): each follower's
 * slot in its leader's travel frame, from the ONE group-Move slot generator
 * (`formationSlotOffset`, `fleetSpreadMove.ts`). The leader is slot 0; the
 * other members take slots 1, 2, ... in squad order, so a wedge's rank-1 pair
 * is the first two followers. Each slot is sized by ITS ship
 * (`flockSeparation`, #18) and neighbouring slots sit the mean of their two
 * sizes apart, as a group Move: a fighter beside a battleship sits just clear
 * of it, not a battleship spacing out. The AI pilot brain holds the slot
 * beside the moving leader (`IAiBehaviour.setFlockFollow` `slot`); a
 * temporary squad's travel `heading` rides the slot, so the formation is laid
 * along the Move (formations F3), and each slot carries how far to keep
 * clear of the leader's hull (`leaderClear`). A MIXED squad (a capital lead
 * with sub-caps, owner decision 3) lays its capitals in the shape and rings
 * its sub-caps round them (`groupSlotOffset`): the same slots as the goal.
 *
 * Event-driven (a squad's roles applied), never per tick; the result is a
 * reused scratch (#14): pass it on at once (the brain copies it).
 */
import type { FlockSlotOffset, IAiBehaviour } from '../../core/contracts/IAiBehaviour.js';
import { FLOCK_ESCORT_SPACING_FRAC, FLOCK_LEADER_CLEAR_SEP_FRAC } from '../../core/ai/hostileDroneTuning.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import { DEFAULT_GROUP_MOVE_SHAPE, groupSlotOffset, type FleetFormationShape } from './fleetSpreadMove.js';

/** A squad member's ship kind id by ship id (the room's ship states). */
export interface SquadShipKinds {
  get(id: string): { readonly kind: string } | undefined;
}

const scratch: FlockSlotOffset = { along: 0, across: 0 };
let sizes = new Float64Array(32);
const slotKinds: string[] = [];

/**
 * Each squad slot's ship size into `out` (slot 0 = the leader, then the
 * others in squad order); `sizeOf` answers a member's size (0 = unknown).
 * Returns the slot count. Shared by the follow slots and the leader-wait
 * (`fleetFormUp.ts`) so both lay out the same slots.
 */
export function fillSquadSlotSizes(
  memberIds: readonly string[], leaderId: string, sizeOf: (id: string) => number, out: Float64Array,
): number {
  out[0] = sizeOf(leaderId);
  let k = 0;
  for (let i = 0; i < memberIds.length && k + 1 < out.length; i++) {
    const m = memberIds[i]!;
    if (m !== leaderId) out[++k] = sizeOf(m);
  }
  return k + 1;
}

/** Each squad slot's ship kind id into `out`, in `fillSquadSlotSizes`'
 *  order ('' = unknown), as many as fit in `out` (the caller sizes it). */
export function fillSquadSlotKinds(
  memberIds: readonly string[], leaderId: string, kindOf: (id: string) => string, out: string[],
): void {
  out[0] = kindOf(leaderId);
  let k = 0;
  for (let i = 0; i < memberIds.length && k + 1 < out.length; i++) {
    const m = memberIds[i]!;
    if (m !== leaderId) out[++k] = kindOf(m);
  }
}

let kinds: SquadShipKinds | undefined;
let spacingNow = 1;
const kindIdOf = (id: string): string => kinds?.get(id)?.kind ?? '';
const kindSize = (id: string): number => {
  const kind = kinds?.get(id)?.kind;
  return kind === undefined ? 0 : shipTuning(getShipKind(kind)).flockSeparation * spacingNow;
};

/** Follower `id`'s slot behind `leaderId` among `memberIds`, or undefined
 *  (it is the leader, not a member, or `shape` has no fixed layout: then it
 *  flies the cohesion pack). `heading` (the ship angle convention) is the
 *  frame while the leader is near-stopped; absent = the leader's facing.
 *  `spacing` scales the slots (an escort's tighter V, `FlockSlotOffset.spacing`). */
export function squadFollowSlot(
  memberIds: readonly string[], leaderId: string, id: string, ships: SquadShipKinds,
  shape: FleetFormationShape = DEFAULT_GROUP_MOVE_SHAPE, heading?: number, spacing = 1,
): Readonly<FlockSlotOffset> | undefined {
  if (shape === 'keepShape' || id === leaderId) return undefined;
  let k = 0, slot = -1;
  for (let i = 0; i < memberIds.length; i++) {
    const m = memberIds[i]!;
    if (m === leaderId) continue;
    k++;
    if (m === id) slot = k;
  }
  if (slot < 0) return undefined;
  if (sizes.length < k + 1) sizes = new Float64Array(2 * (k + 1)); // event-driven, rare
  while (slotKinds.length < k + 1) slotKinds.push(''); // event-driven, rare
  kinds = ships;
  spacingNow = spacing;
  const n = fillSquadSlotSizes(memberIds, leaderId, kindSize, sizes);
  fillSquadSlotKinds(memberIds, leaderId, kindIdOf, slotKinds);
  kinds = undefined;
  spacingNow = 1;
  groupSlotOffset(slot, n, sizes, slotKinds, shape, scratch);
  scratch.heading = heading;
  scratch.spacing = spacing === 1 ? undefined : spacing;
  const lk = ships.get(leaderId)?.kind, ok = ships.get(id)?.kind;
  scratch.leaderClear = lk === undefined || ok === undefined ? 0
    : getShipKind(lk).radius + getShipKind(ok).radius + FLOCK_LEADER_CLEAR_SEP_FRAC * shipTuning(getShipKind(ok)).flockSeparation;
  return scratch;
}

/** A squad member's AI pilot brain flies in its slot of `shape` on
 *  `leaderId` (the room's `applyHullMode`, RTS Part B slice 10; the squad's
 *  shape, formations F4; a temporary squad's travel `heading`, F3): no hunt,
 *  no guard leash. */
export function followSquadLeader(
  brain: IAiBehaviour, leaderId: string, memberIds: readonly string[], id: string, ships: SquadShipKinds,
  shape: FleetFormationShape = DEFAULT_GROUP_MOVE_SHAPE, heading?: number,
): void {
  brain.setHunt?.(false);
  brain.clearGuardPost?.();
  brain.setFlockFollow?.(leaderId, memberIds, squadFollowSlot(memberIds, leaderId, id, ships, shape, heading));
}

/** An escort squad's member flies the squad's `shape` on the ship it escorts
 *  (trailer B1: a V on a flown ship): the escorted ship is slot 0 and the
 *  members take slots 1, 2, ... in squad order; Keep shape is the loose pack.
 *  `pack` (a reused scratch) is filled with the escorted ship then the
 *  members. The guard leash stays: the caller anchors it to the escorted
 *  ship (`setGuardPost` with its id), so hits on it still turn the escorts. */
export function followEscorted(
  brain: IAiBehaviour, escortedId: string, memberIds: readonly string[], id: string, ships: SquadShipKinds,
  shape: FleetFormationShape = DEFAULT_GROUP_MOVE_SHAPE, pack: string[],
): void {
  pack.length = 0;
  pack.push(escortedId);
  for (let k = 0; k < memberIds.length; k++) if (memberIds[k] !== escortedId) pack.push(memberIds[k]!);
  brain.setHunt?.(false);
  brain.setFlockFollow?.(escortedId, pack, squadFollowSlot(pack, escortedId, id, ships, shape, undefined, FLOCK_ESCORT_SPACING_FRAC));
}
