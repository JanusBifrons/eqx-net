/**
 * Trailer B6 beat 4 (owner, 2026-12-04): "enemy capital turrets ignore your
 * fleet ships". A hostile NPC capital's turrets engage the AI-flown ships a
 * pilot owns (parked hulls: id = shipInstanceId, side = the owning pilot),
 * as the sub-cap AI already does through `visitLingeringTargets`.
 *
 * Repro: a light cruiser hostile to the pilot (a scene `spawn` + `aggro`, as
 * the trailer room builds it) sits beside one of the pilot's parked fleet
 * destroyers; the pilot flies far out of every turret's reach. Before the
 * fix the turret target list (`WeaponMountTicker.tickDrone`) held only
 * pilots and Spectate-parked hulls, so the turrets never fired at the
 * destroyer.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';

interface TickerDeps { fireDroneMount?: (droneId: string, mountIdx: number, targetId?: string, ...rest: unknown[]) => unknown }

describe('NPC capital turrets engage fleet ships', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => { if (harness) await harness.cleanup(); harness = undefined; }, 15_000);

  it("a hostile cruiser's turrets fire on the pilot's parked fleet ship", { timeout: 60_000 }, async () => {
    harness = await bootSectorTestServer({
      sectorKey: 'test-cap-vs-fleet', testMode: true, droneCount: 0, asteroidConfig: [], maxClients: 2,
      defaultSpawnX: 0, defaultSpawnY: -45_000,
      sceneScript: [
        { atMs: 0, action: 'fleet', tag: 'line', kind: 'destroyer', count: 1, x: 0, y: 4000 },
        { atMs: 0, action: 'spawn', tag: 'cruiser', kind: 'light-cruiser', count: 1, x: 0, y: 0, hostile: true },
        { atMs: 500, action: 'aggro', tag: 'cruiser', count: 1, repeatEveryMs: 1000, repeatUntilMs: 60_000 },
      ],
    });
    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'fighter', spawnX: 0, spawnY: -45_000 });
    const room = harness.getServerRoom()!;
    const state = room.state as SectorState;
    const r = room as unknown as { mountTicker: { deps: TickerDeps } };
    const deps = r.mountTicker.deps;
    const shots = new Map<string, number>();
    const orig = deps.fireDroneMount!;
    deps.fireDroneMount = (droneId, mountIdx, targetId, ...rest) => {
      const k = targetId ?? '?';
      shots.set(k, (shots.get(k) ?? 0) + 1);
      return orig(droneId, mountIdx, targetId, ...rest);
    };
    await harness.advance(500);
    let hull = '';
    for (const [, s] of state.ships) if (s.playerId === pid && !s.isActive && s.kind === 'destroyer') hull = s.shipInstanceId;
    expect(hull, 'the pilot owns a parked destroyer').not.toBe('');

    await harness.advance(12_000);
    const seen = [...shots.entries()].map(([k, n]) => `${k === hull ? 'HULL' : k === pid ? 'PILOT' : k}:${n}`).join(', ') || 'none';
    expect(shots.get(pid) ?? 0, `the pilot is out of reach (shots ${seen})`).toBe(0);
    expect(shots.get(hull) ?? 0, `the cruiser's turrets fire on the fleet destroyer (shots ${seen})`).toBeGreaterThan(0);
    await harness.disconnectClient(client);
  });
});
