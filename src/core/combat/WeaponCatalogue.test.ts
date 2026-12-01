import { describe, it, expect } from 'vitest';
// Some cases lock AUTHORED 1× numbers (ranges, TTL, distances inside today's
// standoff); they run at 1× via `pnpm test:authored-scale` (ship-scale.md).
import { AT_AUTHORED_SHIP_SCALE } from '../../shared-types/shipScale/config.js';
import {
  getWeapon,
  isWeaponId,
  weaponAutoFireRange,
  WEAPONS,
  WEAPON_IDS,
  DEFAULT_WEAPON,
  HEAVY_BEAM_WIDTH,
  MINING_LASER_WIDTH,
  weaponTargetFactor,
  WRECK_DEFAULT_TARGET_FACTOR,
  weaponLayerMul,
  type WeaponDef,
} from './WeaponCatalogue.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { ENERGY_POOL_MUL } from '../../shared-types/shipScale/defineShipKind.js';
import { MountWeaponIdSchema } from '../../shared-types/shipKinds/types.js';

describe('WeaponCatalogue', () => {
  it.runIf(AT_AUTHORED_SHIP_SCALE)('getWeapon returns the hitscan (beam) definition', () => {
    const w = getWeapon('hitscan');
    expect(w.id).toBe('hitscan');
    expect(w.mode).toBe('hitscan');
    // Weapons/energy/AI overhaul (2026-06-01): the beam became the
    // interceptor's very-close-range duellist — damage 20 → 13,
    // range 500 → 250. Cadence stays 6 Hz (cooldownTicks 10).
    expect(w.damage).toBe(13);
    expect(w.cooldownTicks).toBe(10);
    if (w.mode === 'hitscan') {
      expect(w.range).toBe(250);
    }
    // Per-slot-trigger energy cost (costliest weapon — high DPS twin beams).
    expect(w.energyCost).toBe(5);
  });

  it.runIf(AT_AUTHORED_SHIP_SCALE)('getWeapon returns the laser (bolt) definition', () => {
    const w = getWeapon('laser');
    expect(w.id).toBe('laser');
    expect(w.mode).toBe('projectile');
    // Weapons/energy/AI overhaul (2026-06-01): bolts are the workhorse —
    // damage 10 → 12, medium range (maxTicks 90 → 42 ⇒ ~1120 u).
    expect(w.damage).toBe(12);
    if (w.mode === 'projectile') {
      expect(w.speed).toBe(1600);
      expect(w.radius).toBe(3);
      expect(w.maxTicks).toBe(42);
    }
    expect(w.energyCost).toBe(2);
  });

  it('WEAPON_IDS matches WEAPONS keys', () => {
    expect(WEAPON_IDS).toEqual([...WEAPONS.keys()]);
  });

  it('DEFAULT_WEAPON is a valid weapon id', () => {
    expect(isWeaponId(DEFAULT_WEAPON)).toBe(true);
    expect(WEAPONS.has(DEFAULT_WEAPON)).toBe(true);
  });

  it('isWeaponId rejects invalid values', () => {
    expect(isWeaponId('banana')).toBe(false);
    expect(isWeaponId(42)).toBe(false);
    expect(isWeaponId(null)).toBe(false);
  });

  it('every weapon has positive damage (a tractor: none), cooldown, and energy cost', () => {
    for (const w of WEAPONS.values()) {
      if (w.tractor !== undefined) expect(w.damage).toBe(0);
      else expect(w.damage).toBeGreaterThan(0);
      expect(w.cooldownTicks).toBeGreaterThan(0);
      expect(w.energyCost).toBeGreaterThan(0);
    }
  });

  it.runIf(AT_AUTHORED_SHIP_SCALE)('getWeapon returns the heat-seeker (missile) definition', () => {
    const w = getWeapon('heat-seeker');
    expect(w.id).toBe('heat-seeker');
    expect(w.mode).toBe('missile');
    // Weapons/energy/AI overhaul (2026-06-01): missiles kill ≤300-HP ships
    // in a 2-missile salvo (damage 30 → 150); cadence 180 → 90 ticks so the
    // pool/regen can sustain ~8 in flight; per-salvo energy cost 60.
    expect(w.damage).toBe(150);
    expect(w.cooldownTicks).toBe(90);
    expect(w.energyCost).toBe(60);
    if (w.mode === 'missile') {
      // Slow + dodgeable speed (one of the load-bearing tuning numbers).
      expect(w.speed).toBe(400);
      // Tighter homing (playtest 2026-06-10 Issue 10: "bias tracking the
      // closest enemy a lot more"). turnRate 1.0 → 1.5; turn radius =
      // speed/turnRate ≈ 267 u (was 400 u). Paired with mid-flight
      // re-acquisition in MissileSimulation.advance.
      expect(w.turnRate).toBe(1.5);
      // Long enough that dumb-mode missiles waste shots — not a near-miss
      // toy weapon. (On expiry the missile now fizzles, not detonates.)
      expect(w.lifetimeTicks).toBe(360);
      // Splash falloff geometry — splashFalloffMin must be > 0 to keep
      // the inverse-square clamp safe.
      expect(w.splashFalloffMin).toBeGreaterThan(0);
      expect(w.splashRadius).toBeGreaterThan(w.splashFalloffMin);
      // Owner exclusion ON by default (prevents self-splash on
      // point-blank detonations near launch).
      expect(w.splashExcludeOwner).toBe(true);
      // Impact-only (smoke handoff 2026-06-06, Issue 2): proximity fuse
      // DISABLED — only a direct sweep hit detonates. A near-miss flies
      // past without exploding.
      expect(w.proximityFuseRadius).toBe(0);
    }
  });

  it('isWeaponId accepts heat-seeker', () => {
    expect(isWeaponId('heat-seeker')).toBe(true);
  });
});

describe('weaponAutoFireRange', () => {
  it('hitscan uses the beam range exactly', () => {
    const w = getWeapon('hitscan');
    if (w.mode !== 'hitscan') throw new Error('expected hitscan');
    expect(weaponAutoFireRange(w)).toBe(w.range);
  });

  it('projectile is 0.85x the bolt max travel (speed*maxTicks/60)', () => {
    const w = getWeapon('laser');
    if (w.mode !== 'projectile') throw new Error('expected projectile');
    const maxTravel = (w.speed * w.maxTicks) / 60;
    expect(weaponAutoFireRange(w)).toBeCloseTo(maxTravel * 0.85, 6);
    // Must stay strictly inside the bolt's reach so it can land before expiry.
    expect(weaponAutoFireRange(w)).toBeLessThan(maxTravel);
  });

  it('missile is capped to half the theoretical homing reach', () => {
    const w = getWeapon('heat-seeker');
    if (w.mode !== 'missile') throw new Error('expected missile');
    const maxReach = (w.speed * w.lifetimeTicks) / 60;
    expect(weaponAutoFireRange(w)).toBeCloseTo(maxReach * 0.5, 6);
  });

  it('orders beam < bolt < missile auto-fire range (close → medium → long)', () => {
    const beam = weaponAutoFireRange(getWeapon('hitscan'));
    const bolt = weaponAutoFireRange(getWeapon('laser'));
    const missile = weaponAutoFireRange(getWeapon('heat-seeker'));
    expect(beam).toBeLessThan(bolt);
    expect(bolt).toBeLessThan(missile);
  });

  it('returns a positive finite range for every weapon', () => {
    for (const w of WEAPONS.values()) {
      const r = weaponAutoFireRange(w);
      expect(Number.isFinite(r)).toBe(true);
      expect(r).toBeGreaterThan(0);
    }
  });
});

/**
 * Time-to-kill targets (weapons/energy/AI overhaul §2). These lock the
 * *gameplay intent* (TTK math) rather than the raw damage literals, so a
 * future balance pass can move `damage`/`cooldownTicks` together as long as
 * the resulting kill time stays in band. Effective HP = shield + hull with
 * NO spillover (the last hit before a shield drops is fully absorbed), so a
 * pessimistic kill needs `ceil(shield/dmg) + ceil(hull/dmg)` hits when the
 * shield soaks the overkill on its final hit.
 */
describe('WeaponCatalogue — TTK targets (lock the math, not the literals)', () => {
  const FIGHTER_SHIELD = 150;
  const FIGHTER_HULL = 150;

  /** Pessimistic shots-to-kill given no-spillover shields. */
  const shotsToKill = (dmg: number, shield: number, hull: number): number =>
    Math.ceil(shield / dmg) + Math.ceil(hull / dmg);

  it('a single beam kills a 300-HP fighter in ~3-5 s at 6 Hz', () => {
    const w = getWeapon('hitscan');
    const shots = shotsToKill(w.damage, FIGHTER_SHIELD, FIGHTER_HULL);
    const seconds = (shots * w.cooldownTicks) / 60;
    expect(seconds).toBeGreaterThanOrEqual(3);
    expect(seconds).toBeLessThanOrEqual(5.5);
  });

  it('bolts kill a 300-HP fighter in ~3-5 s at 6 Hz', () => {
    const w = getWeapon('laser');
    const shots = shotsToKill(w.damage, FIGHTER_SHIELD, FIGHTER_HULL);
    const seconds = (shots * w.cooldownTicks) / 60;
    expect(seconds).toBeGreaterThanOrEqual(3);
    expect(seconds).toBeLessThanOrEqual(5.5);
  });

  it('a 2-missile salvo kills the common ≤300-HP ships', () => {
    const w = getWeapon('heat-seeker');
    // One missile is fully absorbed by a ≤150 shield (no spillover → shield
    // to 0); the second lands on hull. So a 2-missile salvo must one-shot a
    // ≤150 hull once the shield is down.
    expect(w.damage).toBeGreaterThanOrEqual(FIGHTER_HULL);
    expect(w.damage).toBeGreaterThanOrEqual(FIGHTER_SHIELD);
  });

  it.runIf(AT_AUTHORED_SHIP_SCALE)('missile cadence can sustain ~8 in flight (≈4 salvos over the 6 s TTL)', () => {
    const w = getWeapon('heat-seeker');
    if (w.mode !== 'missile') throw new Error('expected missile');
    const ttlSeconds = w.lifetimeTicks / 60;
    const salvoIntervalSeconds = w.cooldownTicks / 60;
    const salvosInFlight = ttlSeconds / salvoIntervalSeconds;
    const missilesInFlight = salvosInFlight * 2; // 2 mounts per salvo
    expect(missilesInFlight).toBeGreaterThanOrEqual(6);
    expect(missilesInFlight).toBeLessThanOrEqual(10);
  });
});

describe('WeaponCatalogue — tractor beam (salvage plan PR 11)', () => {
  it('is appended last, deals no damage, renews a lease longer than its cooldown, and keeps dRef ≤ hold', () => {
    const w = getWeapon('tractor');
    expect(WEAPON_IDS.indexOf('tractor')).toBe(WEAPON_IDS.indexOf('mining_laser') + 1);
    expect(w.damage).toBe(0);
    const t = w.tractor!;
    expect(t.leaseTicks).toBeGreaterThan(w.cooldownTicks);
    expect(t.dRef).toBeLessThanOrEqual(t.hold);
    expect(t.lineFrac).toBeGreaterThan(0);
    expect(t.lineFrac).toBeLessThan(1);
    const tractors = [...WEAPONS.values()].filter((d) => d.tractor !== undefined).map((d) => d.id);
    expect(tractors).toEqual(['tractor']);
  });
  it('MountWeaponIdSchema matches WEAPON_IDS (catalogue parity)', () => {
    expect([...MountWeaponIdSchema.options]).toEqual([...WEAPON_IDS]);
  });
});

describe('WeaponCatalogue — capital AA bolt (owner 2026-11-28)', () => {
  const aa = getWeapon('aa_bolt');
  const bolt = getWeapon('laser');
  it('is appended (just before the pdc): the fighter bolt with a 3 km capital reach', () => {
    expect(WEAPON_IDS.indexOf('aa_bolt')).toBe(WEAPON_IDS.indexOf('pdc') - 1);
    expect(isWeaponId('aa_bolt')).toBe(true);
    expect(aa.mode).toBe('projectile');
    expect(weaponAutoFireRange(aa)).toBeCloseTo(3000, -1);
    expect(weaponAutoFireRange(bolt)).toBeLessThan(weaponAutoFireRange(aa) / 2);
    expect(aa.damage).toBe(bolt.damage);
    expect(aa.cooldownTicks).toBe(bolt.cooldownTicks);
    expect(aa.energyCost).toBe(bolt.energyCost);
  });
  it('flies fast (red flak bolts, owner 2026-12-01) with its 3 km reach kept', () => {
    if (aa.mode !== 'projectile' || bolt.mode !== 'projectile') throw new Error('projectile');
    expect(aa.speed).toBeGreaterThanOrEqual(3000);
    expect(aa.speed).toBeGreaterThan(bolt.speed * 1.8);
    // Was 2000 u/s × 106 ticks (3,003 u): the reach moves by under 5 u.
    expect(Math.abs(weaponAutoFireRange(aa) - (2000 * 106 / 60) * 0.85)).toBeLessThan(5);
    expect(aa.maxTicks / 60, 'flight under 1.2 s').toBeLessThan(1.2);
  });
  it('every capital AA mount carries it; no fighter does', () => {
    expect((getShipKind('battleship')!.mounts ?? []).filter((m) => m.id.startsWith('aa-')).every((m) => m.weaponId === 'aa_bolt')).toBe(true);
    expect((getShipKind('fighter')!.mounts ?? []).some((m) => m.weaponId === 'aa_bolt')).toBe(false);
  });
});

describe('WeaponCatalogue — capital heavy beam (plan beam-slices §8)', () => {
  it('is a hitscan beam with a slice kill cut, cadence at the 10-tick floor or slower', () => {
    const w = getWeapon('heavy_beam');
    expect(w.id).toBe('heavy_beam');
    expect(w.mode).toBe('hitscan');
    expect(w.killCut).toEqual({ kind: 'slice', width: HEAVY_BEAM_WIDTH });
    // The compositor-stall floor (HITSCAN_DEF note): no beam fires faster.
    expect(w.cooldownTicks).toBeGreaterThanOrEqual(10);
    expect(WEAPON_IDS).toContain('heavy_beam');
  });

  it('follows through a kill for 0.5-1 s of game time; no other weapon does', () => {
    // Owner: "show for half a second or one second through the clean cut".
    const ft = getWeapon('heavy_beam').followThroughTicks ?? 0;
    expect(ft).toBe(45);
    expect(ft).toBeGreaterThanOrEqual(30);
    expect(ft).toBeLessThanOrEqual(60);
    // At least a few shots of its own cadence land inside the window.
    expect(ft / getWeapon('heavy_beam').cooldownTicks).toBeGreaterThanOrEqual(3);
    const others = [...WEAPONS.values()].filter((d) => d.followThroughTicks !== undefined).map((d) => d.id);
    expect(others).toEqual(['heavy_beam']);
  });

  it('fighter and sub-cap beams do not slice: only the capital heavy beam and mining laser do', () => {
    const slicers = [...WEAPONS.values()].filter((d) => d.killCut?.kind === 'slice').map((d) => d.id);
    expect(slicers).toEqual(['heavy_beam', 'mining_laser']);
    expect(getWeapon('hitscan').killCut).toBeUndefined();
    expect(getWeapon('charge-laser').killCut).toBeUndefined();
  });

  it('a full capital energy pool gives a burn of a few seconds, and one burn kills a heavy cruiser through its shields', () => {
    const w = getWeapon('heavy_beam');
    const cap = getShipKind('heavy-cruiser');
    const shotsPerSec = 60 / w.cooldownTicks;
    const netDrainPerSec = w.energyCost * shotsPerSec - (cap.energyRegenRate ?? 0) * 60;
    expect(netDrainPerSec).toBeGreaterThan(0);
    const burnS = (cap.energyMax ?? 0) / netDrainPerSec;
    // "A few seconds" was set on the authored pool (2-6 s); every pool is
    // ENERGY_POOL_MUL x as deep (owner, 2026-11-14), so the burn is that much longer.
    expect(burnS).toBeGreaterThanOrEqual(2 * ENERGY_POOL_MUL);
    expect(burnS).toBeLessThanOrEqual(6 * ENERGY_POOL_MUL);
    expect(w.damage * shotsPerSec * burnS).toBeGreaterThanOrEqual(cap.maxHealth + (cap.shieldMax ?? 0));
  });
});

describe('WeaponCatalogue — capital railgun (plan beam-slices §7)', () => {
  it('one slug kills any shield-down capital up to a battlecruiser, so a kill can scythe on down the line', () => {
    // One barrel per rail turret: the slug carries the turret's whole punch.
    // A shield takes a whole hit (no spill), so the cut needs the shield down
    // first; then one slug must kill the hull for the channel to open.
    const rail = getWeapon('railgun');
    for (const id of ['destroyer', 'light-cruiser', 'heavy-cruiser', 'battlecruiser']) {
      expect(rail.damage, id).toBeGreaterThan(getShipKind(id).maxHealth);
    }
  });
});

describe('weaponTargetFactor (per-target damage factors)', () => {
  const plain = getWeapon('laser');
  const miner: WeaponDef = { ...plain, targetFactor: { shield: 0, hull: 0.05 } };

  it('defaults every damage class to 1, a wreck to 0.1 and rock to 0 for a weapon without factors', () => {
    for (const cls of ['shield', 'hull', 'structure'] as const) {
      expect(weaponTargetFactor(plain, cls)).toBe(1);
    }
    // Ordinary guns wear wreck integrity 10x slower than the mining laser (1).
    expect(weaponTargetFactor(plain, 'wreck')).toBe(WRECK_DEFAULT_TARGET_FACTOR);
    expect(WRECK_DEFAULT_TARGET_FACTOR).toBe(0.1);
    // Guns do not mine.
    expect(weaponTargetFactor(plain, 'rock')).toBe(0);
    expect(weaponTargetFactor(miner, 'rock')).toBe(0);
  });

  it('reads a set factor and defaults the absent keys to 1', () => {
    expect(weaponTargetFactor(miner, 'shield')).toBe(0);
    expect(weaponTargetFactor(miner, 'hull')).toBe(0.05);
    expect(weaponTargetFactor(miner, 'structure')).toBe(1);
    expect(weaponTargetFactor(miner, 'wreck')).toBe(WRECK_DEFAULT_TARGET_FACTOR);
  });

  it('only the mining laser carries factors (every other hit byte-identical)', () => {
    const withFactors = WEAPON_IDS.filter((id) => getWeapon(id).targetFactor !== undefined);
    expect(withFactors).toEqual(['mining_laser']);
  });

  it('weaponLayerMul: undefined without factors; shield/hull for ships; structure on both layers', () => {
    const out = { shield: -1, hull: -1 };
    expect(weaponLayerMul(plain, false, out)).toBeUndefined();
    expect(weaponLayerMul(miner, false, out)).toEqual({ shield: 0, hull: 0.05 });
    const base: WeaponDef = { ...plain, targetFactor: { shield: 0, structure: 0.25 } };
    expect(weaponLayerMul(base, true, out)).toEqual({ shield: 0.25, hull: 0.25 });
    expect(weaponLayerMul(base, true, out)).toBe(out); // reused scratch, no allocation
  });
});

describe('WeaponCatalogue — mining laser (plan partitioned-chasing-lark PR 7)', () => {
  const w = getWeapon('mining_laser');

  it('is a hitscan beam appended last, at the 10-tick beam floor or slower', () => {
    expect(w.id).toBe('mining_laser');
    expect(w.mode).toBe('hitscan');
    expect(w.cooldownTicks).toBeGreaterThanOrEqual(10);
    expect(WEAPON_IDS.indexOf('mining_laser')).toBe(WEAPON_IDS.indexOf('heavy_beam') + 1);
    expect(isWeaponId('mining_laser')).toBe(true);
  });

  it('nothing on a shield, 5 % on a live hull or a structure, full on a wreck; mines rock', () => {
    expect(weaponTargetFactor(w, 'shield')).toBe(0);
    expect(weaponTargetFactor(w, 'hull')).toBe(0.05);
    expect(weaponTargetFactor(w, 'structure')).toBe(0.05);
    expect(weaponTargetFactor(w, 'wreck')).toBe(1);
    expect(weaponTargetFactor(w, 'rock')).toBe(1);
    const out = { shield: -1, hull: -1 };
    expect(weaponLayerMul(w, false, out)).toEqual({ shield: 0, hull: 0.05 });
    expect(weaponLayerMul(w, true, out)).toEqual({ shield: 0.05, hull: 0.05 });
  });

  it('slices along its beam, narrower than the heavy beam', () => {
    expect(w.killCut).toEqual({ kind: 'slice', width: MINING_LASER_WIDTH });
    expect(MINING_LASER_WIDTH).toBeGreaterThan(0);
    expect(MINING_LASER_WIDTH).toBeLessThan(HEAVY_BEAM_WIDTH);
    expect(w.followThroughTicks).toBeUndefined();
  });

  it('a utility beam: cheaper than the heavy beam, and a capital pool can hold it on (net energy gain)', () => {
    const heavy = getWeapon('heavy_beam');
    expect(w.energyCost).toBeGreaterThan(0);
    expect(w.energyCost).toBeLessThan(heavy.energyCost);
    const cap = getShipKind('heavy-cruiser');
    const drainPerTick = w.energyCost / w.cooldownTicks;
    expect(drainPerTick).toBeLessThan(cap.energyRegenRate ?? 0);
    if (w.mode !== 'hitscan' || heavy.mode !== 'hitscan') throw new Error('expected hitscan');
    expect(w.range).toBeGreaterThan(0);
    expect(w.range).toBeLessThanOrEqual(heavy.range);
  });
});
