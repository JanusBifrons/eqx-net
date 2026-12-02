/**
 * Point defence (plan ordnance 1b): the `pdc` catalogue row and the pure
 * ordnance-only rules (pointDefence.ts, mountTargeting.mountClassPriority).
 */
import { describe, expect, it } from 'vitest';
import { getWeapon, WEAPON_IDS } from './WeaponCatalogue.js';
import {
  allPointDefence, burstOpen, hasPointDefence, isOrdnanceOnlyWeapon, ORDNANCE_LOCK_SECS, PD_AIM_WANDER_RAD, PD_WALK_ON_RAD, pdAimWander, pdWalkOnBears, weaponSpreadAngle,
} from './pointDefence.js';
import { mountClassPriority, mountPriority, NEVER_PRIORITY, ORDNANCE_TARGET_CLASS, STRUCTURE_TARGET_CLASS } from './mountTargeting.js';
import type { WeaponMount } from '../../shared-types/shipKinds/types.js';

const mount = (weaponId: WeaponMount['weaponId'], size: WeaponMount['size'] = 'AA'): WeaponMount => ({
  id: 'm', localX: 0, localY: 0, baseAngle: 0, arcMin: -1, arcMax: 1, rotationSpeed: 1, weaponId, size,
} as WeaponMount);

describe('pdc catalogue row', () => {
  it('is a light, fast, ordnance-only projectile appended to WEAPON_IDS', () => {
    expect(WEAPON_IDS.indexOf('pdc')).toBe(WEAPON_IDS.indexOf('aa_bolt') + 1); // append-only order
    const w = getWeapon('pdc');
    expect(w.mode).toBe('projectile');
    if (w.mode !== 'projectile') return;
    expect(w.ordnanceOnly).toBe(true);
    expect(w.damage).toBe(1); // one round downs a 1-hp heat-seeker
    expect(w.speed).toBeGreaterThan(1500); // slow enough that a swinging tub's stream visibly bends (owner, take 4)
    expect(w.cooldownTicks).toBeLessThanOrEqual(6);
    expect(w.burst!.onTicks).toBeLessThan(w.burst!.periodTicks); // bursts, not a hose
    // PDC redo (owner 2026-12-01; take 15 "fire more frequently"): 60 rounds/s in long streams, 0.9 s of every second.
    expect(60 / w.cooldownTicks).toBe(60);
    expect(w.burst).toEqual({ onTicks: 54, periodTicks: 60 });
    expect(w.spread).toBe(0.015); // owner take 10: effective, only a few get through (a spray covers tracking lag at 4 km)
    expect(w.spread).toBeGreaterThan(0);
  });

  it('only the pdc is ordnance-only (read from the record)', () => {
    for (const id of WEAPON_IDS) expect(isOrdnanceOnlyWeapon(id), id).toBe(id === 'pdc');
    expect(isOrdnanceOnlyWeapon(undefined)).toBe(false);
  });

  it('a short fixed lock on a missile', () => {
    expect(ORDNANCE_LOCK_SECS).toBeGreaterThan(0);
    expect(ORDNANCE_LOCK_SECS).toBeLessThan(1);
  });
});

describe('point-defence mounts', () => {
  it('a PD mount ranks ordnance first and never targets a ship or structure', () => {
    const pd = mount('pdc');
    expect(mountClassPriority(pd, ORDNANCE_TARGET_CLASS)).toBe(0);
    expect(mountClassPriority(pd, STRUCTURE_TARGET_CLASS)).toBe(NEVER_PRIORITY);
    for (const cls of ['small', 'subcapital', 'small-capital', 'capital', 'salvage'] as const) {
      expect(mountClassPriority(pd, cls)).toBe(NEVER_PRIORITY);
    }
  });

  it('a gun mount keeps its size priority and still never takes ordnance', () => {
    const aa = mount('aa_bolt');
    expect(mountClassPriority(aa, ORDNANCE_TARGET_CLASS)).toBe(mountPriority('AA', ORDNANCE_TARGET_CLASS));
    expect(mountClassPriority(aa, ORDNANCE_TARGET_CLASS)).toBeGreaterThanOrEqual(NEVER_PRIORITY);
  });

  it('hasPointDefence / allPointDefence', () => {
    expect(hasPointDefence([mount('laser'), mount('pdc')])).toBe(true);
    expect(hasPointDefence([mount('laser')])).toBe(false);
    expect(allPointDefence([mount('pdc'), mount('pdc')])).toBe(true);
    expect(allPointDefence([mount('pdc'), mount('laser')])).toBe(false);
    expect(allPointDefence([])).toBe(false);
  });
});

describe('bursts and spread', () => {
  it('a burst is open onTicks of every periodTicks; phases stagger mounts', () => {
    const w = getWeapon('pdc');
    const b = w.burst!;
    let open = 0;
    for (let t = 0; t < b.periodTicks; t++) if (burstOpen(w, t, 0)) open++;
    expect(open).toBe(b.onTicks);
    let differ = false;
    for (let t = 0; t < b.periodTicks; t++) if (burstOpen(w, t, 0) !== burstOpen(w, t, 1)) differ = true;
    expect(differ).toBe(true);
    expect(burstOpen(getWeapon('laser'), 12345, 3)).toBe(true); // no burst ⇒ always open
  });

  it('spread is deterministic, inside ±spread, and 0 for a weapon without one', () => {
    const w = getWeapon('pdc');
    const s = w.spread!;
    for (let i = 0; i < 50; i++) {
      const a = weaponSpreadAngle(w, i);
      expect(Math.abs(a)).toBeLessThanOrEqual(s);
      expect(weaponSpreadAngle(w, i)).toBe(a);
    }
    expect(weaponSpreadAngle(getWeapon('laser'), 7)).toBe(0);
  });
});

describe("walking the stream on", () => {
  it("fires within a few degrees of the lead bearing, across the wrap, and not beyond", () => {
    expect(PD_WALK_ON_RAD).toBeGreaterThan(0.03); // wider than the spread: it fires while still swinging
    expect(PD_WALK_ON_RAD).toBeLessThan(0.3); // still pointed at the missile, not hosing the sky
    expect(pdWalkOnBears(1, 1)).toBe(true);
    expect(pdWalkOnBears(1, 1 + PD_WALK_ON_RAD * 0.9)).toBe(true);
    expect(pdWalkOnBears(1, 1 - PD_WALK_ON_RAD * 1.1)).toBe(false);
    expect(pdWalkOnBears(Math.PI - 0.01, -Math.PI + 0.01)).toBe(true);
  });
});

describe('the point-defence gunner tracking error', () => {
  it('drifts within its bound, slowly, and differs per gun', () => {
    let lo = 0, hi = 0, maxStep = 0;
    for (let t = 0; t < 3600; t++) {
      const a = pdAimWander(0, t);
      expect(Math.abs(a)).toBeLessThanOrEqual(PD_AIM_WANDER_RAD);
      lo = Math.min(lo, a); hi = Math.max(hi, a);
      maxStep = Math.max(maxStep, Math.abs(pdAimWander(0, t + 1) - a));
    }
    // It really wanders (not aimbot) over most of its range, both ways...
    expect(hi).toBeGreaterThan(PD_AIM_WANDER_RAD * 0.6);
    expect(lo).toBeLessThan(-PD_AIM_WANDER_RAD * 0.6);
    // ...smoothly: a drift, not per-tick jitter.
    expect(maxStep).toBeLessThan(PD_AIM_WANDER_RAD * 0.1);
    // Narrower than the walk-on cone, so a drifting gun still fires.
    expect(PD_AIM_WANDER_RAD).toBeLessThan(PD_WALK_ON_RAD / 4);
    expect(pdAimWander(0, 100)).not.toBeCloseTo(pdAimWander(1, 100), 3);
    expect(pdAimWander(2, 77)).toBe(pdAimWander(2, 77));
  });
});
