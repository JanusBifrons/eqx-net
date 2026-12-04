/**
 * Trailer B6: the trailer battle room's story runs in order, at the real
 * rules (no test triggers), because each beat's take is timed off it
 * (showcase/shots/trailerBeats.ts): the light cruiser warps in at
 * CRUISER_WARP_AT_MS and our battleship broadsides it to death before the rail
 * battleship warps in at RAIL_WARP_AT_MS (the rail ship's end is
 * trailerSiegeVolley.test.ts). A cruiser seeded on its spot was dead 11 s after the room opened,
 * before any take could start recording (the art bakes for ~15 s).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { SHOWCASE_ROOMS } from '../../../src/server/rooms/showcaseRooms.js';
import { CRUISER_WARP_AT_MS, RAIL_WARP_AT_MS, TRAILER_SPAWN } from '../../../src/server/rooms/showcaseTrailerRooms.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';

type DamageFn = (t: string, s: string, d: number, hx?: number, hy?: number, dx?: number, dy?: number, w?: string) => boolean;


describe('trailer battle room: the story runs in order', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => { if (harness) await harness.cleanup(); harness = undefined; }, 15_000);

  it('the battleship kills the cruiser after its warp and before the rail ship\'s', { timeout: 180_000 }, async () => {
    harness = await bootSectorTestServer(structuredClone(SHOWCASE_ROOMS['showcase-trailer-battle']) as unknown as Record<string, unknown>);
    await harness.connectActive(randomUUID(), { shipKind: 'fighter', initialHull: 1_000_000, spawnX: TRAILER_SPAWN.x, spawnY: TRAILER_SPAWN.y });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const internal = room._internals;
    const clock = (room as unknown as { gameClock: { now(): number } }).gameClock;
    const t0 = clock.now();
    const now = (): number => clock.now() - t0;

    const ships = [...internal.swarmRegistry.all()].filter((r) => r.kind === 1);
    const cruiser = ships.find((r) => r.shipKind === 'light-cruiser')!;
    const line = new Set(['battleship', 'battlecruiser', 'heavy-cruiser']);
    // Who hits the cruiser: our line's capitals (owned hulls, keyed by
    // shipInstanceId) or anything else.
    const cruiserHitBy = new Set<string>();
    const r = room as unknown as { applyDamage: DamageFn };
    const orig = r.applyDamage.bind(room);
    const kindOfShip = (id: string): string | undefined => (room.state as { ships: Map<string, { kind: string }> }).ships.get(id)?.kind;
    r.applyDamage = (tg, s, d, hx, hy, dx, dy, w) => {
      if (tg === cruiser.id) cruiserHitBy.add(kindOfShip(s) ?? internal.swarmRegistry.get(s)?.shipKind ?? 'other');
      return orig(tg, s, d, hx, hy, dx, dy, w);
    };

    let cruiserDead = -1;
    while (now() < RAIL_WARP_AT_MS && cruiserDead < 0) {
      await harness.advance(250);
      if (cruiserDead < 0 && internal.swarmPose(cruiser.id) === null) cruiserDead = now();
    }

    expect(cruiserDead, 'the cruiser died after its warp').toBeGreaterThan(CRUISER_WARP_AT_MS);
    expect(cruiserDead, 'the cruiser died before the rail ship warps in').toBeLessThan(RAIL_WARP_AT_MS);
    expect([...cruiserHitBy].some((k) => line.has(k)), `the cruiser was hit by our line (hit by: ${[...cruiserHitBy].join(', ')})`).toBe(true);
  });
});
