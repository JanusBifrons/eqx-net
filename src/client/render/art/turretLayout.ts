/**
 * Where a turret sits and how big it is — one source for the
 * ring cut into the hull / deck bake and the turning gun drawn on top, so
 * the two always line up.
 *
 * Coordinates are entity-local world units in Pixi-up space (y down, nose at
 * -y), the space the hull bake and the sprite children use.
 *  - Ship turning mounts: the gun pivots on the mount, sized to the hull.
 *  - Fixed centre guns (fighter, heavy, drones): a short chin gun whose tip
 *    is today's muzzle point (MUZZLE_CLEARANCE ahead of the mount), so the
 *    shot still leaves where the server says.
 *  - Structures: sized to the footprint.
 * Pure.
 */
import { getShipKind, type WeaponMount } from '../../../shared-types/shipKinds.js';
import { getStructureKind } from '../../../shared-types/structureKinds.js';
import { getWeapon, type WeaponId } from '../../../core/combat/WeaponCatalogue.js';
import { familyFor, type TurretFamily } from './fx/turretFx.js';
import {
  isChinMount, navalTurret, shipBarrelLength, shipBarrelWidth, shipCapRadius, shipMountMuzzle, structureMountMuzzle,
  structureNavalTurret, structureTurretMuzzle, structureTurretRadius, NAVAL_BARREL_SPAN,
} from '../../../core/combat/muzzle.js';
import type { BakeJob } from './bake.js';
import { structureArtCoreScale } from '../pixi/structurePartsArt.js';
import { shipTuning } from '../../../shared-types/shipScale/tuning.js';

export interface TurretPlace {
  mount: WeaponMount;
  family: TurretFamily;
  /** Pivot (Pixi-up local). */
  px: number;
  py: number;
  /** Barrel length (0 for a rack), width, cap radius; ring radius in the hull. */
  len: number;
  wid: number;
  cap: number;
  ring: number;
  /** A fixed chin gun: its tip is the game's existing muzzle point. */
  chin: boolean;
  /** Pivot → where the shot leaves: the SHARED muzzle (core/combat/muzzle.ts),
   *  so the drawn tip and the server's fire point agree (#15). */
  muzzle: number;
  /** Capital naval turret: gunhouse + barrel count (shared geometry). */
  naval?: { barrels: number; houseW: number; houseL: number; part?: 'house' | 'barrel' };
}

function familyOf(m: WeaponMount): TurretFamily {
  // A tractor emitter draws as a dish (no barrel).
  if (m.weaponId === 'tractor') return 'tractor';
  const w = getWeapon(m.weaponId as WeaponId);
  return familyFor(m.weaponId, w.mode, (w.chargeTicks ?? 0) > 0);
}

/** Turret places for a ship kind's catalogue mounts. */
export function shipTurrets(kindId: string): TurretPlace[] {
  const k = getShipKind(kindId);
  return (k.mounts ?? []).map((m) => {
    const family = familyOf(m);
    if (isChinMount(m)) {
      // A chin gun ends at today's muzzle point, so its shot needs no change.
      const clear = shipTuning(k).muzzleClearance;
      const len = Math.min(clear * 0.55, shipBarrelLength(k));
      const wid = shipBarrelWidth(k);
      const cap = Math.max(2.4 * shipTuning(k).appliedScale, wid * 1.25);
      return { mount: m, family, px: 0, py: -(clear - len), len, wid, cap, ring: cap * 1.35, chin: true, muzzle: len };
    }
    const muzzle = shipMountMuzzle(k, m)!;
    if (family === 'missile') {
      const cap = shipCapRadius(k, true, m);
      return { mount: m, family, px: m.localX, py: -m.localY, len: 0, wid: cap, cap, ring: cap * 1.45, chin: false, muzzle };
    }
    const wid = shipBarrelWidth(k, m);
    const cap = shipCapRadius(k, false, m);
    const nt = navalTurret(k, m);
    // A sized mining laser or tractor is a round emitter, not a gunhouse: a
    // disc cap the width of its class's house, with a lens barrel to the
    // shared muzzle (laser) or no barrel (tractor dish).
    if (nt !== null && (family === 'tractor' || m.weaponId === 'mining_laser')) {
      const cap = nt.houseW / 2;
      return { mount: m, family, px: m.localX, py: -m.localY, len: family === 'tractor' ? 0 : muzzle, wid: cap * 0.42, cap, ring: cap * 1.2, chin: false, muzzle };
    }
    if (nt !== null) {
      return { mount: m, family, px: m.localX, py: -m.localY, len: nt.len, wid, cap, ring: nt.barbette, chin: false, muzzle, naval: { barrels: nt.barrels, houseW: nt.houseW, houseL: nt.houseL } };
    }
    return { mount: m, family, px: m.localX, py: -m.localY, len: shipBarrelLength(k, m), wid, cap, ring: cap * 1.35, chin: false, muzzle };
  });
}

/** Turret places for a structure kind's weapon mounts. Miner drills are not
 *  turrets (they keep their drill line), so they're left out. */
export function structureTurrets(kindId: string): TurretPlace[] {
  const sk = getStructureKind(kindId);
  const R = structureTurretRadius(kindId);
  // A live B-shape kind's core art is scaled by its coreScale (structure-
  // PartsArt.ts), its gun well too: the gun body scales with it, so it still
  // covers the well. The muzzle (core/combat/muzzle.ts) does not move.
  const s = structureArtCoreScale(kindId);
  return (sk.mounts ?? []).filter((m) => m.id !== 'drill').map((m) => {
    const family = familyOf(m);
    // Coastal defences: a calibre-sized mount is a ship's naval gun, drawn
    // (and fired, shared muzzle #15) exactly as on a capital.
    const nt = structureNavalTurret(m);
    if (nt !== null) {
      return {
        mount: m, family, px: m.localX, py: -m.localY, len: nt.len, wid: nt.wid, cap: nt.houseW / 2, ring: nt.barbette, chin: false,
        muzzle: structureMountMuzzle(kindId, m), naval: { barrels: nt.barrels, houseW: nt.houseW, houseL: nt.houseL },
      };
    }
    const muzzle = structureTurretMuzzle(kindId, m.weaponId);
    if (family === 'missile') {
      const cap = R * 0.4 * s;
      return { mount: m, family, px: m.localX, py: -m.localY, len: 0, wid: cap, cap, ring: cap * 1.3, chin: false, muzzle };
    }
    // The housing covers the base's well and inner collar; the barrel reaches the muzzle.
    const cap = R * 0.66 * s;
    return { mount: m, family, px: m.localX, py: -m.localY, len: muzzle, wid: R * 0.15 * s, cap, ring: cap * 1.3, chin: false, muzzle };
  });
}

/** A gun's bake job (`bake.ts` `turret`). */
export type TurretBakeJob = Extract<BakeJob, { type: 'turret' }>;

/**
 * The bake jobs for a turret's turning gun: the gun (for a multi-barrel naval
 * AA mount, its gunhouse only) and, for that AA mount, one barrel job drawn
 * at each of `xs` across the house. One source for the game
 * (`MountVisualManager`) and the art lab's ship pictures.
 */
export function turretBakeJobs(
  place: TurretPlace, paint: number, structure: boolean,
): { gun: TurretBakeJob; aa: { job: TurretBakeJob; xs: Float32Array } | null } {
  const base = { type: 'turret' as const, id: place.family, paint, len: Math.max(place.len, 0.1), wid: place.wid, cap: place.cap };
  // Capital naval turrets are big: bake them at a density that keeps the
  // long side near 160 px (plenty at play zoom), or a capital fleet blows
  // the texture budget (capital R&D, measured 365 MB at the fighter ppu).
  const navalPpu = place.naval ? Math.min(6, 160 / (place.naval.houseL / 2 + place.len)) : 0;
  const aaHouse = !!place.naval && place.naval.barrels > 1 && place.mount.size === 'AA';
  const gun: TurretBakeJob = {
    ...base,
    // Structure naval guns (coastal defences) follow the naval rule too.
    // A big non-naval gun (a barge emitter) keeps its long side near 600 px.
    ppu: place.naval ? navalPpu : structure ? 2.5 : Math.min(6, 600 / Math.max(1, place.len + place.cap)),
    ...(place.naval ? { naval: aaHouse ? { ...place.naval, part: 'house' as const } : place.naval } : {}),
  };
  if (!aaHouse || !place.naval) return { gun, aa: null };
  const n = place.naval.barrels;
  const pitch = (place.naval.houseW * NAVAL_BARREL_SPAN) / (n - 1);
  const xs = new Float32Array(n);
  for (let k = 0; k < n; k++) xs[k] = (k - (n - 1) / 2) * pitch;
  return { gun, aa: { job: { ...base, ppu: navalPpu, naval: { ...place.naval, part: 'barrel' } }, xs } };
}

/** Distance from the pivot to where the shot leaves (the gun tip). */
export function muzzleReach(t: TurretPlace): number {
  return t.muzzle;
}

const HAS = new Map<string, boolean>();
/** Whether a kind has any turret (so its bake gets rings). Cached per kind. */
export function hasTurrets(kindId: string, structure: boolean): boolean {
  const k = (structure ? 's:' : 'p:') + kindId;
  let v = HAS.get(k);
  if (v === undefined) { v = (structure ? structureTurrets(kindId) : shipTurrets(kindId)).length > 0; HAS.set(k, v); }
  return v;
}
