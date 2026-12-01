/**
 * Missile flight rules (plan ordnance cruise 1): the boost ramp shared by the
 * server and the client mirror, the cruise missile's sector-wide reach, and
 * the life clock.
 */
import { describe, it, expect } from 'vitest';
import { getWeapon, weaponAutoFireRange, WEAPON_IDS, type MissileWeaponDef } from './WeaponCatalogue.js';
import {
  missileLifeAtLaunch, missileLifeOnLostTarget, missileLifeRuns, missileLockReach,
  missileMeanSpeedOver, missileReacquires, missileSpeedAt,
} from './missileFlight.js';
import { SECTOR_PLAYABLE_HALF_EXTENT, SECTOR_SPAN_REACH } from '../../shared-types/sectorBounds.js';
import { weaponIdReach } from './mountReach.js';

const CRUISE = getWeapon('cruise-missile') as MissileWeaponDef;
const HEAT = getWeapon('heat-seeker') as MissileWeaponDef;

describe('missileSpeedAt — boost then cruise', () => {
  it('launches at 150, is half way at mid-boost, cruises at 900 from 180 ticks on', () => {
    expect(missileSpeedAt(CRUISE, 0)).toBe(150);
    expect(missileSpeedAt(CRUISE, 90)).toBeCloseTo(525, 9);
    expect(missileSpeedAt(CRUISE, 180)).toBe(900);
    expect(missileSpeedAt(CRUISE, 5000)).toBe(900);
  });

  it('a missile with no boost flies at its speed from launch (heat-seeker)', () => {
    expect(missileSpeedAt(HEAT, 0)).toBe(HEAT.speed);
    expect(missileSpeedAt(HEAT, 100)).toBe(HEAT.speed);
  });

  it('the client mean-speed form matches the server ramp (#15)', () => {
    // Distance flown from age 30 over 2 s (to age 150) by summing the ramp.
    let dist = 0;
    for (let t = 30; t < 150; t++) dist += missileSpeedAt(CRUISE, t) / 60;
    const mean = missileMeanSpeedOver(CRUISE, missileSpeedAt(CRUISE, 30), 2);
    expect(mean * 2).toBeCloseTo(dist, -1); // per-tick Euler vs closed form: within a few u
    // Across the end of the boost it caps at cruise speed.
    const capped = missileMeanSpeedOver(CRUISE, missileSpeedAt(CRUISE, 170), 10);
    expect(capped).toBeLessThan(900);
    expect(capped).toBeGreaterThan(890);
    // No boost, or at cruise speed: unchanged, exactly.
    expect(missileMeanSpeedOver(HEAT, 400, 1)).toBe(400);
    expect(missileMeanSpeedOver(CRUISE, 900, 1)).toBe(900);
    expect(missileMeanSpeedOver(CRUISE, 150, -0.5)).toBe(150);
  });
});

describe('cruise missile reach', () => {
  it('weaponAutoFireRange is the finite sector diagonal', () => {
    expect(SECTOR_SPAN_REACH).toBeCloseTo(2 * Math.SQRT2 * SECTOR_PLAYABLE_HALF_EXTENT, 6);
    expect(Number.isFinite(SECTOR_SPAN_REACH)).toBe(true);
    expect(weaponAutoFireRange(CRUISE)).toBe(SECTOR_SPAN_REACH);
    expect(weaponIdReach('cruise-missile', 'M')).toBe(SECTOR_SPAN_REACH);
    expect(missileLockReach(CRUISE)).toBe(SECTOR_SPAN_REACH);
  });

  it('the heat-seeker keeps its old reach', () => {
    expect(weaponAutoFireRange(HEAT)).toBe(((HEAT.speed * HEAT.lifetimeTicks) / 60) * 0.5);
    expect(missileLockReach(HEAT)).toBe((HEAT.speed * HEAT.lifetimeTicks) / 60);
  });
});

describe('cruise missile row and life clock', () => {
  it('is appended after pdc in WEAPON_IDS (the torpedo follows it)', () => {
    expect(WEAPON_IDS[WEAPON_IDS.length - 1]).toBe('torpedo');
    expect(WEAPON_IDS.indexOf('torpedo')).toBe(WEAPON_IDS.indexOf('cruise-missile') + 1);
    expect(WEAPON_IDS.indexOf('cruise-missile')).toBe(WEAPON_IDS.indexOf('pdc') + 1);
  });

  it('is absolute: 2x heat-seeker damage and cooldown, energy as heat-seeker, intercept hp 3', () => {
    expect(CRUISE.damage).toBe(300);
    expect(CRUISE.cooldownTicks).toBe(2 * 90);
    expect(CRUISE.energyCost).toBe(60);
    expect(CRUISE.interceptHp).toBe(3);
    expect(CRUISE.lostTargetTicks).toBe(1800);
    expect(CRUISE.lifetimeTicks).toBe(1800); // not profiled: no ship-scale reach factor
    expect(CRUISE.splashRadius).toBe(HEAT.splashRadius);
    expect(CRUISE.splashFalloffMin).toBe(HEAT.splashFalloffMin);
  });

  it('the clock is paused while it has its target and runs for lostTargetTicks without one', () => {
    expect(missileLifeRuns(CRUISE, true)).toBe(false);
    expect(missileLifeRuns(CRUISE, false)).toBe(true);
    expect(missileLifeAtLaunch(CRUISE, false)).toBe(1800);
    expect(missileLifeOnLostTarget(CRUISE, CRUISE.lifetimeTicks)).toBe(1800);
    expect(missileReacquires(CRUISE)).toBe(false);
  });

  it('the heat-seeker clock is unchanged', () => {
    expect(missileLifeRuns(HEAT, true)).toBe(true);
    expect(missileLifeAtLaunch(HEAT, true)).toBe(HEAT.lifetimeTicks);
    expect(missileLifeAtLaunch(HEAT, false)).toBe(HEAT.lifetimeTicks);
    expect(missileLifeOnLostTarget(HEAT, 123)).toBe(123);
    expect(missileReacquires(HEAT)).toBe(true);
  });
});
