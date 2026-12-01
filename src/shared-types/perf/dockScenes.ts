/**
 * Freight dock perf scene (`freight-terminal`): the `?room=rig-terminal`
 * world (`scenarioLayouts.ts` `RIG_TERMINAL`) as a perf room. The pilot's
 * Capital and Freight Terminal, two trader haulers parked on bays 2 and 4
 * (their words read DOCKED), the other four bays FREE; the camera holds the
 * terminal at Fly zoom on a sideways phone. The no-terminal arm:
 * `--base HEAD --base-env EQX_SCENE_TERMINAL=0` (`perfRooms.ts`).
 */
import type { PerfScene } from './perfScenes.js';

/** `rigTerminalBay(2)` / `(4)`, rounded (a test holds them in step). */
export const FREIGHT_TERMINAL_HAULER_BAYS = [{ x: -1950, y: -1126 }, { x: -3900, y: -2252 }] as const;

export const FREIGHT_TERMINAL_SCENE: PerfScene = {
  id: 'freight-terminal',
  title: 'A Freight Terminal: six pads, their arms and live words, two haulers docked',
  room: {
    droneCount: 0, asteroidConfig: [], sectorFeatures: [],
    sceneScript: [
      ...FREIGHT_TERMINAL_HAULER_BAYS.map((p, i) => ({ atMs: 0, action: 'spawn' as const, tag: `bay${2 + 2 * i}`, kind: 'trader-hauler', count: 1, x: p.x, y: p.y })),
      { atMs: 20_000, action: 'end' },
    ],
  },
  prebuiltLayout: 'rig-terminal',
  spawn: { x: -3900, y: 900 },
  camera: { x: -3250, y: -1126, zoom: 0.2 },
  durationMs: 20_000,
  minSwarm: 0,
  soak: true,
};
