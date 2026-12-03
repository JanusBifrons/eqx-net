/**
 * Factions F4 M4 — a power's newly bought border fort goes up at once in its
 * sector when that sector is loaded (`SectorRoom.seedFort`), through the same
 * seeding as every galaxy base, owned `npc:<power>:fort`; once up, a second
 * call does nothing (the fort is never put up twice). Its yard then builds
 * its first patrol ship from the bought materials and launches it (no free
 * ships).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { resolveSectorConfig } from '../../../src/server/galaxy/GalaxyRegistry.js';
import { FORT_BASE_ID, fortSites } from '../../../src/core/bases/fortSites.js';
import { FortList, setFortList } from '../../../src/server/bases/fortList.js';

const P = 'verdant-reach';
const KEY = fortSites(P)[0]!;
const OWNER = `npc:${P}:${FORT_BASE_ID}`;

describe('SectorRoom integration — a bought fort goes up now (F4 M4)', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => {
    setFortList(null);
    if (harness) await harness.cleanup();
    harness = undefined;
  });

  async function boot(): Promise<{ list: FortList; room: NonNullable<ReturnType<SectorTestHarness['getServerRoom']>> }> {
    const list = new FortList();
    setFortList(list);
    const cfg = resolveSectorConfig(KEY);
    harness = await bootSectorTestServer({
      sectorKey: KEY, droneCount: 0, testMode: true,
      asteroidConfig: cfg.asteroidConfig as never, galaxyBases: true, alienGates: cfg.alienGates,
    });
    await harness.connectActive(randomUUID());
    return { list, room: harness.getServerRoom()! };
  }

  it(`${KEY}: no fort until bought; seedFort puts it up once, owned by ${P}`, { timeout: 40_000 }, async () => {
    const { list, room } = await boot();
    const fort = () => [...room._internals.structureRegistry.all()].filter((r) => r.owner === OWNER);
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

  it(`${KEY}: the bought fort's yard builds its first patrol ship from its materials and launches it`, { timeout: 60_000 }, async () => {
    const { list, room } = await boot();
    const internals = room._internals;
    list.add(KEY, P, 0);
    expect(room.seedFort()).toBe(true);
    const yard = [...internals.structureRegistry.all()].find((r) => r.owner === OWNER && r.kind === 'shipyard')!;
    const fortShips = (): number => [...internals.swarmRegistry.all()].filter((r) => r.id.startsWith('patrol-')).length;
    const before = fortShips();
    for (let i = 0; i < 300 && fortShips() === before; i++) internals.pulseStructureGrid();
    const y = yard as unknown as Record<string, unknown>;
    const state = { recipe: y['recipe'], packOutput: y['packOutput'], active: y['isActive'], powered: y['isPowered'], constructed: y['isConstructed'], minerals: y['minerals'], unpacking: (y['unpacking'] as unknown[] | undefined)?.length ?? 0, bp: (y['blueprint'] as { product?: string } | undefined)?.product, before };
    expect(fortShips(), JSON.stringify(state)).toBeGreaterThan(before);
  });
});
