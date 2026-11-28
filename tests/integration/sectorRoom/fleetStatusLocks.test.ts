/**
 * Command view fleet lock marks (owner decision 2026-11-28): the owner-only
 * `fleet_status` stream carries what each AI-flown ship is locking / has
 * locked (slot 14), read from the AI pilots' `LockSubsystem`, as the pick id
 * the owner's client draws to (`swarm-<n>` for a drone). Two-sided: the
 * server's real encoder → the shared schema + decoder the client runs.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import {
  FleetStatusMessageSchema,
  decodeFleetStatusRow,
  type FleetStatusRowWire,
} from '../../../src/shared-types/messages/fleetStatusMessages.js';

describe('SectorRoom integration — fleet_status carries each fleet ship\'s locks', () => {
  let harness: SectorTestHarness;

  beforeEach(async () => {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [] });
  }, 15_000);

  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  it('an AI-flown hull ordered onto a drone reports a completed lock on it', async () => {
    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'fighter', spawnX: 0, spawnY: 0, instantLock: true });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const state = room.state as SectorState;
    const internals = room._internals;
    let sid = '';
    for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) sid = s.shipInstanceId;
    let last: FleetStatusRowWire | undefined;
    let parsedAll = true;
    client.onMessage('fleet_status', (raw: unknown) => {
      const p = FleetStatusMessageSchema.safeParse(raw);
      if (!p.success) { parsedAll = false; return; }
      for (const t of p.data.s) { const r = decodeFleetStatusRow(t); if (r.id === sid) last = r; }
    });
    client.send('spectate', { type: 'spectate' });
    await harness.advance(300);
    expect(internals.fleet.isAttached(sid)).toBe(true);
    const post = internals.lingeringPoseCache.get(sid)!;
    expect(internals.spawnTestDrone('d', post.x, post.y + 300, 'fighter')).toBe(true);
    client.send('fleet_order', { type: 'fleet_order', shipIds: [sid], kind: 'attack', targetId: 'd' });

    let lock: { targetId: string; locked: boolean } | undefined;
    for (let i = 0; i < 40 && lock?.locked !== true; i++) {
      await harness.advance(250);
      lock = last?.locks?.find((l) => l.targetId.startsWith('swarm-'));
    }
    expect(parsedAll, 'every fleet_status passed the shared schema').toBe(true);
    expect(lock, `the hull's lock is on the status (row: ${JSON.stringify(last)})`).toBeDefined();
    expect(lock!.locked, 'instantLock: the lock completes').toBe(true);
    await harness.disconnectClient(client);
  }, 30_000);
});
