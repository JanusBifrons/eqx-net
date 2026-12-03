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
import { BATTLE_ROOMS, BATTLE_PILOT_KIND, BATTLE_STARTS_IN_RANGE, BATTLE_MISSILE_STARTS, BattleRoom, defineBattleRooms, spotReach } from './battleRooms.js';
import { BATTLE_SECTOR_KEYS, isSealedSectorKey } from '../sealedSectors.js';
import { SceneScriptSchema, sceneGroupPoint } from '../scene/SceneScriptRunner.js';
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
  // Every ship where the runner puts it (wings start in a wedge since the
  // battle-wing-wedge change, so a group's disc `spread` no longer bounds it):
  // one Body per hull, spread 0.
  const p = { x: 0, y: 0 };
  for (const s of steps) {
    if (s.action !== 'fleet' && s.action !== 'spawn') continue;
    for (let i = 0; i < s.count; i++) {
      sceneGroupPoint(s, i, p);
      (s.action === 'fleet' ? own : enemy).push({ kind: s.kind as ShipKindId, x: s.x + p.x, y: s.y + p.y, spread: 0 });
    }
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

      it.runIf(!BATTLE_STARTS_IN_RANGE.has(key) && !BATTLE_MISSILE_STARTS.has(key))('starts with both fleets out of range, closing to contact within 30 s', () => {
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

    it('point defence needs 2 hits per cruise missile; no room overrides it', () => {
      expect(getWeapon('cruise-missile').interceptHp).toBe(2);
      for (const key of BATTLE_MISSILE_STARTS) expect(JSON.stringify(BATTLE_ROOMS[key])).not.toContain('interceptHp');
    });

    // Owner: a frigate at the back fired its fixed forward racks into a sister
    // ahead of it. Wings now start in the fleet wedge pointing at the enemy:
    // no hull of the same side sits in a frigate's forward lane (one hull
    // width each side of its line toward the enemy) at the start.
    for (const key of BATTLE_MISSILE_STARTS) {
      it(`${key}: no ship sits in a frigate's forward lane toward the enemy at spawn`, () => {
        const { own, enemy } = sides(key);
        for (const [side, foe] of [[own, enemy], [enemy, own]] as const) {
          const toward = Math.sign(foe[0]!.x - side[0]!.x);
          for (const a of side.filter((b) => b.kind === 'missile-frigate')) {
            for (const b of side) {
              if (b === a || (b.x - a.x) * toward <= 0) continue;
              const lane = getShipKind(a.kind).radius + getShipKind(b.kind).radius;
              expect(Math.abs(b.y - a.y), `${b.kind} at ${b.x},${b.y} is in the lane of the frigate at ${a.x},${a.y}`).toBeGreaterThan(lane);
            }
          }
        }
      });
    }

    it('battle-missile-storm: the six frigates start in a wedge, tip toward you', () => {
      const frigates = sides('battle-missile-storm').enemy;
      expect(frigates).toHaveLength(6);
      const tip = frigates.reduce((m, f) => (f.x < m.x ? f : m));
      for (const f of frigates) if (f !== tip) expect(f.x).toBeGreaterThan(tip.x);
      expect(new Set(frigates.map((f) => Math.round(f.y))).size).toBe(6); // six lanes, none shared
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

  describe('scout race (sensors S3c)', () => {
    const KEY = 'battle-scout-race';
    /** Clearance from `a` to the nearest hull of group `b` past what `a`
     *  spots (sensors.md: distance to the hull edge), at t = 0. */
    const unseen = (a: Body, b: Body): number =>
      Math.hypot(a.x - b.x, a.y - b.y) - a.spread - b.spread - getShipKind(b.kind).radius - spotReach(a.kind, b.kind);
    const speed = (k: ShipKindId): number => getShipKind(k).maxSpeed;
    function race(): { ownScout: Body; enemyScout: Body; ownStrike: Body[]; enemyStrike: Body[] } {
      const { own, enemy } = sides(KEY);
      const isScout = (b: Body): boolean => b.kind === 'scout';
      expect(own.filter(isScout)).toHaveLength(1);
      expect(enemy.filter(isScout)).toHaveLength(1);
      return { ownScout: own.find(isScout)!, enemyScout: enemy.find(isScout)!, ownStrike: own.filter((b) => !isScout(b)), enemyStrike: enemy.filter((b) => !isScout(b)) };
    }

    it('you join as a scout, ahead of your strike group; the enemy mirrors it', () => {
      expect(BATTLE_PILOT_KIND[KEY]).toBe('scout');
      const r = race();
      const roster = (bs: Body[]): string => bs.map((b) => b.kind).sort().join(',');
      expect(roster(r.ownStrike)).toBe(roster(r.enemyStrike));
      expect(r.ownStrike.length).toBeGreaterThanOrEqual(4);
      for (const b of r.ownStrike) expect(r.ownScout.x, 'own scout leads').toBeGreaterThan(b.x + b.spread);
      for (const b of r.enemyStrike) expect(r.enemyScout.x, 'enemy scout leads').toBeLessThan(b.x - b.spread);
    });

    it('at the start no strike-group ship can spot any ship of the enemy strike group', () => {
      const r = race();
      for (const a of r.ownStrike) for (const b of r.enemyStrike) {
        expect(unseen(a, b), `${a.kind} spots ${b.kind}`).toBeGreaterThan(0);
        expect(unseen(b, a), `${b.kind} spots ${a.kind}`).toBeGreaterThan(0);
      }
    });

    it('at the start nobody spots any enemy at all (scouts included): no enemy on screen', () => {
      const { own, enemy } = sides(KEY);
      for (const a of own) for (const b of enemy) {
        expect(unseen(a, b), `${a.kind} spots ${b.kind}`).toBeGreaterThan(0);
        expect(unseen(b, a), `${b.kind} spots ${a.kind}`).toBeGreaterThan(0);
      }
      for (const b of [...own, ...enemy]) expect(Math.abs(b.x) + b.spread).toBeLessThan(SECTOR_PLAYABLE_HALF_EXTENT);
    });

    it('each scout spots the enemy strike group before the strike groups could spot each other at full closing speed', () => {
      const r = race();
      // Strike groups flying straight at each other at their top speeds.
      let groupsMeet = Infinity;
      for (const a of r.ownStrike) for (const b of r.enemyStrike) {
        for (const [s, t] of [[a, b], [b, a]] as const) groupsMeet = Math.min(groupsMeet, unseen(s, t) / (speed(s.kind) + speed(t.kind)));
      }
      // A scout flying at the enemy group, which flies at it (worst case for the scout: none).
      for (const [scout, strike] of [[r.ownScout, r.enemyStrike], [r.enemyScout, r.ownStrike]] as const) {
        let finds = Infinity;
        for (const b of strike) finds = Math.min(finds, unseen(scout, b) / (speed(scout.kind) + speed(b.kind)));
        expect(finds, 'scout spots the enemy group').toBeLessThan(groupsMeet);
        // Even flying alone at an idle group it still wins.
        let alone = Infinity;
        for (const b of strike) alone = Math.min(alone, unseen(scout, b) / speed(scout.kind));
        expect(alone, 'scout alone spots the enemy group').toBeLessThan(groupsMeet);
      }
    });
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
