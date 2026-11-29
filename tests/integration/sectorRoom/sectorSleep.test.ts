/**
 * Empty-sectors S3 — a sleeping galaxy sector stops ticking (room AND its
 * physics world) and wakes at once, on the attention answer or on a join.
 *
 * COVERS:
 *   1. A room with a connected client refuses to sleep.
 *   2. Asleep: the worker tick (`state.tick`) and the room's update count freeze.
 *   3. Wake: both advance again.
 *   4. A join wakes a sleeping room before the join handshake runs.
 */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';

describe('SectorRoom integration — sector sleep (empty-sectors S3)', () => {
  let harness: SectorTestHarness;

  beforeEach(async () => {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [] });
  }, 15_000);

  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  it('refuses while a client is connected, freezes when asleep, resumes on wake and on a join', async () => {
    const c1 = await harness.connectActive(randomUUID());
    const room = harness.getServerRoom() as unknown as SectorRoom;
    expect(room).not.toBeNull();

    // 1. A connected client keeps the sector awake.
    expect(room.setSectorAsleep(true)).toBe(false);

    await harness.disconnectClient(c1);
    await harness.advance(200);

    // 2. Empty: it sleeps, and neither the worker nor the room ticks.
    expect(room.setSectorAsleep(true)).toBe(true);
    await harness.advance(100); // let any in-flight worker step land
    const tick0 = room._internals.workerTick;
    const updates0 = room._internals.roomUpdates;
    await harness.advance(400);
    expect(room._internals.workerTick).toBe(tick0);
    expect(room._internals.roomUpdates).toBe(updates0);

    // 3. Wake: ticking resumes.
    expect(room.setSectorAsleep(false)).toBe(false);
    await harness.advance(400);
    expect(room._internals.roomUpdates).toBeGreaterThan(updates0);
    expect(room._internals.workerTick).toBeGreaterThan(tick0);

    // 4. Asleep again, then a join wakes it and the hull activates.
    expect(room.setSectorAsleep(true)).toBe(true);
    const updates1 = room._internals.roomUpdates;
    await harness.connectActive(randomUUID());
    expect(room._internals.roomUpdates).toBeGreaterThan(updates1);
    expect(room.setSectorAsleep(true)).toBe(false);
  }, 20_000);
});
