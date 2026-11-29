/**
 * Phase-5 regression lock (Equinox Bugs doc, 2026-06-14):
 *
 *   "Structures are lost after server reset… wtf is this? It should save a
 *    snapshot, surely?!"
 *
 * Before this, `SectorPersistence` only persisted swarm HEALTH and the hydrate
 * side filtered `kind !== 1`, so placed structures (their owner / subtype /
 * construction / minerals / power, all in the server `StructureRegistry`) were
 * never written NOR restored. This test drives the persist→hydrate round-trip
 * with injected fakes and asserts a placed structure survives: it is written
 * into the snapshot payload and handed back to the restore callback intact.
 */
import { describe, it, expect, vi } from 'vitest';
import type { Logger } from 'pino';
import { SectorPersistence, STRUCTURE_PERSIST_COALESCE_MS, type PersistableStructure } from './SectorPersistence.js';
import type {
  SectorSnapshotPayload,
  SectorSnapshotStructure,
  SectorSnapshotScrap,
  SectorSnapshotLingeringHull,
} from './SectorSnapshot.js';
import { CURRENT_SCHEMA_VERSION } from './SectorSnapshot.js';
import { STRUCTURE_KIND_CATALOGUE_VERSION, getStructureKind } from '../../shared-types/structureKinds.js';
import { restoreRecipeQueue } from '../structures/productionQueue.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';

const noopLogger = { info: () => undefined, warn: () => undefined } as unknown as Logger;

function makeStructure(over: Partial<PersistableStructure> = {}): PersistableStructure {
  return {
    id: 'pstruct-7',
    owner: 'player-alice',
    kind: 'capital',
    x: 1234,
    y: -567,
    isConstructed: true,
    constructionProgress: 100,
    minerals: 42,
    storedPower: 0,
    ...over,
  };
}

function makeDeps(
  structures: PersistableStructure[],
  restore: (rows: readonly SectorSnapshotStructure[]) => void,
  scrap: SectorSnapshotScrap[] = [],
  restoreScrap: (rows: readonly SectorSnapshotScrap[]) => void = () => undefined,
  lingeringHulls: SectorSnapshotLingeringHull[] = [],
  restoreLingeringHulls: (rows: readonly SectorSnapshotLingeringHull[]) => void = () => undefined,
) {
  let storedRow: { snapshot: string; created_at: number } | undefined;
  const swarmHealth = new Map<string, number>();
  for (const s of structures) swarmHealth.set(s.id, 333);
  return {
    deps: {
      sectorKey: () => 'galaxy-sol',
      sabF32: new Float32Array(64),
      swarmRegistry: { all: () => [], has: () => false },
      swarmHealth,
      structures: () => structures,
      restoreStructures: restore,
      scrapEntities: () => scrap,
      restoreScrap,
      lingeringHulls: () => lingeringHulls,
      restoreLingeringHulls,
      saveRow: (_key: string, payload: SectorSnapshotPayload) => {
        storedRow = { snapshot: JSON.stringify(payload), created_at: Date.now() };
      },
      loadRow: () => storedRow,
      logger: noopLogger,
    },
    readStored: () => storedRow,
  };
}

function makeLingeringHull(over: Partial<SectorSnapshotLingeringHull> = {}): SectorSnapshotLingeringHull {
  return {
    shipInstanceId: 'ship-abc',
    playerId: 'player-bob',
    kind: 'fighter',
    x: 111,
    y: 222,
    vx: 1,
    vy: 2,
    angle: 0.3,
    angvel: 0.01,
    health: 400,
    shieldDown: false,
    ...over,
  };
}

function makeScrap(over: Partial<SectorSnapshotScrap> = {}): SectorSnapshotScrap {
  return {
    entityId: 'scrap-3-0',
    parentShipKind: 'havok',
    componentIndex: 1,
    x: 700,
    y: -200,
    vx: 12,
    vy: -3,
    angle: 0.5,
    health: 18,
    ...over,
  };
}

describe('SectorPersistence — structures survive a server restart', () => {
  it('persist() writes the full structure state into the snapshot payload', () => {
    const struct = makeStructure();
    const { deps, readStored } = makeDeps([struct], () => undefined);
    new SectorPersistence(deps).persist();

    const payload = JSON.parse(readStored()!.snapshot) as SectorSnapshotPayload;
    expect(payload.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(payload.structures).toHaveLength(1);
    expect(payload.structures![0]).toMatchObject({
      entityId: 'pstruct-7',
      owner: 'player-alice',
      kind: 'capital',
      x: 1234,
      y: -567,
      health: 333,
      isConstructed: true,
      constructionProgress: 100,
      minerals: 42,
      storedPower: 0,
    });
  });

  it('T4b: Freight Dock standing orders round-trip through persist → hydrate', () => {
    const orders = [{ good: 'alloy', mode: 'import' as const, level: 200 }, { good: 'fuel', mode: 'export' as const, level: 50 }];
    const struct = makeStructure({ kind: 'freight_dock', freightOrders: orders });
    let restored: readonly SectorSnapshotStructure[] = [];
    const { deps } = makeDeps([struct], (rows) => { restored = rows; });
    const persistence = new SectorPersistence(deps);
    persistence.persist();
    persistence.hydrate();
    expect(restored[0]!.freightOrders).toEqual(orders);
  });

  it('capture 4E S6: a fallen NPC base piece keeps its originBase through persist → hydrate; an old row has none', () => {
    let restored: readonly SectorSnapshotStructure[] = [];
    const { deps } = makeDeps([makeStructure({ owner: 'none:s0', kind: 'solar', originBase: 'npc:core:b0' }), makeStructure({ id: 'p2', kind: 'solar' })], (rows) => { restored = rows; });
    const persistence = new SectorPersistence(deps);
    persistence.persist();
    persistence.hydrate();
    expect(restored[0]!.originBase).toBe('npc:core:b0');
    expect('originBase' in restored[1]!, 'a row from no NPC base writes no key').toBe(false);
  });

  it('build mirror (4A): a mirrored structure keeps its mirror flag through persist → hydrate', () => {
    let restored: readonly SectorSnapshotStructure[] = [];
    const { deps } = makeDeps([makeStructure({ kind: 'solar', rot: 90, mirror: true }), makeStructure({ id: 'p2', kind: 'solar' })], (rows) => { restored = rows; });
    const persistence = new SectorPersistence(deps);
    persistence.persist();
    persistence.hydrate();
    expect(restored[0]!.mirror).toBe(true);
    expect(restored[0]!.rot).toBe(90);
    expect('mirror' in restored[1]!, 'an unmirrored row writes no key').toBe(false);
  });

  it('base platforms: a 30° turn survives persist → hydrate (degrees, no migration)', () => {
    let restored: readonly SectorSnapshotStructure[] = [];
    const { deps } = makeDeps([makeStructure({ kind: 'solar', rot: 30 }), makeStructure({ id: 'p2', kind: 'solar', rot: 270 })], (rows) => { restored = rows; });
    const persistence = new SectorPersistence(deps);
    persistence.persist();
    persistence.hydrate();
    expect(restored[0]!.rot).toBe(30);
    expect(restored[1]!.rot, 'an old quarter turn keeps its value').toBe(270);
  });

  it('a refinery breaking down a rock chunk keeps the chunk and its ore left through persist → hydrate', () => {
    const chunk = { product: 'chunk:rock', quality: 0, uid: 'rc-1', weight: 250, ore: { minerals: 7000 } };
    const struct = makeStructure({ kind: 'refinery', recipe: 'refine_rock_chunk', prodLoaded: true, prodProgress: 3, prodChunk: chunk });
    let restored: readonly SectorSnapshotStructure[] = [];
    const { deps } = makeDeps([struct], (rows) => { restored = rows; });
    const persistence = new SectorPersistence(deps);
    persistence.persist();
    chunk.ore.minerals = 1; // the saved row is a copy, not the live chunk
    persistence.hydrate();
    expect(restored[0]!.prodChunk).toEqual({ product: 'chunk:rock', quality: 0, uid: 'rc-1', weight: 250, ore: { minerals: 7000 } });
  });

  it('building panels B4: a recipe queue and its repeat flag survive persist → hydrate → restore; bad ids are dropped', () => {
    const yard = makeStructure({
      kind: 'shipyard', recipe: 'build_interceptor', prodCount: 1,
      prodQueue: ['build_gunship', 'not_a_recipe', 'smelt_alloy', 'build_heavy'],
      prodQueueRepeat: true,
    });
    const plain = makeStructure({ id: 'p2', kind: 'shipyard', recipe: 'build_gunship' });
    let restored: readonly SectorSnapshotStructure[] = [];
    const { deps } = makeDeps([yard, plain], (rows) => { restored = rows; });
    const persistence = new SectorPersistence(deps);
    persistence.persist();
    persistence.hydrate();
    expect(restored[0]!.recipe, 'the head is still saved as recipe').toBe('build_interceptor');
    expect(restored[0]!.prodQueueRepeat).toBe(true);
    expect('prodQueue' in restored[1]!, 'no queue writes no key').toBe(false);
    expect('prodQueueRepeat' in restored[1]!).toBe(false);
    // The restore seam keeps only known ids this kind can run.
    const rec = { kind: 'shipyard' } as StructureRecord;
    restoreRecipeQueue(rec, restored[0]!.prodQueue, restored[0]!.prodQueueRepeat);
    expect(rec.prodQueue).toEqual(['build_gunship', 'build_heavy']);
    expect(rec.prodQueueRepeat).toBe(true);
  });

  it('persist() saves NPC-owned structures too (cold sectors C5a: a rebuild restores them)', () => {
    const mine = makeStructure();
    const npc = makeStructure({ entityId: 'pstruct-8', owner: 'npc:traders:t1' });
    const { deps, readStored } = makeDeps([mine, npc], () => undefined);
    new SectorPersistence(deps).persist();
    const payload = JSON.parse(readStored()!.snapshot) as SectorSnapshotPayload;
    expect(payload.structures!.map((r) => r.owner)).toEqual(['player-alice', 'npc:traders:t1']);
  });

  it('hydrate() hands the persisted structures back to the restore callback', () => {
    const struct = makeStructure({ id: 'pstruct-9', kind: 'solar', minerals: 5 });
    const restore = vi.fn();
    const { deps } = makeDeps([struct], restore);
    const persistence = new SectorPersistence(deps);
    persistence.persist(); // writes the row
    persistence.hydrate(); // reads it back

    expect(restore).toHaveBeenCalledTimes(1);
    const rows = restore.mock.calls[0]![0] as readonly SectorSnapshotStructure[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entityId: 'pstruct-9', kind: 'solar', minerals: 5, health: 333 });
  });

  it('hydrate() does not call restore when there are no structures', () => {
    const restore = vi.fn();
    const { deps } = makeDeps([], restore);
    const persistence = new SectorPersistence(deps);
    persistence.persist();
    persistence.hydrate();
    expect(restore).not.toHaveBeenCalled();
  });
});

describe('SectorPersistence — scrap survives a server restart (v4)', () => {
  it('persist() writes scrap into the payload and hydrate() hands it to restoreScrap', () => {
    const scrap = makeScrap();
    const restoreScrap = vi.fn();
    const { deps, readStored } = makeDeps([], () => undefined, [scrap], restoreScrap);
    const persistence = new SectorPersistence(deps);
    persistence.persist();

    const payload = JSON.parse(readStored()!.snapshot) as SectorSnapshotPayload;
    expect(payload.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(payload.scrap).toHaveLength(1);
    expect(payload.scrap![0]).toMatchObject({
      entityId: 'scrap-3-0',
      parentShipKind: 'havok',
      componentIndex: 1,
      x: 700,
      y: -200,
      vx: 12,
      vy: -3,
      angle: 0.5,
      health: 18,
    });

    persistence.hydrate();
    expect(restoreScrap).toHaveBeenCalledTimes(1);
    const rows = restoreScrap.mock.calls[0]![0] as readonly SectorSnapshotScrap[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entityId: 'scrap-3-0', parentShipKind: 'havok', health: 18 });
  });

  it('omits the scrap array entirely when there is none', () => {
    const { deps, readStored } = makeDeps([], () => undefined, []);
    new SectorPersistence(deps).persist();
    const payload = JSON.parse(readStored()!.snapshot) as SectorSnapshotPayload;
    expect(payload.scrap).toBeUndefined();
  });
});

describe('SectorPersistence — lingering hulls survive a server restart (v5)', () => {
  it('persist() writes lingering hulls and hydrate() hands them to the restore callback', () => {
    const hull = makeLingeringHull();
    const restoreHulls = vi.fn();
    const { deps, readStored } = makeDeps([], () => undefined, [], () => undefined, [hull], restoreHulls);
    const persistence = new SectorPersistence(deps);
    persistence.persist();

    const payload = JSON.parse(readStored()!.snapshot) as SectorSnapshotPayload;
    expect(payload.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(payload.lingeringHulls).toHaveLength(1);
    expect(payload.lingeringHulls![0]).toMatchObject({
      shipInstanceId: 'ship-abc',
      playerId: 'player-bob',
      kind: 'fighter',
      x: 111,
      y: 222,
      health: 400,
      shieldDown: false,
    });

    persistence.hydrate();
    expect(restoreHulls).toHaveBeenCalledTimes(1);
    const rows = restoreHulls.mock.calls[0]![0] as readonly SectorSnapshotLingeringHull[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ shipInstanceId: 'ship-abc', playerId: 'player-bob', health: 400 });
  });

  it('omits the lingeringHulls array when there is none', () => {
    const { deps, readStored } = makeDeps([], () => undefined, [], () => undefined, []);
    new SectorPersistence(deps).persist();
    const payload = JSON.parse(readStored()!.snapshot) as SectorSnapshotPayload;
    expect(payload.lingeringHulls).toBeUndefined();
  });

  // RTS slice 9 — the wingman's standing job + squads ride along (optional,
  // additive: no schema bump).
  it('persists the wingman fields + squads[] and hydrates squads AFTER the hulls', () => {
    const hull = makeLingeringHull({
      mode: 'patrol',
      modeData: { route: [[0, 0], [500, 0]] },
      stance: 'aggressive',
      squadId: 'sq-3',
    });
    const squad = {
      id: 'sq-3', ownerId: 'player-bob', leaderId: 'ship-abc',
      memberIds: ['ship-abc', 'ship-def'], shape: 'line' as const, mode: 'hunt' as const,
    };
    const calls: string[] = [];
    const restoreHulls = vi.fn(() => { calls.push('hulls'); });
    const restoreSquads = vi.fn(() => { calls.push('squads'); });
    const { deps, readStored } = makeDeps([], () => undefined, [], () => undefined, [hull], restoreHulls);
    const persistence = new SectorPersistence({ ...deps, fleetSquads: () => [squad], restoreFleetSquads: restoreSquads });
    persistence.persist();

    const payload = JSON.parse(readStored()!.snapshot) as SectorSnapshotPayload;
    expect(payload.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(payload.lingeringHulls![0]).toMatchObject({
      mode: 'patrol', modeData: { route: [[0, 0], [500, 0]] }, stance: 'aggressive', squadId: 'sq-3',
    });
    expect(payload.squads).toEqual([squad]);

    persistence.hydrate();
    expect(calls).toEqual(['hulls', 'squads']);
    expect((restoreHulls.mock.calls[0] as unknown[])[0]).toEqual([expect.objectContaining({ mode: 'patrol', stance: 'aggressive' })]);
    expect((restoreSquads.mock.calls[0] as unknown[])[0]).toEqual([squad]);
  });

  it('an OLD v7 snapshot without the wingman fields still hydrates its hulls (default brains, no squads)', () => {
    const hull = makeLingeringHull();
    const restoreHulls = vi.fn();
    const restoreSquads = vi.fn();
    const { deps } = makeDeps([], () => undefined, [], () => undefined, [], restoreHulls);
    // A row as written before slice 9: same version, no squads[], no hull fields.
    const old: SectorSnapshotPayload = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      structureCatalogueVersion: STRUCTURE_KIND_CATALOGUE_VERSION,
      sectorKey: 'galaxy-sol',
      savedAtMs: Date.now(),
      swarm: [],
      lingeringHulls: [hull],
    };
    const persistence = new SectorPersistence({
      ...deps,
      loadRow: () => ({ snapshot: JSON.stringify(old), created_at: Date.now() }),
      restoreFleetSquads: restoreSquads,
    });
    persistence.hydrate();
    expect(restoreHulls).toHaveBeenCalledTimes(1);
    const row = (restoreHulls.mock.calls[0] as unknown[])[0] as SectorSnapshotLingeringHull[];
    expect(row[0]!.mode).toBeUndefined();
    expect(restoreSquads).not.toHaveBeenCalled();
  });

  it('omits squads[] when the fleet has none', () => {
    const { deps, readStored } = makeDeps([], () => undefined, [], () => undefined, [makeLingeringHull()]);
    new SectorPersistence({ ...deps, fleetSquads: () => [] }).persist();
    const payload = JSON.parse(readStored()!.snapshot) as SectorSnapshotPayload;
    expect(payload.squads).toBeUndefined();
  });
});

describe('SectorPersistence — structure-catalogue version gate (campaign 6.2)', () => {
  // Anti-patterns review C-core 4 / Part D #19: STRUCTURE_KIND_CATALOGUE_VERSION
  // was write-only — nothing validated it at hydrate, unlike the roster's
  // SHIP_KIND_CATALOGUE_VERSION drift handling. A catalogue change between save
  // and restart could hydrate structure rows whose stats (health vs maxHealth,
  // constructionProgress vs constructionCost) were minted under a different
  // catalogue. The snapshot now stamps the version at persist; hydrate discards
  // ONLY the structures[] portion on mismatch (asteroid health / scrap /
  // lingering hulls are not structure-catalogue-coupled and still restore).

  it('persist stamps the LIVE structure catalogue version onto the payload', () => {
    const { deps, readStored } = makeDeps([makeStructure()], () => undefined);
    new SectorPersistence(deps).persist();
    const row = readStored();
    expect(row).toBeDefined();
    const payload = JSON.parse(row!.snapshot) as SectorSnapshotPayload;
    expect(payload.structureCatalogueVersion).toBe(STRUCTURE_KIND_CATALOGUE_VERSION);
  });

  it('hydrate restores structures when the stamped version matches (round-trip)', () => {
    const restored: SectorSnapshotStructure[][] = [];
    const { deps } = makeDeps([makeStructure()], (rows) => restored.push([...rows]));
    const p = new SectorPersistence(deps);
    p.persist();
    p.hydrate();
    expect(restored).toHaveLength(1);
    expect(restored[0]![0]!.kind).toBe('capital');
  });

  it('hydrate DISCARDS structures on a mismatched catalogue version — but still restores lingering hulls', () => {
    const restoredStructures = vi.fn();
    const restoredHulls = vi.fn();
    const { deps } = makeDeps(
      [makeStructure()],
      restoredStructures,
      [],
      () => undefined,
      [makeLingeringHull()],
      restoredHulls,
    );
    const p = new SectorPersistence(deps);
    p.persist();
    // Simulate a catalogue bump between save and restart: rewrite the stored
    // row with a STALE stamped version (everything else untouched). Version 1:
    // the bumps since then include unflagged ones (`STRUCTURE_KIND_WIPES`), so
    // the whole set is discarded; LIVE - 1 may be a per-kind (no-wipe) bump.
    const row = deps.loadRow('galaxy-sol')!;
    const payload = JSON.parse(row.snapshot) as SectorSnapshotPayload;
    payload.structureCatalogueVersion = 1;
    deps.saveRow('galaxy-sol', payload);
    p.hydrate();
    expect(restoredStructures).not.toHaveBeenCalled();
    expect(restoredHulls).toHaveBeenCalledTimes(1);
  });

  it('a base saved off the deck (before 24) is cleared and its cost refunded to the owner (deck only P)', () => {
    {
      const restored = vi.fn();
      const built = makeStructure({ id: 'a', kind: 'solar' });
      const blueprint = makeStructure({ id: 'b', kind: 'battery', isConstructed: false, constructionProgress: 7 });
      const npc = makeStructure({ id: 'c', kind: 'connector', owner: 'npc:core:base-1' });
      const { deps } = makeDeps([built, blueprint, npc], restored);
      const credits = new Map<string, number>();
      const wallet = { credit: (p: string, n: number) => { credits.set(p, (credits.get(p) ?? 0) + n); return credits.get(p)!; } };
      let saves = 0;
      const save = deps.saveRow;
      const p = new SectorPersistence({ ...deps, saveRow: (k, pl) => { saves += 1; save(k, pl); }, refundWallet: () => wallet });
      p.persist();
      const payload = JSON.parse(deps.loadRow('galaxy-sol')!.snapshot) as SectorSnapshotPayload;
      payload.structureCatalogueVersion = 23;
      deps.saveRow('galaxy-sol', payload);
      p.hydrate();
      // Cleared: nothing comes back.
      expect(restored).not.toHaveBeenCalled();
      // Built: the kind's cost; a blueprint: the minerals delivered; NPC: nothing.
      expect(credits.get('player-alice')).toBe(getStructureKind('solar').constructionCost + 7);
      expect([...credits.keys()]).toEqual(['player-alice']);
      // The live version is stamped in the hydrate, before the credits.
      expect(saves).toBe(2);
      expect((JSON.parse(deps.loadRow('galaxy-sol')!.snapshot) as SectorSnapshotPayload).structureCatalogueVersion)
        .toBe(STRUCTURE_KIND_CATALOGUE_VERSION);
    }
  });

  it('hydrating twice from the pre-refund save pays once (restart after the refund)', () => {
    const { deps } = makeDeps([makeStructure({ kind: 'solar' })], () => undefined);
    const credits: number[] = [];
    let stampedBeforeCredit = true;
    const wallet = {
      credit: (_p: string, n: number) => {
        const v = (JSON.parse(deps.loadRow('galaxy-sol')!.snapshot) as SectorSnapshotPayload).structureCatalogueVersion;
        if (v !== STRUCTURE_KIND_CATALOGUE_VERSION) stampedBeforeCredit = false;
        credits.push(n);
        return n;
      },
    };
    new SectorPersistence({ ...deps, refundWallet: () => wallet }).persist();
    const payload = JSON.parse(deps.loadRow('galaxy-sol')!.snapshot) as SectorSnapshotPayload;
    payload.structureCatalogueVersion = 23;
    deps.saveRow('galaxy-sol', payload);
    // Two starts in a row, each a fresh room reading the one stored save.
    new SectorPersistence({ ...deps, structures: () => [], refundWallet: () => wallet }).hydrate();
    new SectorPersistence({ ...deps, structures: () => [], refundWallet: () => wallet }).hydrate();
    expect(credits).toEqual([getStructureKind('solar').constructionCost]);
    expect(stampedBeforeCredit).toBe(true);
  });

  it('a sealed room (no wallet) clears without paying', () => {
    const { deps } = makeDeps([makeStructure({ kind: 'solar' })], () => undefined);
    const p = new SectorPersistence({ ...deps, refundWallet: () => null });
    p.persist();
    const payload = JSON.parse(deps.loadRow('galaxy-sol')!.snapshot) as SectorSnapshotPayload;
    payload.structureCatalogueVersion = 23;
    deps.saveRow('galaxy-sol', payload);
    expect(() => p.hydrate()).not.toThrow();
  });
});

describe('SectorPersistence — event-driven throttled persist (campaign 6.3)', () => {
  // Part D #14: snapshots were written only by the 60 s cadence (+ onDispose),
  // so a structure placed then lost to a CRASH inside that window vanished.
  // `persistSoon()` closes it: schedule-once coalesce — the persist fires
  // STRUCTURE_PERSIST_COALESCE_MS after the FIRST event of a burst (later
  // events in the window ride the same write), bounding the crash window at
  // ~the coalesce window instead of 60 s.

  it('persistSoon coalesces a burst into ONE persist after the window', () => {
    vi.useFakeTimers();
    try {
      let saves = 0;
      const { deps } = makeDeps([makeStructure()], () => undefined);
      const origSave = deps.saveRow;
      deps.saveRow = (key, payload) => { saves += 1; origSave(key, payload); };
      const p = new SectorPersistence(deps);
      p.persistSoon();
      p.persistSoon();
      p.persistSoon();
      expect(saves).toBe(0);
      vi.advanceTimersByTime(STRUCTURE_PERSIST_COALESCE_MS + 10);
      expect(saves).toBe(1);
      // A later event schedules a fresh write.
      p.persistSoon();
      vi.advanceTimersByTime(STRUCTURE_PERSIST_COALESCE_MS + 10);
      expect(saves).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('persistSoon is a no-op for engineering rooms (sectorKey null)', () => {
    vi.useFakeTimers();
    try {
      let saves = 0;
      const { deps } = makeDeps([makeStructure()], () => undefined);
      deps.sectorKey = () => null;
      deps.saveRow = () => { saves += 1; };
      new SectorPersistence(deps).persistSoon();
      vi.advanceTimersByTime(STRUCTURE_PERSIST_COALESCE_MS * 2);
      expect(saves).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dispose cancels a pending scheduled persist (room teardown owns the final write)', () => {
    vi.useFakeTimers();
    try {
      let saves = 0;
      const { deps } = makeDeps([makeStructure()], () => undefined);
      deps.saveRow = () => { saves += 1; };
      const p = new SectorPersistence(deps);
      p.persistSoon();
      p.dispose();
      vi.advanceTimersByTime(STRUCTURE_PERSIST_COALESCE_MS * 2);
      expect(saves).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
