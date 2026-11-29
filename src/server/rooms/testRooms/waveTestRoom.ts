/**
 * Room options for the wave-system E2E room `galaxy-wave-test`
 * (tests/e2e/wave-attack.spec.ts). Exported on their own so the integration
 * lock (tests/integration/sectorRoom/waveTestRoomWarning.test.ts) boots the
 * SAME room the spec joins instead of a copy of its numbers.
 *
 * A DIRECTOR-MANAGED galaxy room (real sectorKey) seeded with a PRE-BUILT,
 * player-owned READY base (Capital + Miner + Solar + Turret). The base is ready
 * at boot; `waveNeedsOwner` holds the wave until the test client joins AS the
 * owner, so the spec draws its wave whenever it runs. droneCount 0 so the only
 * drones that appear are the incoming wave squad.
 */
import type { SectorRoomOptions } from '../sectorRoomOptions.js';
import { SCENARIO, STRUCTURE_SCENARIO_POSES, STRUCTURE_SCENARIO_PREBUILT } from '../scenarioLayouts.js';
import { laidPose } from '../prebuiltPoses.js';

/** Fixed sentinel UUID (the server rejects non-UUID playerIds). The wave spec
 *  joins AS this id so the seeded base is owned by the present player and the
 *  owner-presence gate releases the wave. Kept in sync with
 *  tests/e2e/wave-attack.spec.ts WAVE_OWNER_ID. */
export const WAVE_TEST_OWNER_ID = 'face0000-0000-4000-8000-000000000001';

const farSolar = laidPose(STRUCTURE_SCENARIO_POSES, 'solar', 1);

export const GALAXY_WAVE_TEST_OPTIONS = {
  sectorKey: 'galaxy-wave-test',
  testMode: true,
  droneCount: 0,
  asteroidConfig: [],
  // NOT peacefulDrones: the room has no ambient drones, and the option gave
  // the WAVE's own bots the passive brain (spawnDrone uses the room's drone
  // behaviour), so the squad never fired at the base; the spec passed only
  // when a drone happened to ram a structure (2026-11-08).
  structureGridPulseMs: 100,
  // The shared powered scenario base, laid on the deck (scenarioLayouts.ts).
  prebuiltStructures: [...STRUCTURE_SCENARIO_PREBUILT],
  prebuiltStructuresOwner: WAVE_TEST_OWNER_ID,
  scenarioAsteroids: [{ ...SCENARIO.asteroid }],
  defaultSpawnX: SCENARIO.spawn.x,
  defaultSpawnY: SCENARIO.spawn.y,
  maxClients: 4,
  // Every run must start from the seeded READY base: a saved snapshot brought
  // back the last run's razed base and parked hull (2026-11-08).
  persistSector: false,
  // The wave lands within bolt reach of the far Solar (700 u off it) and
  // outside the Turret's 600 u, so the attack lands in the spec's window
  // instead of after a flight from anywhere in the sector.
  testWaveArrival: { x: farSolar.x, y: farSolar.y + 700 },
  // Waves ignore owner presence in play, so without this a wave fired at
  // server boot and landed before a spec that ran later joined (2026-11-09).
  waveNeedsOwner: true,
} satisfies Partial<SectorRoomOptions> & { maxClients: number };
