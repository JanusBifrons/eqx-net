/**
 * Cold sectors C5b: a roster rock (a seeded asteroid outside a cut field)
 * that broke stays broken across a rebuild, and a mined one keeps its ore
 * left. Before, the save held only the rocks still alive and hydrate only
 * restored health on rocks that exist, so a rebuild re-seeded a broken rock
 * whole beside its saved pieces: its ore came back twice.
 */
import { describe, it, expect } from 'vitest';
import type { Logger } from 'pino';
import { SectorPersistence } from './SectorPersistence.js';
import type { SectorSnapshotPayload } from './SectorSnapshot.js';

const noopLogger = { info: () => undefined, warn: () => undefined } as unknown as Logger;

type Rock = { id: string; slot: number; kind: number; fieldRock?: boolean; resources?: number; resourcesMax?: number };

/** The seed: what a fresh room spawns (three roster rocks, one field rock). */
const seedRocks = (): Rock[] => [
  { id: 'asteroid-0', slot: 0, kind: 0, resources: 100, resourcesMax: 100 },
  { id: 'asteroid-1', slot: 1, kind: 0, resources: 100, resourcesMax: 100 },
  { id: 'asteroid-2', slot: 2, kind: 0, resources: 100, resourcesMax: 100 },
  { id: 'field-0', slot: 3, kind: 0, fieldRock: true, resources: 50, resourcesMax: 50 },
];

/** One room's life: seeded rocks, a shared DB row, the C5b seams. */
function room(store: { row?: { snapshot: string; created_at: number } }, opts: { evict?: boolean } = {}) {
  const rocks = new Map(seedRocks().map((r) => [r.id, r]));
  const p = new SectorPersistence({
    sectorKey: () => 'galaxy-sol',
    sabF32: new Float32Array(64),
    swarmRegistry: { all: () => rocks.values(), has: (id) => rocks.has(id), get: (id) => rocks.get(id) ?? null },
    ...(opts.evict === false ? {} : { evictRock: (id: string) => { rocks.delete(id); } }),
    swarmHealth: new Map(),
    structures: () => [],
    restoreStructures: () => undefined,
    scrapEntities: () => [],
    restoreScrap: () => undefined,
    lingeringHulls: () => [],
    restoreLingeringHulls: () => undefined,
    saveRow: (_k: string, payload: SectorSnapshotPayload) => { store.row = { snapshot: JSON.stringify(payload), created_at: Date.now() }; },
    loadRow: () => store.row,
    logger: noopLogger,
  });
  p.hydrate();
  return { rocks, p };
}

const ore = (rocks: Map<string, Rock>) => [...rocks.values()].reduce((n, r) => n + (r.resources ?? 0), 0);

describe('cold sectors C5b: roster rocks across a rebuild', () => {
  it('ten round trips create no ore; a broken rock stays gone; a mined one keeps its ore left', () => {
    const store: { row?: { snapshot: string; created_at: number } } = {};
    let r = room(store);
    r.rocks.delete('asteroid-1'); // broke into pieces (they save as a wreck lineage)
    r.rocks.get('asteroid-2')!.resources = 30; // mined
    const total = ore(r.rocks);
    for (let i = 0; i < 10; i++) {
      r.p.persist();
      r = room(store);
      expect(ore(r.rocks), `round trip ${i + 1}`).toBe(total);
    }
    expect(r.rocks.has('asteroid-1'), 'the broken rock is not re-seeded').toBe(false);
    expect(r.rocks.get('asteroid-2')!.resources).toBe(30);
    expect(r.rocks.has('field-0'), 'a field rock is the cut field\'s to keep').toBe(true);
  });

  it('an old save (no complete-list flag) re-seeds missing rocks as before', () => {
    const store: { row?: { snapshot: string; created_at: number } } = {};
    const r = room(store);
    r.rocks.delete('asteroid-1');
    r.p.persist();
    const saved = JSON.parse(store.row!.snapshot) as SectorSnapshotPayload;
    expect(saved.rosterRocksComplete).toBe(true);
    delete saved.rosterRocksComplete;
    store.row = { snapshot: JSON.stringify(saved), created_at: Date.now() };
    expect(room(store).rocks.has('asteroid-1')).toBe(true);
  });

  it('an untouched rock saves no ore field (the seed holds it)', () => {
    const store: { row?: { snapshot: string; created_at: number } } = {};
    room(store).p.persist();
    const saved = JSON.parse(store.row!.snapshot) as SectorSnapshotPayload;
    expect(saved.swarm.map((e) => e.entityId)).toEqual(['asteroid-0', 'asteroid-1', 'asteroid-2']);
    expect(saved.swarm.every((e) => e.resources === undefined)).toBe(true);
  });
});
