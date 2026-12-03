/**
 * The per-mount salvo pass of a capital's player fire gate (moved out of
 * `PlayerFireResolver.fireCore` for its size cap): which bearing mounts are
 * reloaded, and the charge-up of a charge weapon (`WeaponDefBase.chargeTicks`,
 * the railgun) for a pilot or an AI-flown owned hull.
 *
 * Charges live in THE charge store the NPC turrets use (`MountCharges`,
 * `WeaponMountTicker.charges`), indexed like the ship's instance mounts
 * (`resolveInstanceMounts`, the `playerMountAngles` index space), so the
 * snapshot carries a pilot's charge the way it carries an NPC's. Owner rules:
 * a loaded, locked, bearing charge mount begins its charge instead of firing;
 * nothing cancels it (letting go, losing bearing, an AI takeover); when full
 * it fires through the normal gates (lock, reach, bearing, energy) as soon as
 * they pass; reload and energy are spent at the shot, never at the start.
 *
 * Allocation-free (#14): results come back on a caller-owned scratch.
 */
import { getShipKind, type ShipKind, type WeaponMount } from '../../shared-types/shipKinds.js';
import { getWeapon } from '../../core/combat/WeaponCatalogue.js';
import { NOT_CHARGING, chargeDone, cappedChargeTicks } from '../../core/combat/mountCharge.js';
import type { MountCharges } from './WeaponMountTicker.js';
import type { ShipState } from './schema/SectorState.js';
import type { PlayerFireResolverDeps } from './PlayerFireResolver.js';

export interface MountSalvoOut {
  /** The bearing mounts that fire now (bit i = slot mount i). */
  bearMask: number;
  /** Bearing mounts considered (bits under 31). */
  bearing: number;
  /** Mounts that fire now. */
  fired: number;
  /** Mounts charging (or holding a full charge they may not yet release). */
  charging: number;
  /** The soonest reload, in claim ticks (Infinity = none). */
  ready: number;
  /** The soonest charge completion, in server ticks (Infinity = none). */
  chargeReady: number;
}

/** Index of mount `id` in `instanceMounts`, or -1. */
function instanceIndex(instanceMounts: ReadonlyArray<WeaponMount>, id: string): number {
  for (let k = 0; k < instanceMounts.length; k++) if (instanceMounts[k]!.id === id) return k;
  return -1;
}

/**
 * Gate each bearing mount of `slotMounts` (bits of `bearMask`). A plain mount
 * fires when reloaded (`tick` is the claim clock, `mountTicks` the per-mount
 * last shot, `fallback` the never-fired tick). A charge mount (with a store)
 * starts its charge on server tick `serverTick` when loaded, and fires once it
 * is full. `releasing` (the room's per-tick release pass) fires full charges
 * only: no plain mount fires and no new charge starts. Returns the mask that
 * fires (also `out.bearMask`).
 */
export function gateMountSalvo(
  slotMounts: ReadonlyArray<WeaponMount>, instanceMounts: ReadonlyArray<WeaponMount>, bearMask: number,
  tick: number, serverTick: number, mountTicks: ReadonlyMap<string, number> | undefined, fallback: number,
  charges: MountCharges | undefined, shooterId: string, chargeCap: number | undefined, releasing: boolean,
  out: MountSalvoOut,
): number {
  out.bearing = 0; out.fired = 0; out.charging = 0; out.ready = Infinity; out.chargeReady = Infinity;
  for (let mIdx = 0; mIdx < slotMounts.length && mIdx < 31; mIdx++) {
    const bit = 1 << mIdx;
    if ((bearMask & bit) === 0) continue;
    out.bearing++;
    const mount = slotMounts[mIdx]!;
    const w = getWeapon(mount.weaponId);
    const k = charges !== undefined && (w.chargeTicks ?? 0) > 0 ? instanceIndex(instanceMounts, mount.id) : -1;
    if (k >= 0) {
      const starts = charges!.startsFor(shooterId, instanceMounts.length);
      const len = cappedChargeTicks(w.chargeTicks!, chargeCap);
      const s = starts[k]!;
      if (chargeDone(s, serverTick, len)) { out.fired++; continue; } // full: it fires now
      bearMask &= ~bit;
      if (s !== NOT_CHARGING) {
        out.charging++;
        if (s + len < out.chargeReady) out.chargeReady = s + len;
        continue;
      }
      if (releasing) continue;
      const last = mountTicks?.get(mount.id) ?? fallback;
      if (tick - last < w.cooldownTicks) {
        if (last + w.cooldownTicks < out.ready) out.ready = last + w.cooldownTicks;
        continue;
      }
      starts[k] = serverTick; // loaded, locked, bearing: the charge begins
      out.charging++;
      if (serverTick + len < out.chargeReady) out.chargeReady = serverTick + len;
      continue;
    }
    if (releasing) { bearMask &= ~bit; continue; }
    const last = mountTicks?.get(mount.id) ?? fallback;
    if (tick - last < w.cooldownTicks) {
      bearMask &= ~bit;
      if (last + w.cooldownTicks < out.ready) out.ready = last + w.cooldownTicks;
    } else out.fired++;
  }
  out.bearMask = bearMask;
  return bearMask;
}

/** The salvo fired: the charges it released are spent (the mounts go idle). */
export function spendFiredCharges(
  slotMounts: ReadonlyArray<WeaponMount>, instanceMounts: ReadonlyArray<WeaponMount>, bearMask: number,
  charges: MountCharges | undefined, shooterId: string,
): void {
  const starts = charges?.starts.get(shooterId);
  if (starts === undefined) return;
  for (let mIdx = 0; mIdx < slotMounts.length && mIdx < 31; mIdx++) {
    if ((bearMask & (1 << mIdx)) === 0) continue;
    const k = instanceIndex(instanceMounts, slotMounts[mIdx]!.id);
    if (k >= 0 && k < starts.length) starts[k] = NOT_CHARGING;
  }
}

/** The weapon group holding a FULL charge on this ship (the release pass
 *  fires it), or null. `starts`: the ship's charge store entry. */
export function fullChargeSlot(
  kind: ShipKind, instanceMounts: ReadonlyArray<WeaponMount>, starts: Int32Array, now: number, chargeCap: number | undefined,
): string | null {
  const slots = kind.slots;
  if (slots === undefined) return null;
  for (let k = 0; k < starts.length && k < instanceMounts.length; k++) {
    const mount = instanceMounts[k]!;
    if (!chargeDone(starts[k]!, now, cappedChargeTicks(getWeapon(mount.weaponId).chargeTicks ?? 0, chargeCap))) continue;
    for (let j = 0; j < slots.length; j++) if (slots[j]!.mountIds.includes(mount.id)) return slots[j]!.id;
  }
  return null;
}

type ReleaseDeps = Pick<PlayerFireResolverDeps, 'mountCharges' | 'chargeTicksCap' | 'serverTick' | 'getActiveShip' | 'lingeringShip' | 'resolveInstanceMounts'>;

/** The room's per-tick release pass over pilots (playerId key) and AI-flown
 *  owned hulls (shipInstanceId key): each ship holding a full charge pulls
 *  that group's trigger once (`fire`; `hull` = an AI-flown hull). A pilot's
 *  one tap needs no second message. NPC entries resolve to neither, and stay
 *  with `AiFireResolver.releaseCharges` / the capital turrets. */
export function releaseFullCharges(
  d: ReleaseDeps, fire: (id: string, ship: ShipState, slotId: string, hull: boolean) => void,
): void {
  const charges = d.mountCharges;
  if (charges === undefined || charges.starts.size === 0) return;
  const now = d.serverTick();
  const cap = d.chargeTicksCap?.();
  for (const [id, starts] of charges.starts) {
    const pilot = d.getActiveShip(id);
    const ship = pilot ?? d.lingeringShip?.(id);
    if (ship === undefined || !ship.alive) continue;
    const slotId = fullChargeSlot(getShipKind(ship.kind), d.resolveInstanceMounts(ship), starts, now, cap);
    if (slotId !== null) fire(id, ship, slotId, pilot === undefined);
  }
}

/** The salvo path's charge time: the longest `chargeTicks` among the slot's
 *  mounts (the slot fires as one trigger), 0 ⇒ no charge weapon. */
export function slotChargeTicks(slotMounts: ReadonlyArray<WeaponMount>): number {
  let t = 0;
  for (let i = 0; i < slotMounts.length; i++) {
    const c = getWeapon(slotMounts[i]!.weaponId).chargeTicks ?? 0;
    if (c > t) t = c;
  }
  return t;
}
