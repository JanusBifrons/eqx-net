import { describe, it, expect } from 'vitest';
import {
  SHIP_KINDS,
  SHIP_KINDS_LIST,
  GAMEPLAY_SHIP_KINDS_LIST,
  DEFAULT_SHIP_KIND,
  SHIP_KIND_CATALOGUE_VERSION,
  ShipKindSchema,
  ShipShapeSchema,
  WeaponMountSchema,
  WeaponSlotSchema,
  MountWeaponIdSchema,
  getShipKind,
  isShipKindId,
  shipKindFromIndex,
  shipKindToIndex,
} from '../../src/shared-types/shipKinds.js';
import { WEAPON_IDS } from '../../src/core/combat/WeaponCatalogue.js';
import {
  NOSE_TURRET_HALF_ARC,
  NOSE_TURRET_SLEW_HEAVY,
  NOSE_TURRET_SLEW_LIGHT,
} from '../../src/shared-types/shipKinds/types.js';

describe('shipKinds catalogue', () => {
  it('has at least three kinds with stable ids', () => {
    expect(SHIP_KINDS_LIST.length).toBeGreaterThanOrEqual(3);
    expect(Object.keys(SHIP_KINDS)).toEqual(expect.arrayContaining(['fighter', 'scout', 'heavy']));
  });

  it('exposes the catalogue default at the front of the list (so "first kind" == default)', () => {
    expect(SHIP_KINDS_LIST[0]!.id).toBe(DEFAULT_SHIP_KIND);
  });

  it('every record passes its own zod schema', () => {
    for (const kind of SHIP_KINDS_LIST) {
      expect(() => ShipKindSchema.parse(kind)).not.toThrow();
    }
  });

  it('physics fields are in plausible ranges', () => {
    for (const kind of SHIP_KINDS_LIST) {
      expect(kind.thrustImpulse).toBeGreaterThan(0);
      expect(kind.boostMultiplier).toBeGreaterThanOrEqual(1);
      expect(kind.linearDamping).toBeGreaterThanOrEqual(0);
      expect(kind.lateralGrip).toBeGreaterThanOrEqual(0);
      expect(kind.lateralGrip).toBeLessThanOrEqual(1);
      expect(kind.maxAngvel).toBeGreaterThan(0);
      expect(kind.maxSpeed).toBeGreaterThan(0);
      expect(kind.radius).toBeGreaterThan(0);
      expect(kind.maxHealth).toBeGreaterThan(0);
    }
  });

  it('drone AI thrust is a meaningful fraction of the player thrust — drones do not crawl (P3.11b)', () => {
    // P3.11b: ai.thrust was ~0.1× the player `thrustImpulse`, so a pursuing
    // drone's terminal speed was ~1/8 the player's and it "barely moved". The
    // AI-impulse path bypasses the maxSpeed clamp, so terminal pursuit speed
    // ≈ 60 × ai.thrust / linearDamping — the ratio to player thrust is the
    // load-bearing knob. Locked at ≥ 0.35× (set to ≈0.45×) so a future retune
    // can't crater it again. The standoff cap + brake still settle the drone
    // in weapons range (HostileDroneBehaviour); this only fixes the FAR phase.
    for (const id of ['fighter', 'scout', 'heavy', 'interceptor', 'gunship', 'missile-frigate'] as const) {
      const k = SHIP_KINDS[id];
      const ratio = k.ai.thrust / k.thrustImpulse;
      expect(ratio, `${id} ai.thrust/thrustImpulse (${k.ai.thrust}/${k.thrustImpulse})`).toBeGreaterThanOrEqual(0.35);
    }
  });

  it('Heavy has the highest top speed (boosted terminal); Scout has the lowest', () => {
    // Boosted terminal velocity = thrust * boost / (1 - e^(-d/60))
    const terminal = (k: typeof SHIP_KINDS.fighter): number =>
      (k.thrustImpulse * k.boostMultiplier) / (1 - Math.exp(-k.linearDamping / 60));
    const scout = terminal(SHIP_KINDS.scout);
    const heavy = terminal(SHIP_KINDS.heavy);
    const fighter = terminal(SHIP_KINDS.fighter);
    expect(heavy).toBeGreaterThan(fighter);
    expect(fighter).toBeGreaterThan(scout);
  });

  it('Scout has the highest yaw rate; Heavy the lowest', () => {
    expect(SHIP_KINDS.scout.maxAngvel).toBeGreaterThan(SHIP_KINDS.fighter.maxAngvel);
    expect(SHIP_KINDS.fighter.maxAngvel).toBeGreaterThan(SHIP_KINDS.heavy.maxAngvel);
  });

  it('Heavy has the most hull; Scout the least', () => {
    expect(SHIP_KINDS.heavy.maxHealth).toBeGreaterThan(SHIP_KINDS.fighter.maxHealth);
    expect(SHIP_KINDS.fighter.maxHealth).toBeGreaterThan(SHIP_KINDS.scout.maxHealth);
  });
});

describe('ShipShapeSchema — discriminated union (composite-ships Phase 0)', () => {
  it('parses a polygon shape fixture', () => {
    const polygon = {
      kind: 'polygon' as const,
      points: [[0, -10], [10, 10], [-10, 10]] as [number, number][],
      color: 0x00ff88,
      scale: 1,
    };
    const result = ShipShapeSchema.safeParse(polygon);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.kind).toBe('polygon');
  });

  it('parses a minimal composite shape fixture', () => {
    const composite = {
      kind: 'composite' as const,
      scale: 1,
      hull: [[0, -10], [10, 10], [-10, 10]] as [number, number][],
      parts: [
        { points: [[0, -10], [10, 10], [-10, 10]] as [number, number][], color: 0x00ff88, offsetX: 0, offsetY: 0 },
      ],
    };
    const result = ShipShapeSchema.safeParse(composite);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.kind).toBe('composite');
  });

  it('every shipped kind parses as a valid shape; havok, the loot pod and the capital class are composite', () => {
    for (const kind of SHIP_KINDS_LIST) {
      const result = ShipShapeSchema.safeParse(kind.shape);
      expect(result.success, `${kind.id} shape parses`).toBe(true);
      // Phase 1: havok is the first (and only) composite kind; the original
      // eight stay polygon (the union is otherwise additive).
      // cargo-pod: P1a loot pod (one silhouette per glow tier); capitals: WW2
      // deck-plan hulls built from parts (capital-ship R&D).
      const expected = kind.id === 'havok' || kind.id === 'cargo-pod' || kind.id === 'mining-skiff' || kind.sizeClass === 'capital' ? 'composite' : 'polygon';
      expect(kind.shape.kind, `${kind.id} shape kind`).toBe(expected);
    }
  });

  it('rejects a shape with an unknown discriminant', () => {
    expect(ShipShapeSchema.safeParse({ kind: 'sprite', points: [], color: 0 }).success).toBe(false);
  });

  it('rejects a composite with an empty parts list', () => {
    const result = ShipShapeSchema.safeParse({
      kind: 'composite',
      scale: 1,
      hull: [[0, -10], [10, 10], [-10, 10]],
      parts: [],
    });
    expect(result.success).toBe(false);
  });
});

describe('getShipKind / isShipKindId', () => {
  it('isShipKindId narrows known ids', () => {
    expect(isShipKindId('fighter')).toBe(true);
    expect(isShipKindId('scout')).toBe(true);
    expect(isShipKindId('heavy')).toBe(true);
    expect(isShipKindId('garbage')).toBe(false);
    expect(isShipKindId('')).toBe(false);
  });

  it('getShipKind falls back to the catalogue default on unknown / nullish input', () => {
    expect(getShipKind('garbage').id).toBe(DEFAULT_SHIP_KIND);
    expect(getShipKind(null).id).toBe(DEFAULT_SHIP_KIND);
    expect(getShipKind(undefined).id).toBe(DEFAULT_SHIP_KIND);
    expect(getShipKind('').id).toBe(DEFAULT_SHIP_KIND);
  });

  it('getShipKind returns the exact catalogue record for a known id', () => {
    expect(getShipKind('scout')).toBe(SHIP_KINDS.scout);
    expect(getShipKind('heavy')).toBe(SHIP_KINDS.heavy);
  });
});

describe('weapon mounts + slots (Phase 1, 2026-05-11)', () => {
  it('every catalogue kind defines at least one mount and one slot', () => {
    for (const kind of SHIP_KINDS_LIST) {
      if (kind.id === 'cargo-pod') continue; // a loot pod, not a combatant (never spawned as a drone)
      expect(kind.mounts, `${kind.id} mounts`).toBeDefined();
      expect(kind.slots, `${kind.id} slots`).toBeDefined();
      expect(kind.mounts!.length).toBeGreaterThanOrEqual(1);
      expect(kind.slots!.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('nose-gun kinds carry a small-arc nose turret at the legacy forward spot + primary slot', () => {
    // Owner 2026-11-14 ("make them real turrets", then "don't retune anything
    // except giving them a small arc"): the forward mount keeps its spot,
    // weapon and chin-gun art, and gains one shared ±20° arc plus the slew of
    // the existing turret kinds (interceptor 4 rad/s for fighter-sized hulls,
    // gunship 3 rad/s for heavier ones).
    const expected = {
      fighter: ['laser', NOSE_TURRET_SLEW_LIGHT],
      scout: ['laser', NOSE_TURRET_SLEW_LIGHT],
      heavy: ['laser', NOSE_TURRET_SLEW_HEAVY],
      'robot-square': ['laser', NOSE_TURRET_SLEW_LIGHT],
      'robot-circle': ['charge-laser', NOSE_TURRET_SLEW_LIGHT],
      'robot-hexagon': ['heat-seeker', NOSE_TURRET_SLEW_HEAVY],
    } as const;
    expect(NOSE_TURRET_HALF_ARC).toBeCloseTo(Math.PI / 9, 12);
    for (const [id, [weaponId, slew]] of Object.entries(expected)) {
      const kind = SHIP_KINDS[id as keyof typeof expected];
      expect(kind.mounts).toHaveLength(1);
      const mount = kind.mounts![0]!;
      expect(mount).toMatchObject({
        id: 'forward',
        localX: 0,
        localY: 0,
        baseAngle: 0,
        arcMin: -NOSE_TURRET_HALF_ARC,
        arcMax: NOSE_TURRET_HALF_ARC,
        rotationSpeed: slew,
        weaponId,
      });
      expect(kind.slots).toHaveLength(1);
      const slot = kind.slots![0]!;
      expect(slot.id).toBe('primary');
      expect(slot.mountIds).toEqual(['forward']);
    }
  });

  it('per-kind weapon assignment matches the loadout design (§2)', () => {
    // The single source of truth for "which ship fires what". Every mount in
    // a gameplay kind fires its bound weapon; the server ignores the client's
    // requested weapon (locked at the fire-path level by the integration test).
    const weaponOf = (id: keyof typeof SHIP_KINDS): Set<string> =>
      new Set((SHIP_KINDS[id].mounts ?? []).map((m) => m.weaponId));
    expect(weaponOf('scout')).toEqual(new Set(['laser']));
    expect(weaponOf('fighter')).toEqual(new Set(['laser']));
    expect(weaponOf('heavy')).toEqual(new Set(['laser']));
    expect(weaponOf('gunship')).toEqual(new Set(['laser']));
    expect(weaponOf('interceptor')).toEqual(new Set(['hitscan']));
    // exp/fire-control: the frigate gained a point-defence laser turret.
    expect(weaponOf('missile-frigate')).toEqual(new Set(['cruise-missile', 'pdc'])); // cruise racks (ordnance cruise 4); its pd turret is a PDC (ordnance 1b)
  });

  it('every gameplay kind defines a positive energy pool + regen rate (§3)', () => {
    for (const id of ['fighter', 'scout', 'heavy', 'interceptor', 'gunship', 'missile-frigate'] as const) {
      const k = SHIP_KINDS[id];
      expect(k.energyMax, `${id} energyMax`).toBeGreaterThan(0);
      expect(k.energyRegenRate, `${id} energyRegenRate`).toBeGreaterThan(0);
    }
  });

  it('MountWeaponIdSchema accepts exactly the ids in WEAPON_IDS (parity with WeaponCatalogue)', () => {
    for (const id of WEAPON_IDS) {
      expect(MountWeaponIdSchema.safeParse(id).success).toBe(true);
    }
    // Anything not in WEAPON_IDS should be rejected — this assertion will
    // catch a new weapon added to the catalogue that wasn't mirrored into
    // the mount schema.
    const accepted = MountWeaponIdSchema.options;
    expect([...accepted].sort()).toEqual([...WEAPON_IDS].sort());
  });

  it('WeaponMountSchema rejects arcMax < arcMin', () => {
    const result = WeaponMountSchema.safeParse({
      id: 'bad',
      localX: 0,
      localY: 0,
      baseAngle: 0,
      arcMin: 0.5,
      arcMax: -0.5,
      rotationSpeed: 0,
      weaponId: 'hitscan',
    });
    expect(result.success).toBe(false);
  });

  it('WeaponSlotSchema requires at least one mount id', () => {
    expect(
      WeaponSlotSchema.safeParse({ id: 'primary', displayName: 'Primary', mountIds: [] }).success,
    ).toBe(false);
  });

  it('ShipKindSchema rejects duplicate mount ids', () => {
    const result = ShipKindSchema.safeParse({
      ...SHIP_KINDS.fighter,
      mounts: [
        { id: 'forward', localX: 0, localY: 0, baseAngle: 0, arcMin: 0, arcMax: 0, rotationSpeed: 0, weaponId: 'hitscan' },
        { id: 'forward', localX: 2, localY: 0, baseAngle: 0, arcMin: 0, arcMax: 0, rotationSpeed: 0, weaponId: 'hitscan' },
      ],
      slots: [{ id: 'primary', displayName: 'Primary', mountIds: ['forward'] }],
    });
    expect(result.success).toBe(false);
  });

  it('ShipKindSchema rejects a slot referencing an unknown mount', () => {
    const result = ShipKindSchema.safeParse({
      ...SHIP_KINDS.fighter,
      mounts: [{ id: 'forward', localX: 0, localY: 0, baseAngle: 0, arcMin: 0, arcMax: 0, rotationSpeed: 0, weaponId: 'hitscan' }],
      slots: [{ id: 'primary', displayName: 'Primary', mountIds: ['ghost'] }],
    });
    expect(result.success).toBe(false);
  });

  it('ShipKindSchema rejects a mount that is in two slots', () => {
    const result = ShipKindSchema.safeParse({
      ...SHIP_KINDS.fighter,
      mounts: [{ id: 'forward', localX: 0, localY: 0, baseAngle: 0, arcMin: 0, arcMax: 0, rotationSpeed: 0, weaponId: 'hitscan' }],
      slots: [
        { id: 'primary', displayName: 'Primary', mountIds: ['forward'] },
        { id: 'secondary', displayName: 'Secondary', mountIds: ['forward'] },
      ],
    });
    expect(result.success).toBe(false);
  });

  it('ShipKindSchema rejects a mount with no owning slot', () => {
    const result = ShipKindSchema.safeParse({
      ...SHIP_KINDS.fighter,
      mounts: [
        { id: 'forward', localX: 0, localY: 0, baseAngle: 0, arcMin: 0, arcMax: 0, rotationSpeed: 0, weaponId: 'hitscan' },
        { id: 'orphan',  localX: 2, localY: 0, baseAngle: 0, arcMin: 0, arcMax: 0, rotationSpeed: 0, weaponId: 'hitscan' },
      ],
      slots: [{ id: 'primary', displayName: 'Primary', mountIds: ['forward'] }],
    });
    expect(result.success).toBe(false);
  });

  it('ShipKindSchema rejects mounts present without slots (or vice versa)', () => {
    // mounts without slots
    const noSlots = ShipKindSchema.safeParse({
      ...SHIP_KINDS.fighter,
      mounts: [{ id: 'forward', localX: 0, localY: 0, baseAngle: 0, arcMin: 0, arcMax: 0, rotationSpeed: 0, weaponId: 'hitscan' }],
      slots: undefined,
    });
    expect(noSlots.success).toBe(false);
    // slots without mounts
    const noMounts = ShipKindSchema.safeParse({
      ...SHIP_KINDS.fighter,
      mounts: undefined,
      slots: [{ id: 'primary', displayName: 'Primary', mountIds: ['forward'] }],
    });
    expect(noMounts.success).toBe(false);
  });
});

describe('shipKindToIndex / shipKindFromIndex round-trip (swarm wire format)', () => {
  it('round-trips every kind in the catalogue', () => {
    for (const kind of SHIP_KINDS_LIST) {
      expect(shipKindFromIndex(shipKindToIndex(kind.id))).toBe(kind.id);
    }
  });

  it('shipKindFromIndex falls back to the catalogue default on out-of-range input', () => {
    expect(shipKindFromIndex(255)).toBe(DEFAULT_SHIP_KIND);
    expect(shipKindFromIndex(-1)).toBe(DEFAULT_SHIP_KIND);
  });

  it('catalogue order is fighter -> scout -> heavy -> interceptor -> gunship -> missile-frigate (wire-format-stable)', () => {
    // Wire format encodes drone kinds as a u8 index into SHIP_KINDS_LIST.
    // Reordering this list breaks decode for any in-flight swarm packet, so
    // the expected order is locked in by this test. Append-only is safe.
    expect(shipKindToIndex('fighter')).toBe(0);
    expect(shipKindToIndex('scout')).toBe(1);
    expect(shipKindToIndex('heavy')).toBe(2);
    expect(shipKindToIndex('interceptor')).toBe(3);
    expect(shipKindToIndex('gunship')).toBe(4);
    expect(shipKindToIndex('missile-frigate')).toBe(5);
  });
});

describe('multi-mount kinds (Phase 3, 2026-05-11)', () => {
  it('interceptor has two wing mounts in a single primary slot, both arc-rotating', () => {
    const k = SHIP_KINDS.interceptor;
    expect(k.mounts).toHaveLength(2);
    const wingL = k.mounts!.find((m) => m.id === 'wing-l')!;
    const wingR = k.mounts!.find((m) => m.id === 'wing-r')!;
    // Mirrored offsets across the centreline (port and starboard).
    expect(wingL.localX).toBe(-wingR.localX);
    expect(wingL.localY).toBe(wingR.localY);
    // Both fire forward (baseAngle 0) with symmetric arc and matching slew
    // speeds — same hardpoint type, just mirrored. Phase 4b.1 (2026-05-11)
    // promoted the arcs from zero to ±30° once the rotation runtime spec
    // landed in WeaponMountController.
    for (const m of [wingL, wingR]) {
      expect(m.baseAngle).toBe(0);
      expect(m.arcMin).toBeCloseTo(-Math.PI / 6, 9);
      expect(m.arcMax).toBeCloseTo(Math.PI / 6, 9);
      expect(m.rotationSpeed).toBeGreaterThan(0);
      expect(m.weaponId).toBe('hitscan');
    }
    expect(k.slots).toHaveLength(1);
    expect(k.slots![0]!.id).toBe('primary');
    expect(k.slots![0]!.mountIds).toEqual(['wing-l', 'wing-r']);
  });

  it('gunship has a forward and a rear mount; rear fires backward with a wider arc', () => {
    const k = SHIP_KINDS.gunship;
    expect(k.mounts).toHaveLength(2);
    const forward = k.mounts!.find((m) => m.id === 'forward')!;
    const rear = k.mounts!.find((m) => m.id === 'rear')!;
    expect(forward.baseAngle).toBe(0);
    expect(rear.baseAngle).toBeCloseTo(Math.PI, 6);
    // Mount positions are GAME space (+y is forward): the fire code rotates
    // them by the ship angle with forward = (-sin, cos). So the forward mount
    // sits toward the nose (+y) and the rear toward the tail. (Pre-T3 this test
    // assumed Pixi-up and locked them swapped: each turret fired across its own
    // hull.)
    expect(forward.localY).toBeGreaterThan(0);
    expect(rear.localY).toBeLessThan(forward.localY);
    // Forward mount has a smaller arc than the rear (the rear is the wide
    // sweep that covers the gunship's blind sides while the body cruises).
    expect(rear.arcMax - rear.arcMin).toBeGreaterThan(forward.arcMax - forward.arcMin);
    // Both mounts rotate at the same speed (single chassis hardware).
    expect(forward.rotationSpeed).toBe(rear.rotationSpeed);
    expect(forward.rotationSpeed).toBeGreaterThan(0);
    // exp/fire-control: fore and aft are independent weapon groups.
    expect(k.slots).toHaveLength(2);
    expect(k.slots!.map((s) => s.mountIds)).toEqual([['forward'], ['rear']]);
  });

  it('Heavy is still the deepest hull (multi-mount kinds slot between)', () => {
    // Lock the relative ordering so a future tuning pass doesn't accidentally
    // make gunship beefier than heavy or interceptor frailer than scout.
    expect(SHIP_KINDS.heavy.maxHealth).toBeGreaterThan(SHIP_KINDS.gunship.maxHealth);
    expect(SHIP_KINDS.gunship.maxHealth).toBeGreaterThan(SHIP_KINDS.fighter.maxHealth);
    expect(SHIP_KINDS.fighter.maxHealth).toBeGreaterThan(SHIP_KINDS.interceptor.maxHealth);
    expect(SHIP_KINDS.interceptor.maxHealth).toBeGreaterThan(SHIP_KINDS.scout.maxHealth);
  });
});

describe('engineeringOnly flag — keep test fixtures out of galaxy spawn pool (capture ilhqk6)', () => {
  it('crossguard is marked engineeringOnly', () => {
    expect(SHIP_KINDS.crossguard.engineeringOnly).toBe(true);
  });

  it('el (L-Frame) is marked engineeringOnly', () => {
    expect(SHIP_KINDS.el.engineeringOnly).toBe(true);
  });

  it('regular gameplay kinds are NOT engineeringOnly', () => {
    for (const id of ['fighter', 'scout', 'heavy', 'interceptor', 'gunship', 'missile-frigate'] as const) {
      expect(SHIP_KINDS[id].engineeringOnly).toBeFalsy();
    }
  });

  it('GAMEPLAY_SHIP_KINDS_LIST excludes every engineeringOnly kind', () => {
    for (const k of GAMEPLAY_SHIP_KINDS_LIST) {
      expect(k.engineeringOnly).toBeFalsy();
    }
    for (const k of SHIP_KINDS_LIST) {
      if (k.engineeringOnly) {
        expect(GAMEPLAY_SHIP_KINDS_LIST.find((g) => g.id === k.id)).toBeUndefined();
      }
    }
  });

  it('GAMEPLAY_SHIP_KINDS_LIST is non-empty and contains fighter (the default)', () => {
    expect(GAMEPLAY_SHIP_KINDS_LIST.length).toBeGreaterThan(0);
    expect(GAMEPLAY_SHIP_KINDS_LIST.find((k) => k.id === DEFAULT_SHIP_KIND)).toBeDefined();
  });
});

describe('havok composite kind — catalogue registration (composite-ships Phase 1)', () => {
  it('SHIP_KINDS_LIST now ends with havok (append-only)', () => {
    expect(SHIP_KINDS_LIST[8]!.id).toBe('havok'); // index 8 is wire-stable; robots append after (allegiances P0)
  });

  it('SHIP_KIND_CATALOGUE_VERSION is bumped to 27 (energy pool x2; 26 = nose guns become small-arc turrets, owner 2026-11-14; 25 = arcade handling + toughness layer, owner 2026-11-13: "make it more like micro machines and make fights a bit longer"; 24 = fire-control weapon groups + frigate PD turret; 23 = capital AA mounts + realistic reloads; 22 = capital naval guns, turret rates + spacing; 21 = capital flat transom; 20 = turrets T3: gunship mounts moved to nose / tail; 19 = P3c orb charge-laser mount; 18 = P3b robot-harvester)', () => {
    expect(SHIP_KIND_CATALOGUE_VERSION).toBe(33); // 33 = torpedo bomber appended; 32 = missile frigate racks carry cruise missiles; 31 = mining skiff appended (2026-11-20)
  });

  it('HAVOK is registered in SHIP_KINDS and parses its own schema', () => {
    expect(SHIP_KINDS.havok).toBeDefined();
    expect(() => ShipKindSchema.parse(SHIP_KINDS.havok)).not.toThrow();
  });

  it('HAVOK shape is composite with 23 parts (7 silhouettes + 16 detail shapes) and a hull', () => {
    const shape = SHIP_KINDS.havok.shape;
    expect(shape.kind).toBe('composite');
    if (shape.kind !== 'composite') return;
    // 7 primary-filled component silhouettes (2 rear wings, 2 wings, 2 pads,
    // 1 cockpit) + 16 secondary detail shapes ported from each component's
    // draw() (strips, wing circles, cockpit tip/strip/dome/tail).
    expect(shape.parts).toHaveLength(23);
    expect(shape.hull.length).toBeGreaterThanOrEqual(3);
  });

  it('havok round-trips through the swarm wire index at the end of the list', () => {
    expect(shipKindToIndex('havok')).toBe(8);
    expect(shipKindFromIndex(shipKindToIndex('havok'))).toBe('havok');
  });
});

describe('torpedo bomber (plan ordnance 3c)', () => {
  it('is appended after the mining skiff (wire-stable) and round-trips the swarm index', () => {
    const skiff = shipKindToIndex('mining-skiff');
    expect(shipKindToIndex('torpedo-bomber')).toBe(skiff + 1);
    expect(shipKindFromIndex(skiff + 1)).toBe('torpedo-bomber');
  });

  it('carries two L torpedo tubs FIRST (the AI flies it as a torpedo boat) and a nose laser', () => {
    const k = SHIP_KINDS['torpedo-bomber'];
    expect(ShipKindSchema.safeParse(k).success).toBe(true);
    expect(k.mounts!.map((m) => m.weaponId)).toEqual(['torpedo', 'torpedo', 'laser']);
    expect(k.mounts!.slice(0, 2).every((m) => m.size === 'L')).toBe(true);
  });
});

describe('mining skiff — small mining ship (playable base loop job 1D)', () => {
  it('mining skiff is appended after the barge (wire-stable) and round-trips the swarm index', () => {
    const barge = shipKindToIndex('barge');
    expect(shipKindToIndex('mining-skiff')).toBe(barge + 1);
    expect(shipKindFromIndex(barge + 1)).toBe('mining-skiff');
  });

  it('mining skiff carries a mining laser and tractors on S mounts, a hold for several chunks, and is owned-only', () => {
    const k = SHIP_KINDS['mining-skiff'];
    expect(ShipKindSchema.safeParse(k).success).toBe(true);
    expect(k.sizeClass).not.toBe('capital');
    expect(k.npcOnly).toBeFalsy();
    expect(k.randomSpawn).toBe(false);
    const mounts = k.mounts ?? [];
    expect(mounts.map((m) => [m.weaponId, m.size])).toEqual([['mining_laser', 'S'], ['tractor', 'S'], ['tractor', 'S']]);
    // 250 = the lightest rock chunk (salvageTargeting ROCK_CHUNK_MIN_WEIGHT).
    expect(k.cargoCapacity).toBe(2000);
    expect(k.cargoCapacity! / 250).toBeGreaterThanOrEqual(4);
  });

  it('mining skiff flies hull C (Manta scoop, owner pick) and every mount sits on the hull', () => {
    const k = SHIP_KINDS['mining-skiff'];
    expect(k.shape.kind).toBe('composite');
    const sc = k.shape.scale;
    const hull = (k.shape as { hull: Array<[number, number]> }).hull.map(([x, y]) => [x * sc, y * sc] as [number, number]);
    // Convex hull, Pixi-up (nose at -y), drawn at shape.scale; mounts are game-space (+y forward).
    const inside = (x: number, y: number): boolean => {
      let sign = 0;
      for (let i = 0; i < hull.length; i++) {
        const [ax, ay] = hull[i]!;
        const [bx, by] = hull[(i + 1) % hull.length]!;
        const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
        if (cross === 0) continue;
        if (sign === 0) sign = Math.sign(cross);
        else if (Math.sign(cross) !== sign) return false;
      }
      return true;
    };
    for (const m of k.mounts ?? []) expect(inside(m.localX, -m.localY), `${m.id} on the hull`).toBe(true);
    // Hull C: tractor dishes out on the wingtips, wider than the laser.
    const [laser, tractor] = k.mounts!;
    expect(Math.abs(tractor!.localX)).toBeGreaterThan(Math.abs(laser!.localX) + 10);
  });
});
