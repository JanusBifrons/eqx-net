/**
 * Trailer B5, the siege volley proof: in the trailer battle room
 * (`showcase-trailer-battle`, showcaseTrailerRooms.ts) the rail battleship
 * comes out of warp on the point the battery was laid for (RAIL_ARRIVAL), every one
 * of the battery's five 80 cm siege guns locks it and fires, and the shells
 * that land hit it within a few seconds of each other and destroy it; the
 * rest land in its wreck and hit nothing else (the trailer's beat
 * 5: erased by several siege-gun hits at once).
 *
 * The room as the films see it, but with the warp brought forward and the
 * test trigger for lock time (`lockTimeCapS`), so it runs in seconds. The
 * pilot waits far north, out of the fight. Nothing bypasses lock-to-fire.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { SHOWCASE_ROOMS } from '../../../src/server/rooms/showcaseRooms.js';
import { RAIL_ARRIVAL, TRAILER_SIEGE_GUNS } from '../../../src/server/rooms/showcaseTrailerRooms.js';
import { getShipKind } from '../../../src/shared-types/shipKinds.js';
import { getWeapon } from '../../../src/core/combat/WeaponCatalogue.js';
import { SWARM_KIND_WRECK } from '../../../src/shared-types/swarmWireFormat.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';

type Step = { action: string; atMs: number };
type DamageFn = (t: string, s: string, d: number, hx?: number, hy?: number, dx?: number, dy?: number, w?: string) => boolean;

/** How far from RAIL_ARRIVAL the warp may set the ship down (the room test
 *  checks the battery's arcs and clear paths over this much play). */
const LANDING_PLAY = 500;
/** "At once": every shell lands within this many game ms of the first. */
const VOLLEY_SPREAD_MS = 4_000;
/** Shells it takes to kill the rail ship (its hit points over a shell's). */
const KILLING_HITS = Math.ceil(getShipKind('battleship-rail').maxHealth / (getWeapon('naval_siege' as never) as unknown as { damage: number }).damage);
/** 200 ms steps to let the last shells finish their flight (~12 s). */
const SHELL_FLY_ON_STEPS = 75;

describe('trailer battle room: the siege battery volleys the rail battleship', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => { if (harness) await harness.cleanup(); harness = undefined; }, 15_000);

  it('the rail ship lands where the battery bears, and the volley destroys it at once', { timeout: 90_000 }, async () => {
    const opts = structuredClone(SHOWCASE_ROOMS['showcase-trailer-battle']) as unknown as Record<string, unknown>;
    for (const s of opts['sceneScript'] as Step[]) if (s.action === 'warp') s.atMs = 500;
    Object.assign(opts, { lockTimeCapS: 0 });
    harness = await bootSectorTestServer(opts);
    await harness.connectActive(randomUUID(), { shipKind: 'fighter', initialHull: 1_000_000_000, noselfdmg: 1, spawnX: -20_000, spawnY: 45_000 });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const internal = room._internals;
    const clock = (room as unknown as { gameClock: { now(): number } }).gameClock;

    const guns = [...internal.structureRegistry.all()].filter((r) => r.kind === 'siege_gun_80cm');
    expect(guns).toHaveLength(TRAILER_SIEGE_GUNS);
    const rail = [...internal.swarmRegistry.all()].find((r) => r.shipKind === 'battleship-rail');
    expect(rail, 'the rail battleship').toBeDefined();

    // Every shell that lands: on the rail ship (when), on its wreck, or on
    // anything else.
    const hitsAt: number[] = [];
    const strays: string[] = [];
    let wreckHits = 0;
    const r = room as unknown as { applyDamage: DamageFn };
    const orig = r.applyDamage.bind(room);
    r.applyDamage = (t, s, d, hx, hy, dx, dy, w) => {
      if (w === 'naval_siege') {
        if (t === rail!.id) hitsAt.push(clock.now());
        else if (internal.swarmRegistry.get(t)?.kind === SWARM_KIND_WRECK) wreckHits++;
        else strays.push(t);
      }
      return orig(t, s, d, hx, hy, dx, dy, w);
    };

    // The landing: the first pose that holds still after the warp run.
    let landed: { x: number; y: number } | null = null;
    let prev = internal.swarmPose(rail!.id)!;
    const fired = (): number => guns.filter((g) => g.lastTurretFireMs !== undefined).length;
    const deadline = Date.now() + 75_000;
    while (Date.now() < deadline && (fired() < TRAILER_SIEGE_GUNS || internal.swarmPose(rail!.id) !== null)) {
      await harness.advance(200);
      const p = internal.swarmPose(rail!.id);
      if (p === null) continue;
      if (landed === null && Math.abs(p.x - RAIL_ARRIVAL.x) < 20_000 && Math.hypot(p.x - prev.x, p.y - prev.y) < 200) landed = { x: p.x, y: p.y };
      prev = p;
    }
    // The shells still in flight when it dies fly on: let them land.
    for (let i = 0; i < SHELL_FLY_ON_STEPS; i++) await harness.advance(200);

    expect(landed, 'the rail ship came out of warp').not.toBeNull();
    expect(Math.hypot(landed!.x - RAIL_ARRIVAL.x, landed!.y - RAIL_ARRIVAL.y), `landed at (${Math.round(landed!.x)}, ${Math.round(landed!.y)})`).toBeLessThan(LANDING_PLAY);
    expect(fired(), 'siege guns that fired').toBe(TRAILER_SIEGE_GUNS);
    expect(internal.swarmPose(rail!.id), 'the rail ship is destroyed').toBeNull();
    // Each shell 4200 against 11,328 hit points: the third kills it, and the
    // rest land in its wreck where it was. None hits anything else.
    expect(hitsAt.length, 'siege shells that landed on the rail ship').toBeGreaterThanOrEqual(KILLING_HITS);
    expect(strays, 'siege shells that hit something else').toEqual([]);
    expect(hitsAt.length + wreckHits, 'siege shells that hit the rail ship or its wreck').toBe(TRAILER_SIEGE_GUNS);
    expect(hitsAt[hitsAt.length - 1]! - hitsAt[0]!, 'first to last hit (game ms)').toBeLessThan(VOLLEY_SPREAD_MS);
  });
});
