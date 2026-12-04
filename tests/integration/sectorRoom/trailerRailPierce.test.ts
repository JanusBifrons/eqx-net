/**
 * Trailer B4, the pierce proof: in the trailer battle room
 * (`showcase-trailer-battle`, showcaseTrailerRooms.ts) the rail battleship
 * warps in west of our capital line, broadside to it, and ONE of its slugs
 * kills its way down the line: two or more of our line killed by railgun
 * hits in the same instant (a slug flies on through what it kills), the
 * later kill further east.
 *
 * The room as the films see it, but with the warp brought forward and the
 * test triggers for charge, lock and turret traverse (`chargeTicksCap`,
 * `lockTimeCapS`, `traverseTicksCap`), so it runs in seconds. The pilot's own
 * fighter waits far north, out of the rail ship's reach, so its guns are on
 * the line. Nothing bypasses lock-to-fire.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { SHOWCASE_ROOMS } from '../../../src/server/rooms/showcaseRooms.js';
import { LINE_HEALTH_SHARE, RAIL_ARRIVAL, TRAILER_LINE } from '../../../src/server/rooms/showcaseTrailerRooms.js';
import { getShipKind } from '../../../src/shared-types/shipKinds.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';

type Step = { action: string; atMs: number; tag?: string; kind?: string; health?: number };
type DamageFn = (t: string, s: string, d: number, hx?: number, hy?: number, dx?: number, dy?: number, w?: string) => boolean;

/** Kills this close together (game ms) came from one slug's flight down the
 *  line (it crosses the ~19 km line in ~3 s; the rail's slugs come 40 s apart). */
const ONE_SLUG_MS = 4000;
/** The rail warp in this test: just after the first `aggro` step (20 s). */
const RAIL_TEST_WARP_MS = 21_000;

describe('trailer battle room: the rail slug pierces our line', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => { if (harness) await harness.cleanup(); harness = undefined; }, 15_000);

  it('one slug kills two or more of our line, flying on down it', { timeout: 130_000 }, async () => {
    const opts = structuredClone(SHOWCASE_ROOMS['showcase-trailer-battle']) as unknown as Record<string, unknown>;
    // The rail ship's warp comes forward to just after the room's first
    // `aggro` (as in the films, it arrives hostile to us); the cruiser stays away.
    for (const s of opts['sceneScript'] as Step[]) if (s.action === 'warp') s.atMs = s.tag === 'rail' ? RAIL_TEST_WARP_MS : 600_000;
    // With no cruiser fight, the battleship starts as battered as the rest of
    // the line (in the films the broadside batters it before the rail ship comes).
    for (const s of opts['sceneScript'] as Step[]) if (s.action === 'fleet' && s.kind === 'battleship') s.health = Math.round(getShipKind('battleship').maxHealth * LINE_HEALTH_SHARE);
    Object.assign(opts, { chargeTicksCap: 30, lockTimeCapS: 0, traverseTicksCap: 0 });
    harness = await bootSectorTestServer(opts);
    const pid = randomUUID();
    await harness.connectActive(pid, { shipKind: 'fighter', initialHull: 1_000_000_000, noselfdmg: 1, spawnX: -20_000, spawnY: 45_000 });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const state = room.state as SectorState;
    const internal = room._internals;

    // Our line, by hull key, once the scene has seeded it.
    const line = new Map<string, number>();
    for (let i = 0; i < 100 && line.size < TRAILER_LINE.length; i++) {
      await harness.advance(100);
      for (const s of state.ships.values()) {
        const at = TRAILER_LINE.findIndex((l) => l.kind === s.kind);
        if (s.playerId === pid && at >= 0) line.set(s.shipInstanceId, at);
      }
    }
    expect(line.size, 'our line is seeded').toBe(TRAILER_LINE.length);

    // Every railgun kill on our line, in order.
    const kills: Array<{ at: number; ms: number }> = [];
    const hits: Array<{ t: string; d: number; killed: boolean; at: number }> = [];
    const r = room as unknown as { applyDamage: DamageFn };
    const orig = r.applyDamage.bind(room);
    r.applyDamage = (t, s, d, hx, hy, dx, dy, w) => {
      const killed = orig(t, s, d, hx, hy, dx, dy, w);
      const at = line.get(t);
      if (w === 'railgun') hits.push({ t: `${t.slice(0, 14)}:${state.ships.get(t)?.kind ?? '?'}`, d: Math.round(d), killed, at: at ?? -1 });
      if (killed && w === 'railgun' && at !== undefined) kills.push({ at, ms: room.gameClock.now() });
      return killed;
    };
    const pierced = (): boolean => kills.some((k, i) => i > 0 && k.ms - kills[i - 1]!.ms <= ONE_SLUG_MS);
    const deadline = Date.now() + 100_000;
    while (Date.now() < deadline && !pierced()) {
      await harness.advance(100);
    }

    const rail = [...internal.swarmRegistry.all()].find((x) => x.shipKind === 'battleship-rail');
    const rp = rail ? internal.swarmPose(rail.id) : null;
    expect(pierced(), `one slug killed two or more of our line ${JSON.stringify({ railAt: rp, kills, hits, lineHp: [...state.ships.values()].filter((s) => line.has(s.shipInstanceId)).map((s) => [s.kind, Math.round(s.health), Math.round(s.shield)]) })}`).toBe(true);
    // Down the line: the later kill of the pair is further from the rail ship.
    const i = kills.findIndex((k, j) => j > 0 && k.ms - kills[j - 1]!.ms <= ONE_SLUG_MS);
    expect(kills[i]!.at).toBeGreaterThan(kills[i - 1]!.at);
    expect(Math.hypot(rp!.x - RAIL_ARRIVAL.x, rp!.y - RAIL_ARRIVAL.y), 'the rail ship came out of warp at the arrival').toBeLessThan(8000);
  });
});
