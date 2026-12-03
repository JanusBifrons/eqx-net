/**
 * Economy v2 W5a (plan peppy-jumping-pinwheel) — UNPACKING a packed hull into
 * the roster, through a real SectorRoom and the real `unpack_hull` message.
 *
 *  1. the owner's storage inspector lists the packed hull (owner-only ids);
 *  2. F3 S2: unpacking needs a Shipyard on the storage's network (the
 *     happy path is in shipyard.test.ts); with none it is refused and the
 *     crate stays put;
 *  3. refusals: no such crate, someone else's storage (the crate stays put).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { matchMaker } from 'colyseus';
import { bootSectorTestServer, withCapitalCrates, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { getPlayerShipStore } from '../../../src/server/db/PersistenceWorker.js';
import type { BlueprintResult } from '../../../src/shared-types/blueprints.js';

function room(id: string): SectorRoom {
  return matchMaker.getLocalRoomById(id) as unknown as SectorRoom;
}

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

describe('SectorRoom integration — unpacking hulls (economy v2 W5a)', () => {
  let harness: SectorTestHarness;
  beforeEach(async () => {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [] });
  }, 15_000);
  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  it('with no Shipyard on the network the crate stays put; refuses the wrong cases', { timeout: 40_000 }, async () => {
    const pid = randomUUID();
    const cr = await harness.connectActive(pid, { spawnX: 0, spawnY: 900, shipKind: 'fighter', initialCargo: withCapitalCrates() });
    const internal = room(cr.roomId)._internals;
    const results: BlueprintResult[] = [];
    cr.onMessage('blueprint_result', (m: BlueprintResult) => results.push(m));
    const unpack = async (networkEntityId: number, kind: string): Promise<BlueprintResult> => {
      const n = results.length;
      // The REAL client payload: tradeClient's send() always adds `type`.
      cr.send('unpack_hull', { type: 'unpack_hull', networkEntityId, kind });
      expect(await until(() => results.length > n, 4000)).toBe(true);
      return results[results.length - 1]!;
    };

    cr.send('place_structure', { type: 'place_structure', kind: 'capital', x: 0, y: 0 });
    expect(await until(() => [...internal.structureRegistry.all()].some((s) => s.owner === pid), 5000)).toBe(true);
    const cap = [...internal.structureRegistry.all()].find((s) => s.owner === pid)!;
    const capEid = internal.swarmRegistry.get(cap.id)!.entityId;
    cap.hold = { goods: {}, blueprints: [], packed: [{ product: 'hull:gunship', quality: 50 }, { product: 'structure:smelter', quality: 30 }] };

    const before = getPlayerShipStore().listByPlayer(pid).length;
    // No interceptor crate here.
    expect((await unpack(capEid, 'interceptor')).ok).toBe(false);
    // F3 S2: no Shipyard on this network: refused, nothing moves.
    const none = await unpack(capEid, 'gunship');
    expect(none.ok).toBe(false);
    expect(none.message).toMatch(/needs a Shipyard/);
    expect(cap.hold.packed).toHaveLength(2);
    expect(getPlayerShipStore().listByPlayer(pid)).toHaveLength(before);
  });

  it('someone else’s storage is refused', { timeout: 30_000 }, async () => {
    const owner = randomUUID();
    const thief = randomUUID();
    const a = await harness.connectActive(owner, { spawnX: 0, spawnY: 900, shipKind: 'fighter', initialCargo: withCapitalCrates() });
    const internal = room(a.roomId)._internals;
    a.send('place_structure', { type: 'place_structure', kind: 'capital', x: 0, y: 0 });
    expect(await until(() => [...internal.structureRegistry.all()].some((s) => s.owner === owner), 5000)).toBe(true);
    const cap = [...internal.structureRegistry.all()].find((s) => s.owner === owner)!;
    cap.hold = { goods: {}, blueprints: [], packed: [{ product: 'hull:gunship', quality: 50 }] };
    const b = await harness.connectActive(thief, { spawnX: 600, spawnY: 900, shipKind: 'fighter' });
    const results: BlueprintResult[] = [];
    b.onMessage('blueprint_result', (m: BlueprintResult) => results.push(m));
    b.send('unpack_hull', { type: 'unpack_hull', networkEntityId: internal.swarmRegistry.get(cap.id)!.entityId, kind: 'gunship' });
    expect(await until(() => results.length > 0, 4000)).toBe(true);
    expect(results[0]!.ok).toBe(false);
    expect(cap.hold.packed).toHaveLength(1);
  });
});
