/**
 * Battle rooms (battleRooms.ts) keep the enemy closing with `aggro` steps that
 * mark the enemy hostile to every pilot. A pilot who spectates (free camera,
 * or `startMode=command`) leaves `playerToSlot` while their hull is parked, so
 * the old loop marked nobody and the fight never started. "Spectating doesn't
 * dodge a fight": a spectating pilot is still marked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initSceneScript, type SceneRoomHost } from './sceneRoomHooks.js';
import { unregisterScenePerfRoom } from './scenePerfRegistry.js';

vi.mock('../../db/PersistenceWorker.js', () => ({ getPlayerShipStore: () => null }));

function host(flying: string[], spectating: string[]) {
  const marked: Array<[string, string]> = [];
  const h = {
    perfSource: { scenePerf: () => null },
    serverTick: () => 100,
    sectorKey: () => null,
    playerToSlot: () => new Map(flying.map((p, i) => [p, i])),
    spectateParkedHull: new Map(spectating.map((p) => [p, `hull-${p}`])),
    swarmSpawner: () => ({ spawnDrone: () => true, spawnAsteroid: () => true }),
    swarmRegistry: { get: (id: string) => ({ id, entityId: 7 }) },
    swarmHealth: () => new Map(),
    swarmShield: () => new Map(),
    swarmShieldLastDmg: () => new Map(),
    aiController: () => ({ markHostile: (bot: string, pid: string) => { marked.push([bot, pid]); } }),
    broadcast: () => {},
    spawnLivingWorldBot: () => true,
    snapshotRestore: { restoreLingeringHulls: () => {} },
    lingeringSlots: new Map(),
    fleet: { setStance: () => {}, setMode: () => {}, applyOrder: () => {} },
    capitalWrecks: () => null,
    rigSceneHooks: () => ({}),
  } as unknown as SceneRoomHost;
  return { h, marked };
}

describe('scene aggro reaches spectating pilots', () => {
  let src: SceneRoomHost['perfSource'] | null = null;
  afterEach(() => { if (src) unregisterScenePerfRoom(src); src = null; });

  it('marks the enemy hostile to a pilot who spectates, and to one who flies (once each)', () => {
    const { h, marked } = host(['flyer'], ['watcher']);
    src = h.perfSource;
    const { runner } = initSceneScript(h, [{ atMs: 0, action: 'aggro', tag: 'red', count: 1 }]);
    runner.start(0);
    runner.tick(1);
    expect(marked.map(([, p]) => p).sort()).toEqual(['flyer', 'watcher']);
  });

  it('a pilot in both maps is marked once', () => {
    const { h, marked } = host(['p'], ['p']);
    src = h.perfSource;
    const { runner } = initSceneScript(h, [{ atMs: 0, action: 'aggro', tag: 'red', count: 1 }]);
    runner.start(0);
    runner.tick(1);
    expect(marked).toHaveLength(1);
  });
});
