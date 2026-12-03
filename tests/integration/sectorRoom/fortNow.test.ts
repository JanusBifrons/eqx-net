/**
 * Factions F4 M4 — a power's newly bought border fort goes up at once in its
 * sector when that sector is loaded (`SectorRoom.seedFort`), through the same
 * seeding as every galaxy base, owned `npc:<power>:fort`; once up, a second
 * call does nothing (the fort is never put up twice).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { resolveSectorConfig } from '../../../src/server/galaxy/GalaxyRegistry.js';
import { FORT_BASE_ID, fortSites } from '../../../src/core/bases/fortSites.js';
import { FortList, setFortList } from '../../../src/server/bases/fortList.js';

const P = 'verdant-reach';
const KEY = fortSites(P)[0]!;

describe('SectorRoom integration — a bought fort goes up now (F4 M4)', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => {
    setFortList(null);
    if (harness) await harness.cleanup();
    harness = undefined;
  });

  it(`${KEY}: no fort until bought; seedFort puts it up once, owned by ${P}`, { timeout: 40_000 }, async () => {
    const list = new FortList();
    setFortList(list);
    const cfg = resolveSectorConfig(KEY);
    harness = await bootSectorTestServer({
      sectorKey: KEY, droneCount: 0, testMode: true,
      asteroidConfig: cfg.asteroidConfig as never, galaxyBases: true, alienGates: cfg.alienGates,
    });
    await harness.connectActive(randomUUID());
    const room = harness.getServerRoom()!;
    const owner = `npc:${P}:${FORT_BASE_ID}`;
    const fort = () => [...room._internals.structureRegistry.all()].filter((r) => r.owner === owner);
    expect(fort(), 'not bought yet').toHaveLength(0);
    expect(room.seedFort(), 'not in the list').toBe(false);

    expect(list.add(KEY, P, 0)).toBe(true);
    expect(room.seedFort()).toBe(true);
    const placed = fort();
    expect(placed.length).toBeGreaterThan(0);
    expect(placed.some((r) => r.kind === 'shipyard'), 'its shipyard builds the patrol').toBe(true);
    expect(room.seedFort(), 'never twice').toBe(false);
    expect(fort()).toHaveLength(placed.length);
  });
});
