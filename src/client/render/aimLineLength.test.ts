import { describe, it, expect } from 'vitest';
import { aimLineLengthForMount } from './aimLineLength.js';
import { getShipKind, SHIP_KINDS_LIST } from '../../shared-types/shipKinds.js';
import { shellViewHalfExtent } from '../../shared-types/shipScale/tuning.js';
import { mountWeaponReach } from '../../core/combat/mountReach.js';
import { getWeapon, type HitscanWeaponDef } from '../../core/combat/WeaponCatalogue.js';

/** R2.14 — the aim-line preview length must track the mount's bound weapon's
 *  effective reach, NOT a hardcoded 500. */
describe('aimLineLengthForMount (R2.14)', () => {
  it('an interceptor beam mount draws to its hitscan range, not the old 500', () => {
    const interceptor = getShipKind('interceptor');
    const mount = interceptor.mounts[0]!;
    const def = getWeapon(mount.weaponId) as HitscanWeaponDef;
    expect(def.mode).toBe('hitscan');
    // The line is the weapon's actual reach (hitscan range), e.g. 250…
    expect(aimLineLengthForMount(mount)).toBeCloseTo(def.range, 6);
    // …and crucially shorter than the old hardcoded 500 (the reported bug).
    expect(aimLineLengthForMount(mount)).toBeLessThan(500);
  });

  it('matches weaponAutoFireRange for every gameplay mount kind', () => {
    for (const kindId of ['fighter', 'interceptor', 'missile-frigate'] as const) {
      const kind = getShipKind(kindId);
      for (const mount of kind.mounts) {
        const def = getWeapon(mount.weaponId);
        // Hitscan → range; projectile → 0.85×; missile → 0.5×. All finite + > 0.
        const len = aimLineLengthForMount(mount);
        expect(len).toBeGreaterThan(0);
        expect(Number.isFinite(len)).toBe(true);
        if (def.mode === 'hitscan') expect(len).toBeCloseTo(def.range, 6);
      }
    }
  });

  // Bigger sectors Z6: the cruise missile's reach is the sector's diagonal
  // (`SECTOR_SPAN_REACH`, ~5,657 km at the default 10x), and its dashed guide
  // (one dash per 10 u) was drawn all the way: ~565,000 dashes per rack, which
  // froze the page for tens of seconds on a missile frigate's first frame
  // (e2e auto-fire-multitouch never left "Placing your ship"). The guide only
  // has to run past the edge of the widest view any pilot can pull out to.
  it('a whole-sector reach (cruise missile) is drawn only to the widest view, at any sector size', () => {
    const rack = getShipKind('missile-frigate').mounts.find((m) => m.weaponId === 'cruise-missile')!;
    expect(rack, 'the missile frigate carries a cruise rack').toBeDefined();
    let widest = 0;
    for (const k of SHIP_KINDS_LIST) widest = Math.max(widest, shellViewHalfExtent(k) * Math.SQRT2);
    expect(mountWeaponReach(rack), 'the rack reaches the whole sector').toBeGreaterThan(widest);
    expect(aimLineLengthForMount(rack)).toBeCloseTo(widest, 6);
    // Bounded: a few thousand dashes, not hundreds of thousands.
    expect(aimLineLengthForMount(rack) / 10).toBeLessThan(20_000);
  });
});
