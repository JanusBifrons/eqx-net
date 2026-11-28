/**
 * Formation slots for a squad's followers (formations F2b): each follower's
 * slot in its leader's travel frame, from the ONE group-Move slot generator
 * (`formationSlotOffset`, `fleetSpreadMove.ts`). The leader is slot 0; the
 * other members take slots 1, 2, ... in squad order, so a wedge's rank-1 pair
 * is the first two followers. Spacing is the largest member's
 * `flockSeparation`, as a group Move (#18). The AI pilot brain holds the slot
 * beside the moving leader (`IAiBehaviour.setFlockFollow` `slot`).
 *
 * Event-driven (a squad's roles applied), never per tick; the result is a
 * reused scratch (#14): pass it on at once (the brain copies it).
 */
import type { FlockSlotOffset, IAiBehaviour } from '../../core/contracts/IAiBehaviour.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import { DEFAULT_GROUP_MOVE_SHAPE, formationSlotOffset, type FleetFormationShape } from './fleetSpreadMove.js';

/** A squad member's ship kind id by ship id (the room's ship states). */
export interface SquadShipKinds {
  get(id: string): { readonly kind: string } | undefined;
}

const scratch: FlockSlotOffset = { along: 0, across: 0 };

/** Follower `id`'s slot behind `leaderId` among `memberIds`, or undefined
 *  (it is the leader, not a member, or `shape` has no fixed layout: then it
 *  flies the cohesion pack). */
export function squadFollowSlot(
  memberIds: readonly string[], leaderId: string, id: string, ships: SquadShipKinds,
  shape: FleetFormationShape = DEFAULT_GROUP_MOVE_SHAPE,
): Readonly<FlockSlotOffset> | undefined {
  if (shape === 'keepShape' || id === leaderId) return undefined;
  let k = 0, slot = -1, spacing = 0;
  for (let i = 0; i < memberIds.length; i++) {
    const m = memberIds[i]!;
    const kind = ships.get(m)?.kind;
    if (kind !== undefined) spacing = Math.max(spacing, shipTuning(getShipKind(kind)).flockSeparation);
    if (m === leaderId) continue;
    k++;
    if (m === id) slot = k;
  }
  if (slot < 0) return undefined;
  return formationSlotOffset(slot, spacing, shape, scratch);
}

/** A squad member's AI pilot brain flies in its slot of `shape` on
 *  `leaderId` (the room's `applyHullMode`, RTS Part B slice 10; the squad's
 *  shape, formations F4): no hunt, no guard leash. */
export function followSquadLeader(
  brain: IAiBehaviour, leaderId: string, memberIds: readonly string[], id: string, ships: SquadShipKinds,
  shape: FleetFormationShape = DEFAULT_GROUP_MOVE_SHAPE,
): void {
  brain.setHunt?.(false);
  brain.clearGuardPost?.();
  brain.setFlockFollow?.(leaderId, memberIds, squadFollowSlot(memberIds, leaderId, id, ships, shape));
}
