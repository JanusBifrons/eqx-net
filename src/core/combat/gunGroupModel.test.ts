import { describe, it, expect } from 'vitest';
import { gunGroupModel } from './gunGroupModel.js';
import { mountWeaponReach } from './mountReach.js';
import { getShipKind, SHIP_KINDS_LIST } from '../../shared-types/shipKinds.js';
import { resolveInstanceMounts, resolveSlotMounts } from '../../shared-types/shipKinds/slots.js';

describe('gunGroupModel', () => {
  it('one group per slot: reach is the max mountWeaponReach, colour is slot.colour ?? index', () => {
    for (const id of ['gunship', 'fighter', 'interceptor']) {
      const kind = getShipKind(id);
      const model = gunGroupModel(kind);
      const slots = kind.slots ?? [];
      expect(model.groups.length).toBe(slots.length);
      slots.forEach((slot, si) => {
        const g = model.groups[si]!;
        const mounts = resolveSlotMounts(kind, slot.id);
        expect(g.slotId).toBe(slot.id);
        expect(g.colour).toBe(slot.colour ?? si);
        expect(g.reach).toBe(Math.max(0, ...mounts.map((m) => mountWeaponReach(m))));
        expect(g.slotMounts).toEqual(mounts);
      });
    }
  });

  it('gunship fore/aft: membership, instance indices and arc geometry', () => {
    const kind = getShipKind('gunship');
    const model = gunGroupModel(kind);
    const inst = resolveInstanceMounts(kind, undefined);
    expect(model.groups.map((g) => g.colour)).toEqual([0, 1]);
    expect(model.groups[0]!.mounts.map((m) => m.mount.id)).toEqual(['forward']);
    expect(model.groups[1]!.mounts.map((m) => m.mount.id)).toEqual(['rear']);
    for (const g of model.groups) {
      g.mounts.forEach((gm, mi) => {
        expect(inst[gm.index]).toBe(gm.mount);
        expect(gm.ordinal).toBe(mi);
        expect(gm.baseAngle).toBe(gm.mount.baseAngle);
        expect(gm.arcMin).toBe(gm.mount.arcMin);
        expect(gm.arcMax).toBe(gm.mount.arcMax);
      });
    }
    expect(model.latent.length).toBe(0);
  });

  it('activated latent mounts join no group; they are listed in latent after the base mounts', () => {
    const kind = getShipKind('fighter');
    const latentId = kind.latentMounts![0]!.id;
    const activated = [{ slotId: latentId, weaponId: 'laser' }];
    const model = gunGroupModel(kind, activated);
    const inst = resolveInstanceMounts(kind, activated);
    expect(model.latent.length).toBe(1);
    expect(model.latent[0]!.index).toBe(kind.mounts!.length);
    expect(model.latent[0]!.mount.id).toBe(latentId);
    expect(inst[model.latent[0]!.index]!.id).toBe(latentId);
    for (const g of model.groups) for (const gm of g.mounts) expect(gm.mount.id).not.toBe(latentId);
    expect(model.groups).toEqual(gunGroupModel(kind).groups);
  });

  it('caches per kind + activation signature', () => {
    const kind = getShipKind('fighter');
    expect(gunGroupModel(kind)).toBe(gunGroupModel(kind));
    expect(gunGroupModel(kind, [])).toBe(gunGroupModel(kind));
    const latentId = kind.latentMounts![0]!.id;
    const a = gunGroupModel(kind, [{ slotId: latentId, weaponId: 'laser' }]);
    expect(gunGroupModel(kind, [{ slotId: latentId, weaponId: 'laser' }])).toBe(a);
    expect(a).not.toBe(gunGroupModel(kind));
    expect(gunGroupModel(getShipKind('gunship'))).not.toBe(gunGroupModel(kind));
  });
  // Owner 2026-11-28: capital AA covers the whole ship and a bit beyond (a
  // battleship is ~2.9 km long), so every capital's AA group reaches 3 km,
  // while the fighter's bolt (the same 40 mm look) keeps its 1.4 km.
  it('every capital AA group reaches ~3 km; the fighter gun keeps its ~1.4 km', () => {
    const bb = gunGroupModel(getShipKind('battleship'));
    expect(bb.groups.find((g) => g.slotId === 'aa')!.reach).toBeCloseTo(3000, -1);
    const capitals = SHIP_KINDS_LIST.filter((k) => k.sizeClass === 'capital');
    let checked = 0;
    for (const kind of capitals) {
      const aa = gunGroupModel(kind).groups.find((g) => g.slotId === 'aa');
      if (!aa || aa.mounts.length === 0) continue;
      expect(aa.reach, kind.id).toBeCloseTo(3000, -1);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(5);
    const fighter = gunGroupModel(getShipKind('fighter'));
    for (const g of fighter.groups) expect(g.reach).toBeCloseTo(1428, -1);
  });
});
