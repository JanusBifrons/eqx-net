/**
 * Battle scenario rooms (battleRooms.ts): the owner's brief, locked.
 *  - every room is a sealed, empty, unsaved sector (no bases, turrets, rocks);
 *  - its script parses and fits the 64-entry seed guard;
 *  - the fleets START OUT OF RANGE of each other (no ship can reach any enemy
 *    hull at t = 0) but first contact comes within ~30 s at full closing speed
 *    ("they're just pulling into weapons range now").
 */
import { describe, it, expect, vi } from 'vitest';

// The real SectorRoom needs the schema decorators and a physics worker; the
// battle room only overrides onCreate, so a bare base stands in (as sandboxRoom.test).
const created: unknown[] = [];
vi.mock('../SectorRoom.js', () => ({
  SectorRoom: class {
    autoDispose = false;
    async onCreate(o: unknown): Promise<void> { created.push(o); }
  },
}));
const purged: string[] = [];
vi.mock('../../db/PersistenceWorker.js', () => ({
  getPlayerShipStore: () => ({ all: () => [{ shipId: 'old', lastSectorKey: 'battle-subcaps' }, { shipId: 'real', lastSectorKey: 'galaxy-a' }], delete: (id: string) => { purged.push(id); return true; } }),
  getHoldStore: () => ({ delete: () => undefined }),
}));
import { BATTLE_ROOMS, BATTLE_PILOT_KIND, BATTLE_STARTS_IN_RANGE, BATTLE_MISSILE_STARTS, BATTLE_CRUISE_STRIKE_STARTS, BattleRoom, defineBattleRooms } from './battleRooms.js';
import { BATTLE_SECTOR_KEYS, isSealedSectorKey } from '../sealedSectors.js';
import { SceneScriptSchema } from '../scene/SceneScriptRunner.js';
import { MAX_SEED_ENTRIES } from '../roomSeedBounds.js';
import { getShipKind, type ShipKindId } from '../../../shared-types/shipKinds.js';
import { shipLockRange, mountWeaponReach } from '../../../core/combat/mountReach.js';
import { getWeapon, type WeaponId } from '../../../core/combat/WeaponCatalogue.js';
import { SECTOR_PLAYABLE_HALF_EXTENT } from '../../../shared-types/sectorBounds.js';

interface Body { kind: ShipKindId; x: number; y: number; spread: number }

function sides(key: (typeof BATTLE_SECTOR_KEYS)[number]): { own: Body[]; enemy: Body[] } {
  const o = BATTLE_ROOMS[key];
  const steps = SceneScriptSchema.parse(o.sceneScript);
  const own: Body[] = [{ kind: BATTLE_PILOT_KIND[key], x: o.defaultSpawnX!, y: o.defaultSpawnY!, spread: 0 }];
  const enemy: Body[] = [];
  for (const s of steps) {
    if (s.action === 'fleet') own.push({ kind: s.kind as ShipKindId, x: s.x, y: s.y, spread: s.spread ?? 0 });
    if (s.action === 'spawn') enemy.push({ kind: s.kind as ShipKindId, x: s.x, y: s.y, spread: s.spread ?? 0 });
  }
  return { own, enemy };
}

/** A weapon that reaches the whole sector (the cruise missile): it fires on
 *  any lock from the first tick by design, so "starts apart" is about guns. */
const sectorWide = (id: WeaponId): boolean => { const w = getWeapon(id); return w.mode === 'missile' && w.unlimitedReach === true; };
/** A kind's longest reach, leaving out sector-wide weapons. */
const gunReach = (k: ShipKindId): number =>
  Math.max(0, ...getShipKind(k).mounts.filter((m) => !sectorWide(m.weaponId)).map((m) => mountWeaponReach(m)));

/** Closest a shooter group can be to a target's hull at t = 0, and how long
 *  until the shooter's gun reach touches it at both sides' top speeds. */
function gap(a: Body, b: Body): { clear: number; contactS: number } {
  const centre = Math.hypot(a.x - b.x, a.y - b.y);
  const clear = centre - a.spread - b.spread - getShipKind(b.kind).radius - gunReach(a.kind);
  return { clear, contactS: clear / (getShipKind(a.kind).maxSpeed + getShipKind(b.kind).maxSpeed) };
}

describe('battle rooms', () => {
  it('cover every sealed battle key, and each key is sealed', () => {
    expect(Object.keys(BATTLE_ROOMS).sort()).toEqual([...BATTLE_SECTOR_KEYS].sort());
    for (const k of BATTLE_SECTOR_KEYS) expect(isSealedSectorKey(k)).toBe(true);
  });

  for (const key of BATTLE_SECTOR_KEYS) {
    describe(key, () => {
      const o = BATTLE_ROOMS[key];
      it('is an empty, sealed, unsaved sector whose script parses inside the seed guard', () => {
        expect(o.sectorKey).toBe(key);
        expect(o.sealed).toBe(true);
        expect(o.persistSector).toBe(false);
        expect(o.asteroidConfig).toEqual([]);
        expect(o.droneCount).toBe(0);
        expect(o.prebuiltStructures).toBeUndefined();
        expect(o.npcBases).toBeUndefined();
        expect((o.sceneScript as unknown[]).length).toBeLessThanOrEqual(MAX_SEED_ENTRIES);
        expect(() => SceneScriptSchema.parse(o.sceneScript)).not.toThrow();
      });

      it.runIf(BATTLE_STARTS_IN_RANGE.has(key))('starts with the pilot side already in reach of every enemy', () => {
        const { own, enemy } = sides(key);
        for (const a of own) for (const b of enemy) expect(gap(a, b).clear, `${a.kind} cannot reach ${b.kind}`).toBeLessThan(0);
        for (const b of [...own, ...enemy]) expect(Math.abs(b.x) + b.spread).toBeLessThan(SECTOR_PLAYABLE_HALF_EXTENT);
      });

      it.runIf(!BATTLE_STARTS_IN_RANGE.has(key) && !BATTLE_MISSILE_STARTS.has(key) && !BATTLE_CRUISE_STRIKE_STARTS.has(key))('starts with both fleets out of range, closing to contact within 30 s', () => {
        const { own, enemy } = sides(key);
        expect(own.length).toBeGreaterThan(1);
        expect(enemy.length).toBeGreaterThan(1);
        let firstContact = Infinity;
        for (const a of own) {
          for (const b of enemy) {
            for (const [s, t] of [[a, b], [b, a]] as const) {
              const g = gap(s, t);
              expect(g.clear, `${s.kind} already reaches ${t.kind}`).toBeGreaterThan(0);
              firstContact = Math.min(firstContact, g.contactS);
            }
          }
        }
        expect(firstContact).toBeLessThan(30);
        for (const b of [...own, ...enemy]) expect(Math.abs(b.x) + b.spread).toBeLessThan(SECTOR_PLAYABLE_HALF_EXTENT);
      });

      it('keeps the enemy closing: every enemy group gets a repeating aggro', () => {
        const steps = SceneScriptSchema.parse(o.sceneScript);
        const spawnTags = steps.flatMap((s) => (s.action === 'spawn' && s.hostile === true ? [s.tag] : []));
        const aggroTags = steps.flatMap((s) => (s.action === 'aggro' && s.repeatEveryMs !== undefined ? [s.tag] : []));
        expect(aggroTags.sort()).toEqual(spawnTags.sort());
      });
    });
  }

  describe('missile storm (plan ordnance 1d, cruise 4)', () => {
    /** Cruise-missile racks on a kind. */
    const cruiseRacks = (k: ShipKindId): number => getShipKind(k).mounts.filter((m) => m.weaponId === 'cruise-missile').length;
    /** Ships per kind on each side, the pilot's hull included. */
    function roster(key: (typeof BATTLE_SECTOR_KEYS)[number]): { own: Record<string, number>; enemy: Record<string, number> } {
      const own: Record<string, number> = { [BATTLE_PILOT_KIND[key]]: 1 };
      const enemy: Record<string, number> = {};
      for (const s of SceneScriptSchema.parse(BATTLE_ROOMS[key].sceneScript)) {
        if (s.action === 'fleet') own[s.kind] = (own[s.kind] ?? 0) + s.count;
        if (s.action === 'spawn') enemy[s.kind] = (enemy[s.kind] ?? 0) + s.count;
      }
      return { own, enemy };
    }

    it('the missile frigate carries two cruise-missile racks (no heat-seekers)', () => {
      expect(cruiseRacks('missile-frigate')).toBe(2);
      expect(getShipKind('missile-frigate').mounts.some((m) => m.weaponId === 'heat-seeker')).toBe(false);
    });

    it('start A: you in a battleship + 2 destroyers vs 6 missile frigates, no robots', () => {
      expect(BATTLE_PILOT_KIND['battle-missile-storm']).toBe('battleship');
      const r = roster('battle-missile-storm');
      expect(r.own).toEqual({ battleship: 1, destroyer: 2 });
      expect(r.enemy).toEqual({ 'missile-frigate': 6 });
      expect(Object.keys(r.enemy).some((k) => k.startsWith('robot-'))).toBe(false);
      for (const k of Object.keys(r.enemy)) expect(cruiseRacks(k as ShipKindId), k).toBeGreaterThan(0);
      for (const k of Object.keys(r.own)) expect(cruiseRacks(k as ShipKindId), k).toBe(0);
    });

    it('start B: you in a missile frigate + 7 more vs a battleship and a destroyer', () => {
      expect(BATTLE_PILOT_KIND['battle-missile-storm-swarm']).toBe('missile-frigate');
      const r = roster('battle-missile-storm-swarm');
      expect(r.own).toEqual({ 'missile-frigate': 8 });
      expect(r.enemy).toEqual({ battleship: 1, destroyer: 1 });
      for (const k of Object.keys(r.own)) expect(cruiseRacks(k as ShipKindId), k).toBeGreaterThan(0);
    });

    it('point defence needs 3 hits per cruise missile; no room overrides it', () => {
      expect(getWeapon('cruise-missile').interceptHp).toBe(3);
      for (const key of BATTLE_MISSILE_STARTS) expect(JSON.stringify(BATTLE_ROOMS[key])).not.toContain('interceptHp');
    });

    for (const key of BATTLE_MISSILE_STARTS) {
      it(`${key}: every frigate starts past the battleship's longest gun, ~43-50 km off, inside the sector`, () => {
        const { own, enemy } = sides(key);
        const all = [...own, ...enemy];
        const ships = all.filter((b) => b.kind === 'battleship');
        const frigates = all.filter((b) => b.kind === 'missile-frigate');
        expect(ships).toHaveLength(1);
        expect(frigates.length).toBeGreaterThan(0);
        const bs = ships[0]!;
        // Its guns sit out to its hull edge: measure from the hull edge, not the mount.
        const reach = shipLockRange(getShipKind('battleship'));
        for (const f of frigates) {
          const centre = Math.hypot(f.x - bs.x, f.y - bs.y);
          expect(centre - f.spread - getShipKind('battleship').radius - reach, `frigate at ${f.x},${f.y} starts in gun reach`).toBeGreaterThan(0);
          expect(centre - f.spread).toBeGreaterThan(43_000);
          expect(centre + f.spread).toBeLessThan(55_000);
        }
        for (const b of all) expect(Math.abs(b.x) + b.spread).toBeLessThan(SECTOR_PLAYABLE_HALF_EXTENT);
      });
    }
  });

  describe('cruise strike (plan ordnance 4e)', () => {
    const count = (bodies: Body[]): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const b of bodies) out[b.kind] = (out[b.kind] ?? 0) + 1;
      return out;
    };

    it('start A: you in a battleship with a heavy cruiser and 2 destroyers vs 2 missile cruisers', () => {
      expect(BATTLE_PILOT_KIND['battle-cruise-strike']).toBe('battleship');
      const { own, enemy } = sides('battle-cruise-strike');
      expect(count(own)).toEqual({ battleship: 1, 'heavy-cruiser': 1, destroyer: 2 });
      expect(count(enemy)).toEqual({ 'heavy-cruiser-missile': 2 });
    });

    it('start B: you in a missile cruiser beside another vs the battle line', () => {
      expect(BATTLE_PILOT_KIND['battle-cruise-strike-cruiser']).toBe('heavy-cruiser-missile');
      const { own, enemy } = sides('battle-cruise-strike-cruiser');
      expect(count(own)).toEqual({ 'heavy-cruiser-missile': 2 });
      expect(count(enemy)).toEqual({ battleship: 1, 'heavy-cruiser': 1, destroyer: 2 });
    });

    for (const key of BATTLE_CRUISE_STRIKE_STARTS) {
      it(`${key}: every missile cruiser starts past the battleship's longest gun, inside the sector`, () => {
        const { own, enemy } = sides(key);
        const all = [...own, ...enemy];
        const bs = all.find((b) => b.kind === 'battleship')!;
        const reach = shipLockRange(getShipKind('battleship'));
        const cruisers = all.filter((b) => b.kind === 'heavy-cruiser-missile');
        expect(cruisers).toHaveLength(2);
        for (const c of cruisers) {
          const gap = Math.hypot(c.x - bs.x, c.y - bs.y) - c.spread - getShipKind('battleship').radius - getShipKind('heavy-cruiser-missile').radius;
          expect(gap, `cruiser at ${c.x},${c.y} starts in gun reach`).toBeGreaterThan(reach);
        }
        for (const b of all) expect(Math.abs(b.x) + b.spread).toBeLessThan(SECTOR_PLAYABLE_HALF_EXTENT);
      });
    }
  });

  it('onCreate keeps only its battle (client options dropped), clears the last run, and auto-disposes', async () => {
    const room = new BattleRoom() as unknown as { onCreate(o: unknown): Promise<void>; autoDispose: boolean };
    await room.onCreate({ battle: 'battle-subcaps', testMode: true, tickBurnMs: 50 });
    expect(created.at(-1)).toEqual(BATTLE_ROOMS['battle-subcaps']);
    expect(purged).toEqual(['old']);
    expect(room.autoDispose).toBe(true);
    await expect(room.onCreate({ battle: 'sandbox' })).rejects.toThrow(/unknown battle/);
    await expect(room.onCreate({})).rejects.toThrow(/unknown battle/);
  });

  it('defines one room per battle, passing only the battle id', () => {
    const define = vi.fn();
    defineBattleRooms({ define } as never);
    expect(define.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual(BATTLE_SECTOR_KEYS.map((k) => [k, BattleRoom, { battle: k }]));
  });
});
