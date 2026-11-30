/**
 * A ship saved while parked on a freight dock's apron (the crane bay) comes
 * back on the apron after a server restart. The join nudge pushed a resumed
 * hull off the dock's whole footprint box, which covers its open apron, so it
 * came back ~200 u off the bay. A resumed hull is only moved off a structure's
 * solid collider parts (what a ship really hits).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { getPlayerShipStore } from '../../../src/server/db/PersistenceWorker.js';

type Server = { initialSpawnPositions: Map<string, { x: number; y: number }> };

describe('SectorRoom integration — a ship saved on the dock apron resumes there', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => {
    if (harness) await harness.cleanup();
    harness = undefined;
  }, 10_000);

  async function resume(x: number, y: number): Promise<{ x: number; y: number }> {
    const pid = randomUUID();
    harness = await bootSectorTestServer({
      sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [], galaxyBases: false, alienGates: false,
      prebuiltStructures: [{ kind: 'freight_dock', x: 0, y: 0 }],
      prebuiltStructuresOwner: pid,
    });
    const store = getPlayerShipStore();
    const shipId = store.create({ playerId: pid, userId: null, kind: 'fighter', sectorKey: 'sol-prime', x, y, health: 400 }).shipId;
    store.markStored(shipId, { x, y, vx: 0, vy: 0, angle: 0, angvel: 0, health: 400, sectorKey: 'sol-prime' });
    await harness.connectActive(pid, { shipId, shipKind: 'fighter' });
    return (harness.getServerRoom() as unknown as Server).initialSpawnPositions.get(pid)!;
  }

  it('restores at its stored spot on the crane bay, not nudged off the footprint box', { timeout: 30_000 }, async () => {
    expect(await resume(100, 470)).toEqual({ x: 100, y: 470 });
  });

  it('a ship saved inside the dock body (built over while away) is still moved clear', { timeout: 30_000 }, async () => {
    const p = await resume(0, 0);
    expect(Math.hypot(p.x, p.y)).toBeGreaterThan(100);
  });
});
