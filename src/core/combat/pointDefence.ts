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

/** How far off its lead bearing (rad, ~11°) a point-defence gun opens fire:
 *  it walks its stream onto the missile as it swings, instead of holding
 *  until the barrel line crosses a 4 u target (owner take 6: "a longer
 *  stream and more of an arc from each one"; take 14: "fire a touch
 *  earlier as they swipe at the target"). */
export const PD_WALK_ON_RAD = 0.2;

/** A point-defence gun at mount angle `angle` wanting `want` (same frame)
 *  is close enough to fire and walk its stream on. */
export function pdWalkOnBears(want: number, angle: number): boolean {
  let d = want - angle;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d) <= PD_WALK_ON_RAD;
}

/** Point defence spreads over a salvo: a missile another PD gun on the same
 *  hull is already on ranks as this many times farther (squared distance).
 *  Rounds are seconds in flight, so guns sharing one missile overkill it. */
export const PD_SHARED_COST = 25;

/** A point-defence round has a proximity fuse (owner take 12's airburst idea;
 *  take 13 showed a timed fuse misses turning missiles): a round that misses
 *  bursts at its closest pass, and its fragments hit a missile within this
 *  many world units (plus the missile's radius). Take 14 at 40 was "a little
 *  too effective". */
export const PD_BURST_RADIUS = 36;

/** A point-defence round's fuse reach (u, plus the missile's radius): a round
 *  that passes a missile this close but outside `PD_BURST_RADIUS` still
 *  bursts at its closest pass, harmlessly, like a CIWS flak round (owner
 *  take 15: "they don't explode when they miss"). A round that passes no
 *  missile bursts at the end of its flight. */
export const PD_FUSE_RADIUS = 110;

/** A point-defence gunner's tracking error, radians at its peak (~1.4°,
 *  ~50 u at 2 km): its aim drifts slowly off the true lead and back, so the
 *  stream hunts around a missile instead of locking onto it (owner: "they
 *  shouldn't be aimbot precise"). */
export const PD_AIM_WANDER_RAD = 0.025;

/** Mount `mount`'s aim error at game tick `tick`, in [-PD_AIM_WANDER_RAD,
 *  +PD_AIM_WANDER_RAD]: two slow sines (~1.7 s and ~0.75 s) out of step per
 *  mount. Deterministic and alloc-free (no Math.random). */
export function pdAimWander(mount: number, tick: number): number {
  const ph = mount * 2.399963; // golden angle: guns on one hull drift apart
  return PD_AIM_WANDER_RAD * (0.6 * Math.sin(tick * 0.0617 + ph) + 0.4 * Math.sin(tick * 0.1396 + ph * 1.7));
}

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
