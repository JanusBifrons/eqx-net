/**
 * Cold sectors C6: a rebuilt sector reads its last save only after it
 * landed, and a save older than a day still restores (it never expires).
 */
import { describe, it, expect } from 'vitest';
import type { Logger } from 'pino';
import { sectorSaveLanded, trackSectorSave } from './sectorSaveBarrier.js';
import { SectorPersistence } from './SectorPersistence.js';
import type { SectorSnapshotPayload } from './SectorSnapshot.js';

const noopLogger = { info: () => undefined, warn: () => undefined } as unknown as Logger;

function deferred(): { p: Promise<unknown>; resolve: () => void; reject: () => void } {
  let resolve!: () => void, reject!: () => void;
  const p = new Promise<unknown>((res, rej) => { resolve = () => res(undefined); reject = () => rej(new Error('lost')); });
  return { p, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('cold sectors C6: the sector save barrier', () => {
  it('a rebuild waits for the last save to land, then goes', async () => {
    const save = deferred();
    trackSectorSave('galaxy-a', save.p);
    let went = false;
    void sectorSaveLanded('galaxy-a').then(() => { went = true; });
    await flush();
    expect(went, 'held while the save is in flight').toBe(false);
    save.resolve();
    await flush();
    expect(went).toBe(true);
  });

  it('a failed save never blocks the rebuild', async () => {
    const save = deferred();
    trackSectorSave('galaxy-b', save.p);
    save.reject();
    await expect(sectorSaveLanded('galaxy-b')).resolves.toBeUndefined();
  });

  it('no save in flight (or no key) goes at once', async () => {
    await expect(sectorSaveLanded('galaxy-none')).resolves.toBeUndefined();
    await expect(sectorSaveLanded(null)).resolves.toBeUndefined();
  });
});

function persistence(store: { row?: { snapshot: string; created_at: number } }, landed?: (p: SectorSnapshotPayload) => Promise<unknown>) {
  const restored: unknown[] = [];
  const p = new SectorPersistence({
    sectorKey: () => 'galaxy-sol',
    sabF32: new Float32Array(64),
    swarmRegistry: { all: () => [], has: () => false },
    swarmHealth: new Map(),
    structures: () => [{ id: 's1', owner: 'player-alice', kind: 'capital', x: 1, y: 2, isConstructed: true, constructionProgress: 100, minerals: 0, storedPower: 0 }],
    restoreStructures: (rows) => { restored.push(...rows); },
    scrapEntities: () => [],
    restoreScrap: () => undefined,
    lingeringHulls: () => [],
    restoreLingeringHulls: () => undefined,
    saveRow: (_k, payload) => { store.row = { snapshot: JSON.stringify(payload), created_at: Date.now() }; },
    ...(landed ? { saveRowLanded: (_k: string, payload: SectorSnapshotPayload) => landed(payload) } : {}),
    loadRow: () => store.row,
    logger: noopLogger,
  });
  return { p, restored };
}

describe('cold sectors C6: sector saves', () => {
  it('a save a week old still restores the player structures', () => {
    const store: { row?: { snapshot: string; created_at: number } } = {};
    persistence(store).p.persist();
    store.row!.created_at -= 7 * 24 * 60 * 60 * 1000;
    const { p, restored } = persistence(store);
    p.hydrate();
    expect(restored).toHaveLength(1);
  });

  it('persistFinal resolves once the landed write resolves, and never rejects', async () => {
    const save = deferred();
    const { p } = persistence({}, () => save.p);
    let done = false;
    const final = p.persistFinal().then(() => { done = true; });
    await flush();
    expect(done).toBe(false);
    save.resolve();
    await final;
    expect(done).toBe(true);
    const failing = persistence({}, () => Promise.reject(new Error('timeout'))).p;
    await expect(failing.persistFinal()).resolves.toBeUndefined();
  });
});
