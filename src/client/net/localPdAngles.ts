/**
 * Point defence on the local ship (plan ordnance 1b): the PDC crews aim and
 * fire on their own on the server (`WeaponMountTicker.tickHull`), so the
 * client never predicts those mounts (`fcTickMountAngles` skips them). Each
 * snapshot copies the server's angle into the local ship's predicted
 * `mountAngles` for every point-defence mount (absent on the wire = all at
 * rest), so the pilot sees the tubs swing onto incoming missiles (#15).
 * Alloc-free besides the mount resolve the aim pass already does.
 */
import type { ShipRenderState } from '@core/contracts/render/ShipRenderState';
import { isOrdnanceOnlyWeapon } from '@core/combat/pointDefence';
import { getShipKind } from '@shared-types/shipKinds';
import { resolveInstanceMounts } from '@shared-types/shipKinds/slots';

export function syncLocalPdAngles(ship: ShipRenderState | undefined, server: ReadonlyArray<number> | undefined): void {
  const angles = ship?.mountAngles;
  if (!ship || !angles) return;
  const mounts = resolveInstanceMounts(getShipKind(ship.kind ?? null), ship.activatedMounts);
  for (let i = 0; i < mounts.length && i < angles.length; i++) {
    if (isOrdnanceOnlyWeapon(mounts[i]!.weaponId)) angles[i] = server?.[i] ?? 0;
  }
}
