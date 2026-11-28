/**
 * Per-gun-group model of a ship kind: for each weapon slot (gun group) its
 * reach (the longest `mountWeaponReach` of its guns), its HUD colour index
 * (`slot.colour ?? slotIndex`), its longest cooldown and its mounts (with
 * their index into the instance mount list and their arc geometry).
 *
 * The ONE builder of this data: `FireControlClient.fcSyncKind` reads it, and
 * the tactical overlay reads the same model. Pure (no client/server deps);
 * cached per kind + activated-mount signature, so a caller holds the same
 * object until the kind or its activated hardpoints change (invariant #14).
 *
 * Activated latent mounts (upgrade hardpoints, not in any slot) belong to NO
 * group, matching fire control today (`fcSyncKind` only walks slot mounts);
 * they are listed separately in `latent`.
 */
import type { ShipKind, WeaponMount, WeaponSlot } from '../../shared-types/shipKinds/types.js';
import { resolveActivatedMounts, resolveSlotMounts, type ActivatedMountSpec } from '../../shared-types/shipKinds/slots.js';
import { getWeapon } from './WeaponCatalogue.js';
import { mountWeaponReach } from './mountReach.js';

export interface GunGroupMount {
  /** The catalogue mount (weapon substituted for activated latent mounts). */
  readonly mount: WeaponMount;
  /** Index into the instance mount list (`resolveInstanceMounts`). */
  readonly index: number;
  /** Position within its group's mount list (`slotMounts`); latent: within `latent`. */
  readonly ordinal: number;
  /** This gun's reach (`mountWeaponReach`). */
  readonly reach: number;
  readonly baseAngle: number;
  readonly arcMin: number;
  readonly arcMax: number;
}

export interface GunGroup {
  readonly slot: WeaponSlot;
  readonly slotId: string;
  readonly slotIndex: number;
  /** Longest reach of the group's guns (0 for an empty group). */
  readonly reach: number;
  /** HUD group colour palette index. */
  readonly colour: number;
  /** Longest weapon cooldown of the group's guns, in ticks. */
  readonly cooldownTicks: number;
  /** The slot's resolved mounts (`resolveSlotMounts(kind, slotId)`), in order. */
  readonly slotMounts: ReadonlyArray<WeaponMount>;
  readonly mounts: ReadonlyArray<GunGroupMount>;
}

export interface GunGroupModel {
  readonly kindId: string;
  readonly groups: ReadonlyArray<GunGroup>;
  /** Activated latent mounts: in no group (see module doc). */
  readonly latent: ReadonlyArray<GunGroupMount>;
}

const EMPTY: ReadonlyArray<GunGroupMount> = Object.freeze([]);
const cache = new Map<string, GunGroupModel>();

function groupMount(mount: WeaponMount, index: number, ordinal: number): GunGroupMount {
  return { mount, index, ordinal, reach: mountWeaponReach(mount), baseAngle: mount.baseAngle, arcMin: mount.arcMin, arcMax: mount.arcMax };
}

function build(kind: ShipKind, activated: ReadonlyArray<ActivatedMountSpec> | undefined): GunGroupModel {
  const base = kind.mounts ?? [];
  const slots = kind.slots ?? [];
  const groups: GunGroup[] = [];
  for (let si = 0; si < slots.length; si++) {
    const slot = slots[si]!;
    const slotMounts = resolveSlotMounts(kind, slot.id);
    const mounts: GunGroupMount[] = [];
    let reach = 0;
    let cd = 0;
    for (let mi = 0; mi < slotMounts.length; mi++) {
      const m = slotMounts[mi]!;
      const gm = groupMount(m, base.indexOf(m), mi);
      if (gm.reach > reach) reach = gm.reach;
      const c = getWeapon(m.weaponId).cooldownTicks;
      if (c > cd) cd = c;
      mounts.push(gm);
    }
    groups.push({ slot, slotId: slot.id, slotIndex: si, reach, colour: slot.colour ?? si, cooldownTicks: cd, slotMounts, mounts });
  }
  const act = resolveActivatedMounts(kind, activated);
  const latent: GunGroupMount[] = [];
  for (let i = 0; i < act.length; i++) latent.push(groupMount(act[i]!, base.length + i, i));
  return { kindId: kind.id, groups, latent: latent.length > 0 ? latent : EMPTY };
}

/** The cache key: the kind id, plus each activated `slotId:weaponId` that
 *  names a real latent mount (catalogue order, like the resolver). An
 *  un-upgraded kind keys on its id alone (no string built). */
function cacheKey(kind: ShipKind, activated: ReadonlyArray<ActivatedMountSpec> | undefined): string {
  if (!activated || activated.length === 0 || !kind.latentMounts || kind.latentMounts.length === 0) return kind.id;
  let key = kind.id;
  for (const lm of kind.latentMounts) {
    const a = activated.find((s) => s.slotId === lm.id);
    if (a) key += `|${lm.id}:${a.weaponId}`;
  }
  return key;
}

/**
 * The gun-group model for `kind` with its `activated` latent mounts. Returns
 * the same object for the same kind + activation set. Call it when the kind
 * or activation changes, not per frame (an upgraded kind builds a key string).
 */
export function gunGroupModel(kind: ShipKind, activated?: ReadonlyArray<ActivatedMountSpec>): GunGroupModel {
  const key = cacheKey(kind, activated);
  let model = cache.get(key);
  if (!model) {
    model = build(kind, activated);
    if (cache.size > 256) cache.clear();
    cache.set(key, model);
  }
  return model;
}
