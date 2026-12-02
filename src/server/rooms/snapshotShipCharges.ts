/**
 * A pilot's or AI-flown hull's charge-up on its snapshot `states` entry
 * (moved out of `SnapshotBroadcaster` for its size cap): the same three
 * fields, from the same store (`WeaponMountTicker.charges`), as a drone's
 * (`drones[].chargingMask` / `chargeStartTick` / `chargeOffsets`), so the
 * client draws a player's railgun charge exactly as an NPC's (#15, #16).
 *
 * Allocation-free (#14): the offsets array comes from the caller's pool.
 */
import type { MountCharges } from './WeaponMountTicker.js';

export interface ShipChargeFields {
  chargingMask?: number;
  chargeStartTick?: number;
  chargeOffsets?: number[];
}

/** Write (or drop, emit-when-non-zero) ship `key`'s charge fields on `entry`.
 *  `key` is the ship's charge-store key: the `playerMountAngles` key. */
export function setShipCharges(
  entry: ShipChargeFields, charges: Pick<MountCharges, 'mask' | 'startTick' | 'offsetsInto'> | undefined,
  key: string, acquire: (len: number) => number[],
): void {
  const mask = charges?.mask(key) ?? 0;
  if (mask === 0) {
    delete entry.chargingMask;
    delete entry.chargeStartTick;
    delete entry.chargeOffsets;
    return;
  }
  const start = charges!.startTick(key);
  entry.chargingMask = mask;
  entry.chargeStartTick = start;
  if ((mask & (mask - 1)) !== 0) {
    const off = acquire(0);
    if (charges!.offsetsInto(key, start, off)) { entry.chargeOffsets = off; return; }
  }
  delete entry.chargeOffsets;
}
