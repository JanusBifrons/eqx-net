/**
 * Lazy sectors follow-up 3 — a reconnect WITHOUT a shipId (auto-join's
 * reuse-recent bind) next to the player's own parked hull.
 *
 * A boot or cold-rebuild restore parks the player's hull in-world (a
 * `lingeringSlots` entry + `linger-<id>` body) without making it their active
 * hull, so the join's rebind check does not see it. The roster's reuse-recent
 * pick then binds that same row: before the fix the fresh ShipState clobbered
 * the parked one under the same key (`ships_set_duplicate_key`), leaving the
 * `linger-<id>` body orphaned. The join must take the hull back the way a
 * Hangar resume by shipId does: evict the parked hull, then restore from it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { getPlayerShipStore } from '../../../src/server/db/PersistenceWorker.js';

const SECTOR = 'sol-prime';

describe('SectorRoom integration — reconnect without a shipId next to a parked hull', () => {
  let harness: SectorTestHarness;

  beforeEach(async () => {
    harness = await bootSectorTestServer({ sectorKey: SECTOR, droneCount: 0, testMode: true });
  }, 15_000);

  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  it('takes the restored parked hull back (no duplicate key, no second hull)', async () => {
    const PID_A = randomUUID();
    const PID_B = randomUUID();
    // A real room + physics worker (materialises once a client joins).
    await harness.connectActive(PID_A, { shipKind: 'fighter' });
    await harness.advance(150);
    const room = harness.getServerRoom() as unknown as SectorRoom;

    // B's only roster row: a hull parked here, as a restart restore rebuilds it.
    const rec = getPlayerShipStore().create({
      playerId: PID_B, userId: null, kind: 'fighter', sectorKey: SECTOR, x: 600, y: -400, health: 300,
    });
    room._internals.restoreLingeringHulls([{
      shipInstanceId: rec.shipId, playerId: PID_B, kind: 'fighter',
      x: 600, y: -400, vx: 0, vy: 0, angle: 0, angvel: 0, health: 300, shieldDown: false,
    }]);
    expect(room._internals.lingeringSlots.has(rec.shipId)).toBe(true);

    // B comes back through auto-join: no shipId, no isNewShip.
    await harness.connectActive(PID_B, {});
    await harness.advance(150);

    expect(harness.events.all({ tag: 'ships_set_duplicate_key' })).toHaveLength(0);
    const mine = [...room.state.ships.values()].filter((s) => s.playerId === PID_B);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.shipInstanceId).toBe(rec.shipId);
    expect(mine[0]!.isActive).toBe(true);
    expect(mine[0]!.health).toBe(300);
    expect(room._internals.lingeringSlots.has(rec.shipId)).toBe(false);
    expect(room._internals.ownerlessShips.has(rec.shipId)).toBe(false);
  }, 20_000);
});
