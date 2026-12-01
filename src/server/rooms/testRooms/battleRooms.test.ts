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
import { BATTLE_ROOMS, BATTLE_PILOT_KIND, BATTLE_STARTS_IN_RANGE, BATTLE_MISSILE_STARTS, BattleRoom, defineBattleRooms } from './battleRooms.js';
import { BATTLE_SECTOR_KEYS, isSealedSectorKey } from '../sealedSectors.js';
import { SceneScriptSchema } from '../scene/SceneScriptRunner.js';
import { MAX_SEED_ENTRIES } from '../roomSeedBounds.js';
import { getShipKind, type ShipKindId } from '../../../shared-types/shipKinds.js';
import { shipLockRange, mountWeaponReach } from '../../../core/combat/mountReach.js';
import { getWeapon } from '../../../core/combat/WeaponCatalogue.js';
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

/** Closest a shooter group can be to a target's hull at t = 0, and how long
 *  until the shooter's lock reach touches it at both sides' top speeds. */
function gap(a: Body, b: Body): { clear: number; contactS: number } {
  const centre = Math.hypot(a.x - b.x, a.y - b.y);
  const clear = centre - a.spread - b.spread - getShipKind(b.kind).radius - shipLockRange(getShipKind(a.kind));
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

  describe('missile storm (plan ordnance 1d)', () => {
    /** Heat-seeker reach of a kind (0 = no launcher). */
    const seekerReach = (k: ShipKindId): number =>
      Math.max(0, ...getShipKind(k).mounts.filter((m) => m.weaponId === 'heat-seeker').map((m) => mountWeaponReach(m)));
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

    it('start A: you in a battleship + 2 destroyers vs 6 missile frigates and 4 hexagon robots', () => {
      expect(BATTLE_PILOT_KIND['battle-missile-storm']).toBe('battleship');
      const r = roster('battle-missile-storm');
      expect(r.own).toEqual({ battleship: 1, destroyer: 2 });
      expect(r.enemy).toEqual({ 'missile-frigate': 6, 'robot-hexagon': 4 });
      // Every hostile ship carries heat-seekers: 10 launchers, none on your side.
      let launchers = 0;
      for (const [k, n] of Object.entries(r.enemy)) { expect(seekerReach(k as ShipKindId), k).toBeGreaterThan(0); launchers += n; }
      expect(launchers).toBeGreaterThanOrEqual(6);
      expect(launchers).toBeLessThanOrEqual(10);
      for (const k of Object.keys(r.own)) expect(seekerReach(k as ShipKindId), k).toBe(0);
    });

    it('start B: you in a missile frigate + 7 more vs a battleship and a destroyer', () => {
      expect(BATTLE_PILOT_KIND['battle-missile-storm-swarm']).toBe('missile-frigate');
      const r = roster('battle-missile-storm-swarm');
      expect(r.own).toEqual({ 'missile-frigate': 8 });
      expect(r.enemy).toEqual({ battleship: 1, destroyer: 1 });
    });

    // The robots (one side) and the drone frigates (another) fight each other
    // on sight: in A they start on opposite sides of your battleship.
    it('start A: the robot flank and the frigates start on opposite sides of you', () => {
      const o = BATTLE_ROOMS['battle-missile-storm'];
      const steps = SceneScriptSchema.parse(o.sceneScript);
      const xOf = (kind: string): number => steps.find((s) => s.action === 'spawn' && s.kind === kind)!.x as number;
      expect(xOf('robot-hexagon')).toBeLessThan(o.defaultSpawnX!);
      expect(xOf('missile-frigate')).toBeGreaterThan(o.defaultSpawnX!);
    });

    for (const key of BATTLE_MISSILE_STARTS) {
      it(`${key}: every launcher starts outside missile reach; the first salvo lands within 15 s`, () => {
        const { own, enemy } = sides(key);
        const seeker = getWeapon('heat-seeker');
        const speed = 'speed' in seeker ? seeker.speed : 0;
        let first = Infinity;
        for (const [shooters, targets] of [[own, enemy], [enemy, own]] as const) {
          for (const a of shooters) {
            const reach = seekerReach(a.kind);
            if (reach === 0) continue;
            for (const b of targets) {
              const clear = Math.hypot(a.x - b.x, a.y - b.y) - a.spread - b.spread - getShipKind(b.kind).radius - reach;
              expect(clear, `${a.kind} already has ${b.kind} in missile reach`).toBeGreaterThan(0);
              first = Math.min(first, clear / (getShipKind(a.kind).maxSpeed + getShipKind(b.kind).maxSpeed) + reach / speed);
            }
          }
        }
        expect(first).toBeLessThan(15);
        for (const b of [...own, ...enemy]) expect(Math.abs(b.x) + b.spread).toBeLessThan(SECTOR_PLAYABLE_HALF_EXTENT);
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
