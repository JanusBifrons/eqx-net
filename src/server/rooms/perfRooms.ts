/**
 * Perf scenes (plan prancy-squishing-donut P1): one test room per catalogue
 * entry, `perf-<id>`, played by `pnpm perf:scenes`. Moved out of `index.ts`
 * (god-file cap).
 */
import type { Server } from 'colyseus';
import { PERF_SCENES, type PerfScene } from '../../shared-types/perf/perfScenes.js';
import { resolveSectorConfig } from '../galaxy/GalaxyRegistry.js';
import { BASE_FLOW_OPTS, RIG_TERMINAL } from './scenarioLayouts.js';
import { BASE_LOOP_OPTS } from './baseLoopLayout.js';
import { DECK_BASES_OPTS } from './testRooms/deckBasesRoom.js';

/** The `?room=deck-bases` pair's world, less its own room identity. */
const DECK_BASES_LAYOUT = {
  persistSector: DECK_BASES_OPTS.persistSector,
  asteroidConfig: DECK_BASES_OPTS.asteroidConfig,
  droneCount: DECK_BASES_OPTS.droneCount,
  peacefulDrones: DECK_BASES_OPTS.peacefulDrones,
  npcBases: DECK_BASES_OPTS.npcBases,
};

const PREBUILT_LAYOUTS = {
  'base-flow': BASE_FLOW_OPTS, 'base-loop': BASE_LOOP_OPTS, 'deck-bases': DECK_BASES_LAYOUT,
  'rig-terminal': { prebuiltStructures: RIG_TERMINAL.prebuiltStructures },
} as const;

/** The room options for one perf scene. */
export function perfRoomOptions(scene: PerfScene, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  const o: Record<string, unknown> = {
    testMode: true,
    defaultSpawnX: scene.spawn.x,
    defaultSpawnY: scene.spawn.y,
    maxClients: 4,
    // Fault injection for the runner's self-test: burn N ms of every tick.
    tickBurnMs: Number(env['EQX_PERF_BURN_MS'] ?? 0),
    // Fixed work: no TiDi, no load shedding (they hide an overload).
    perfFixedLoad: true,
    ...scene.room,
    ...(scene.prebuiltLayout !== undefined ? PREBUILT_LAYOUTS[scene.prebuiltLayout] : {}),
    // A real galaxy sector's field (F4); `EQX_SCENE_GALAXY_FIELD=0` is the
    // A/B's no-field arm.
    ...(scene.galaxyField !== undefined && env['EQX_SCENE_GALAXY_FIELD'] !== '0'
      ? { cutField: resolveSectorConfig(scene.galaxyField).cutField }
      : {}),
  };
  // A wreck field scene's no-field arm: `EQX_SCENE_WRECK_FIELD=0`.
  if (scene.wreckFieldSwitch === true && env['EQX_SCENE_WRECK_FIELD'] === '0') delete o['wreckField'];
  // Sensors on in any scene (`EQX_SCENE_SENSORS=1`): the fog, Contacts and
  // ring cost A/B (`--head-env EQX_SCENE_SENSORS=1`; docs/architecture/sensors.md).
  if (env['EQX_SCENE_SENSORS'] === '1') o['sensors'] = true;
  // The freight-terminal scene's no-terminal arm: `EQX_SCENE_TERMINAL=0`.
  if (scene.prebuiltLayout === 'rig-terminal' && env['EQX_SCENE_TERMINAL'] === '0') {
    o['prebuiltStructures'] = RIG_TERMINAL.prebuiltStructures.filter((p) => p.kind !== 'freight_terminal');
  }
  return o;
}

/** Registers every scene's room. The room class is passed in (`SectorRoom`)
 *  so this module, and its unit test, never load the schema decorators. */
export function definePerfRooms(gameServer: Server, room: Parameters<Server["define"]>[1]): void {
  for (const scene of PERF_SCENES) {
    gameServer.define(`perf-${scene.id}`, room, perfRoomOptions(scene)).filterBy(['testId']);
  }
}
