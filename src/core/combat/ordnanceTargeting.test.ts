/**
 * Shootable missiles (plan ordnance, slice 1a): the missile id set and wire
 * schema follow the catalogue, and no existing gun mount takes ordnance.
 */
import { describe, it, expect } from 'vitest';
import { getWeapon, WEAPON_IDS, DEFAULT_MISSILE_INTERCEPT_HP, type MissileWeaponDef } from './WeaponCatalogue.js';
import { mountPriority, ORDNANCE_TARGET_CLASS } from './mountTargeting.js';
import {
  MISSILE_WEAPON_IDS,
  MissileDetonatedEventSchema,
  MissileFiredEventSchema,
  MissileWeaponIdSchema,
} from '../../shared-types/messages/missileMessages.js';

describe('missile weapon ids', () => {
  it('MISSILE_WEAPON_IDS is exactly the catalogue ids whose mode is missile', () => {
    const fromCatalogue = WEAPON_IDS.filter((id) => getWeapon(id).mode === 'missile');
    expect([...MISSILE_WEAPON_IDS].sort()).toEqual([...fromCatalogue].sort());
  });

  it('every missile def has positive intercept hp (default 1)', () => {
    expect(DEFAULT_MISSILE_INTERCEPT_HP).toBe(1);
    for (const id of MISSILE_WEAPON_IDS) {
      const def = getWeapon(id) as MissileWeaponDef;
      expect(def.interceptHp ?? DEFAULT_MISSILE_INTERCEPT_HP).toBeGreaterThan(0);
    }
  });

  it('wire schemas accept every missile id and reject a non-missile id', () => {
    for (const id of MISSILE_WEAPON_IDS) {
      expect(MissileWeaponIdSchema.safeParse(id).success).toBe(true);
      expect(MissileFiredEventSchema.safeParse({ type: 'missile_fired', missileId: 1, ownerId: 'p', x: 0, y: 0, angle: 0, weaponId: id }).success).toBe(true);
      expect(MissileDetonatedEventSchema.safeParse({ type: 'missile_detonated', missileId: 1, x: 0, y: 0, splashRadius: 4, weaponId: id, cause: 'intercepted' }).success).toBe(true);
    }
    expect(MissileWeaponIdSchema.safeParse('laser').success).toBe(false);
    expect(MissileDetonatedEventSchema.safeParse({ type: 'missile_detonated', missileId: 1, x: 0, y: 0, splashRadius: 4, weaponId: 'heat-seeker', cause: 'sweep' }).success).toBe(false);
  });
});

describe('ordnance target class', () => {
  it('every existing mount size ranks ordnance 9 (never)', () => {
    for (const size of [undefined, 'AA', 'S', 'M', 'L', 'XL'] as const) {
      expect(mountPriority(size, ORDNANCE_TARGET_CLASS)).toBe(9);
    }
  });
});
