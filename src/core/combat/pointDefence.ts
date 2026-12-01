/**
 * Point defence (plan ordnance 1b): the rules for an ORDNANCE-ONLY weapon
 * (`WeaponDefBase.ordnanceOnly`, today the `pdc`). Read from the weapon
 * record, never the weapon id, so any mount that carries such a weapon is a
 * point-defence mount. Pure, alloc-free; shared by the server's fire control
 * and the tests (weapon-mounts.md "Point defence").
 */
import type { WeaponDef, WeaponId } from './WeaponCatalogue.js';
import { WEAPONS } from './WeaponCatalogue.js';
import type { WeaponMount } from '../../shared-types/shipKinds/types.js';

/** A point-defence turret's lock time on a missile, seconds: short and fixed
 *  (a missile is a known, fast threat; the sized-gun lock profile would never
 *  lock a 4 u target). Lock-to-fire still holds (#19). */
export const ORDNANCE_LOCK_SECS = 0.3;

/** Does weapon `id` shoot ONLY ordnance (missiles in flight)? */
export function isOrdnanceOnlyWeapon(id: WeaponId | undefined): boolean {
  if (id === undefined) return false;
  return WEAPONS.get(id)?.ordnanceOnly === true;
}

/** Energy one mount's round costs: a point-defence round pays its own
 *  weapon's `energyCost`, any other mount `slotShare` (its share of the slot's). */
export function mountShotCost(id: WeaponId | undefined, slotShare: number): number {
  return id !== undefined && isOrdnanceOnlyWeapon(id) ? WEAPONS.get(id)!.energyCost : slotShare;
}

/** Does any of `mounts` carry an ordnance-only weapon? */
export function hasPointDefence(mounts: ReadonlyArray<WeaponMount>): boolean {
  for (let i = 0; i < mounts.length; i++) if (isOrdnanceOnlyWeapon(mounts[i]!.weaponId)) return true;
  return false;
}

/** Is every one of `mounts` ordnance-only (a point-defence group)? */
export function allPointDefence(mounts: ReadonlyArray<WeaponMount>): boolean {
  if (mounts.length === 0) return false;
  for (let i = 0; i < mounts.length; i++) if (!isOrdnanceOnlyWeapon(mounts[i]!.weaponId)) return false;
  return true;
}

/** Is `def`'s burst open at game tick `tick` for mount `phase` (its index:
 *  mounts on one hull open out of step)? A weapon with no `burst` is always
 *  open. Fires at its own `cooldownTicks` spacing while open. */
export function burstOpen(def: WeaponDef, tick: number, phase: number): boolean {
  const b = def.burst;
  if (b === undefined) return true;
  const t = (tick + phase * 17) % b.periodTicks;
  return (t < 0 ? t + b.periodTicks : t) < b.onTicks;
}

/** Golden-ratio fraction: an even, deterministic spread over successive shots. */
const PHI_FRAC = 0.6180339887498949;

/** Shot `seq`'s dispersion off the barrel, radians, in [-spread, +spread]
 *  (`WeaponDefBase.spread`; 0 when absent). Deterministic (no Math.random). */
export function weaponSpreadAngle(def: WeaponDef, seq: number): number {
  const s = def.spread;
  if (s === undefined || s <= 0) return 0;
  const f = (seq * PHI_FRAC) % 1;
  return (f * 2 - 1) * s;
}
