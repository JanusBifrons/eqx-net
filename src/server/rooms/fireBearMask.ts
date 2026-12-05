/**
 * The fire gate's per-mount pass (moved out of `PlayerFireResolver.fireCore`
 * for its size cap): which of a weapon group's mounts may fire at the group's
 * lock now, and, when none may, why not. A mount fires only when
 * `mountFireHold` says so (reach + bearing + a held line, #19); an AI-flown
 * hull's barrel also holds while a friendly is on its line (the AI pilots' one
 * line-of-fire gate, `hullLineBlocked`, measured to THIS mount's group lock);
 * a pilot's never does.
 *
 * Allocation-free (#14): the reason comes back on a caller-owned scratch.
 */
import type { ShipKind, WeaponMount } from '../../shared-types/shipKinds.js';
import { FIRE_HOLD, type FireHoldCode } from '../../shared-types/fireHold.js';
import { shipShotMuzzle } from '../../core/combat/muzzle.js';
import type { ShipPhysicsState } from '../../core/physics/World.js';
import type { ShipState } from './schema/SectorState.js';
import type { PlayerFireResolverDeps } from './PlayerFireResolver.js';

/** The group's refusal when no mount bears: the mount nearest to firing
 *  (mount codes rise toward firing, `shared-types/fireHold.ts`). */
export interface BearMaskOut {
  near: FireHoldCode;
}

type BearDeps = Pick<PlayerFireResolverDeps, 'playerMountAngles' | 'resolveInstanceMounts' | 'mountWorldOrigin' | 'hullLineBlocked'>;
type MountFireHold = NonNullable<PlayerFireResolverDeps['mountFireHold']>;

/** Bit i set = slot mount i (i < 31) may fire. 0 = none; see `out.near`. */
export function groupBearMask(
  d: BearDeps,
  mountFireHold: MountFireHold,
  shooterId: string,
  ship: ShipState,
  shipKind: ShipKind,
  slotMounts: ReadonlyArray<WeaponMount>,
  pose: ShipPhysicsState | undefined,
  hullShot: boolean,
  out: BearMaskOut,
): number {
  out.near = FIRE_HOLD.noLock;
  if (!pose) return 0;
  const angles = d.playerMountAngles.get(shooterId);
  const inst = d.resolveInstanceMounts(ship);
  let mask = 0;
  for (let mIdx = 0; mIdx < slotMounts.length && mIdx < 31; mIdx++) {
    const mount = slotMounts[mIdx]!;
    let k = mIdx;
    for (let j = 0; j < inst.length; j++) if (inst[j]!.id === mount.id) { k = j; break; }
    const a = pose.angle + mount.baseAngle + (angles?.[k] ?? 0);
    const o = d.mountWorldOrigin(pose.x, pose.y, pose.angle, mount);
    const ox = o.x, oy = o.y;
    const c = mountFireHold(shooterId, mount.id, k, ox, oy, a, mount.weaponId, mount.size);
    if (c !== FIRE_HOLD.firing) {
      if (c > out.near) out.near = c;
      continue;
    }
    if (hullShot && d.hullLineBlocked) {
      const dx = -Math.sin(a), dy = Math.cos(a);
      const mz = shipShotMuzzle(shipKind, mount);
      if (d.hullLineBlocked(shooterId, mount.id, ox + dx * mz, oy + dy * mz, dx, dy, mount.weaponId, pose.vx, pose.vy, mount.size)) {
        out.near = FIRE_HOLD.friendlyInLine;
        continue;
      }
    }
    mask |= 1 << mIdx;
  }
  return mask;
}
