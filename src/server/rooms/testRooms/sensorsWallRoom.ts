/**
 * `?room=sensors-wall-test` (sensors B2.5, netgate scenario `sensors-wall`):
 * a sensors room (testMode opt-in, `sensors: true`) with one structure of
 * another side, a Reactor laid on its deck (owner `scenario`), that is NEVER
 * sent live (`sensorsHideLiveStructures`: the B2.4 view withholds every
 * other-side structure, seen or not). The pilot's side sees it, so the
 * server remembers it (B2.1) and sends it in the B2.3 list; the client holds
 * its prediction body from that memory only (B2.5). The pilot spawns just
 * south of it, nose north (`initialAngle=0`), and the netgate flies into it.
 *
 * In a live room a ship touching an enemy structure sees it (and is sent it)
 * within a beat; the hook makes the remembered-but-hidden case last the whole
 * run so the netgate can measure it. Guide: docs/architecture/sensors.md
 * "B2.5 prediction for hidden structures + netgate".
 */
import { getStructureKind } from '../../../shared-types/structureKinds.js';
import { prebuiltPoses } from '../prebuiltPoses.js';

const PREBUILT = [{ kind: 'reactor' }] as const;

/** The laid Reactor's centre (the deck lays it off the origin plate). */
export const SENSORS_WALL_REACTOR = prebuiltPoses(PREBUILT).find((p) => p.kind === 'reactor')!;

/** Gap from the spawn to the Reactor's bounding circle (u). */
const SPAWN_GAP = 250;

export const SENSORS_WALL_TEST_OPTIONS = {
  testMode: true,
  sensors: true,
  sensorsHideLiveStructures: true,
  droneCount: 0,
  asteroidConfig: [],
  peacefulDrones: true,
  // Ram it all run without dying (the netgate measures prediction, not damage).
  disableCollisionDamage: true,
  prebuiltStructures: PREBUILT.map((p) => ({ ...p })),
  defaultSpawnX: Math.round(SENSORS_WALL_REACTOR.x),
  defaultSpawnY: Math.round(SENSORS_WALL_REACTOR.y - getStructureKind('reactor').radius - SPAWN_GAP),
  maxClients: 4,
};
