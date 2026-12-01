/**
 * Point defence (plan ordnance 1b): the `pdc` catalogue row and the pure
 * ordnance-only rules (pointDefence.ts, mountTargeting.mountClassPriority).
 */
import { describe, expect, it } from 'vitest';
import { getWeapon, WEAPON_IDS } from './WeaponCatalogue.js';
import {
  allPointDefence, burstOpen, hasPointDefence, isOrdnanceOnlyWeapon, ORDNANCE_LOCK_SECS, weaponSpreadAngle,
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
    expect(w.speed).toBeGreaterThan(2000);
    expect(w.cooldownTicks).toBeLessThanOrEqual(6);
    expect(w.burst!.onTicks).toBeLessThan(w.burst!.periodTicks); // bursts, not a hose
    // PDC redo (owner 2026-12-01): 30 rounds/s in long streams, 0.75 s of every second.
    expect(60 / w.cooldownTicks).toBe(30);
    expect(w.burst).toEqual({ onTicks: 45, periodTicks: 60 });
    expect(w.spread).toBe(0.03);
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
