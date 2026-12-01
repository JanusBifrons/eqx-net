/**
 * Spectator view interest (owner bug 2026-12-01): while spectating, ships
 * near the CAMERA showed no HP / charge glow when the camera was far from the
 * parked hull — the per-viewer detail window sat on the hull (a spectator has
 * no slot, so the window was stale). The client's `view` message now moves
 * the window onto the camera (`SpectatorViews` via the swarm broadcast's
 * `interestPointOf` hook). `shieldDown` rides only the IN-interest drone
 * detail slice (the far slice carries hp/hostile only), so it tells the two
 * apart. Junk, flooded and non-spectator views are dropped.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { SnapshotMessage } from '../../../src/shared-types/messages.js';
import type { SpectatorViews } from '../../../src/server/interest/SpectatorViews.js';

const FAR_X = 12_000;

interface RoomPeek {
  snapshotBroadcaster: { spectatorViews: SpectatorViews };
  malformed: { countFor(s: string): number };
}

describe('SectorRoom integration — a spectator\'s detail window follows their camera view', () => {
  let harness: SectorTestHarness;

  beforeEach(async () => {
    harness = await bootSectorTestServer({
      sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [], peacefulDrones: true,
      dronePoses: [{ kind: 'fighter', x: FAR_X, y: 0, hullExposed: true }],
    });
  }, 15_000);

  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  /** Snapshots seen since the last reset: did the far drone arrive with its
   *  in-interest detail (`shieldDown`)? */
  function watchFarDrone(client: Awaited<ReturnType<SectorTestHarness['connectActive']>>, eid: number) {
    const seen = { detail: false };
    client.onMessage('snapshot', (snap: SnapshotMessage) => {
      for (const d of snap.drones ?? []) if (d.id === eid && d.shieldDown === true) seen.detail = true;
    });
    return seen;
  }

  it('a spectator\'s view on a far NPC ship brings its detail (shield down) in', async () => {
    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'fighter', spawnX: 0, spawnY: 0 });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const eid = room._internals.swarmRegistry.get('pose-drone-0')!.entityId;
    const seen = watchFarDrone(client, eid);

    client.send('spectate', { type: 'spectate' });
    await harness.advance(500);
    seen.detail = false;
    await harness.advance(500);
    expect(seen.detail, 'without a view the window sits on the parked hull: no far detail').toBe(false);

    client.send('view', { type: 'view', x: FAR_X, y: 0, half: 1000 });
    for (let i = 0; i < 20 && !seen.detail; i++) await harness.advance(100);
    expect(seen.detail, 'the view moved the window onto the far ship').toBe(true);
    await harness.disconnectClient(client);
  });

  it('junk and flooded views are dropped', async () => {
    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'fighter', spawnX: 0, spawnY: 0 });
    const room = harness.getServerRoom()! as unknown as RoomPeek;
    const views = room.snapshotBroadcaster.spectatorViews;
    client.send('spectate', { type: 'spectate' });
    await harness.advance(300);

    const before = room.malformed.countFor(client.sessionId);
    client.send('view', { type: 'view', x: 'far', y: 0, half: 10 });
    client.send('view', { type: 'view', x: 0, y: 0, half: 10, extra: 1 });
    client.send('view', { type: 'view', x: 0, y: 0, half: -5 });
    await harness.advance(200);
    expect(room.malformed.countFor(client.sessionId)).toBe(before + 3);
    expect(views.pointOf(pid, true), 'no junk view was kept').toBeNull();

    // A flood: at most one view per tick is kept.
    let kept = 0;
    const accept = views.accept.bind(views);
    views.accept = (...a: Parameters<SpectatorViews['accept']>) => { const ok = accept(...a); if (ok) kept++; return ok; };
    for (let i = 0; i < 50; i++) client.send('view', { type: 'view', x: i, y: 0, half: 10 });
    await harness.advance(300);
    expect(kept, 'a 50-message flood keeps only a few (one per tick)').toBeGreaterThan(0);
    expect(kept).toBeLessThanOrEqual(5);
    await harness.disconnectClient(client);
  });

  it('a view from a player flying a hull is ignored', async () => {
    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'fighter', spawnX: 0, spawnY: 0 });
    const room = harness.getServerRoom()! as unknown as SectorRoom & RoomPeek;
    const eid = room._internals.swarmRegistry.get('pose-drone-0')!.entityId;
    const seen = watchFarDrone(client, eid);

    client.send('view', { type: 'view', x: FAR_X, y: 0, half: 1000 });
    await harness.advance(800);
    expect(room.snapshotBroadcaster.spectatorViews.pointOf(pid, true), 'not kept').toBeNull();
    expect(seen.detail, 'the pilot\'s window stays on their hull').toBe(false);
    await harness.disconnectClient(client);
  });
});
