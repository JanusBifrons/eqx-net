/**
 * Canonical catalogue order. THIS FILE IS WIRE-FORMAT-STABLE.
 *
 * The swarm binary wire encodes a drone's kind as a u8 index into
 * `SHIP_KINDS_LIST`. Reordering or removing entries breaks decode for any
 * snapshot persisted by an older build. Adding new entries is safe IFF
 * they are APPENDED to the end of this list (and the catalogue version
 * bumped per `SHIP_KIND_CATALOGUE_VERSION`).
 *
 * The single point of truth for the wire order is the array below. The
 * `SHIP_KINDS` object derives from it (NOT the other way round), so both
 * `Object.values(SHIP_KINDS)` and `SHIP_KINDS_LIST` will agree by
 * construction. The golden snapshot test in
 * `tests/unit/shipKinds.test.ts` snapshots both maps to lock the order.
 *
 * Per the god-file refactor plan (`docs/plans/refactor-god-files.md`,
 * commit 4): isolating ordering here makes it visually obvious in code
 * review when someone tries to reorder it. The original
 * `Object.values(Object.freeze({...}))` pattern was already ES2015-
 * deterministic; this split is for readability + a future-proof anchor.
 */

import type { ShipKind } from './types.js';
import { SCOUT, FIGHTER } from './fighters.js';
import { HEAVY, INTERCEPTOR, GUNSHIP } from './heavyClass.js';
import { MISSILE_FRIGATE } from './missileFrigate.js';
import { CROSSGUARD } from './crossguard.js';
import { L_SHAPE } from './lShape.js';
import { HAVOK } from './composite/havok.js';
import { ROBOT_SQUARE, ROBOT_CIRCLE, ROBOT_HEXAGON, ROBOT_NEXUS, ROBOT_HARVESTER } from './robots.js';
import { CARGO_POD } from './cargoPod.js';
import { TRADER_HAULER } from './traders.js';
import { PATROL_FIGHTER } from './patrols.js';
import {
  DESTROYER, LIGHT_CRUISER, HEAVY_CRUISER, BATTLECRUISER, BATTLESHIP,
  DESTROYER_B, DESTROYER_C, LIGHT_CRUISER_B, LIGHT_CRUISER_C, HEAVY_CRUISER_B, HEAVY_CRUISER_C,
  BATTLECRUISER_B, BATTLECRUISER_C, BATTLESHIP_B, BATTLESHIP_C, BATTLESHIP_RAIL, HEAVY_CRUISER_BEAM, BATTLECRUISER_LANCE,
  BARGE, BARGE_LOOK_KIND,
} from './capitals/index.js';
import { MINING_SKIFF } from './miningSkiff.js';
import { TORPEDO_BOMBER } from './torpedoBomber.js';

/**
 * Insertion order = canonical catalogue order. Fighter is first so it
 * satisfies the "default to the first ship in the list" rule and so it
 * ends up at index 0 of `SHIP_KINDS_LIST`. Appending new kinds is safe;
 * reordering or removing entries breaks decode for older snapshots.
 */
export const SHIP_KINDS_LIST: readonly ShipKind[] = Object.freeze([
  FIGHTER,
  SCOUT,
  HEAVY,
  INTERCEPTOR,
  GUNSHIP,
  MISSILE_FRIGATE,
  CROSSGUARD,
  L_SHAPE,
  // composite-ships Phase 1: first composite kind. APPEND ONLY — never reorder.
  HAVOK,
  // Allegiances P0 (plan peppy-jumping-pinwheel): first robot kind. APPEND ONLY.
  ROBOT_SQUARE,
  // Living World P1a: loot pod (rides the scrap wire; componentIndex = tier). APPEND ONLY.
  CARGO_POD,
  // Living World P1b: robot tiers 2 + 3. APPEND ONLY.
  ROBOT_CIRCLE,
  ROBOT_HEXAGON,
  // Living World P2: the trade hauler. APPEND ONLY.
  TRADER_HAULER,
  // Living World P3: the robot nexus. APPEND ONLY.
  ROBOT_NEXUS,
  // Living World P3b: the robot harvester. APPEND ONLY.
  ROBOT_HARVESTER,
  // v4 M2: a garrison's patrol fighter. APPEND ONLY.
  PATROL_FIGHTER,
  // Capital class R&D (plan eager-sauteeing-curry): WW2-grounded warships. APPEND ONLY.
  DESTROYER,
  LIGHT_CRUISER,
  HEAVY_CRUISER,
  BATTLECRUISER,
  BATTLESHIP,
  // Wrap-up W2b: each class's style B and C hulls (variety in a fleet). APPEND ONLY.
  DESTROYER_B, DESTROYER_C,
  LIGHT_CRUISER_B, LIGHT_CRUISER_C,
  HEAVY_CRUISER_B, HEAVY_CRUISER_C,
  BATTLECRUISER_B, BATTLECRUISER_C,
  BATTLESHIP_B, BATTLESHIP_C,
  // Plan section 9 (capital fits): the rail battleship, the beam cruiser, the
  // lance battlecruiser. APPEND ONLY.
  BATTLESHIP_RAIL, HEAVY_CRUISER_BEAM, BATTLECRUISER_LANCE,
  // Salvage stream (plan partitioned-chasing-lark PR 15): the mining barge. APPEND ONLY.
  BARGE,
  // Playable base loop (job 1D): the small mining ship. APPEND ONLY, before
  // the dev-only barge look kind, which stays last (it exists only behind a switch).
  MINING_SKIFF,
  // Missiles, torpedoes + PD (plan ordnance 3c): the torpedo bomber. APPEND ONLY.
  TORPEDO_BOMBER,
  // Mining-barge look R&D (plan partitioned-chasing-lark PR 14): ONLY when the
  // dev switch ?bargeLook= / EQX_BARGE_LOOK is set; unset, nothing is appended.
  ...(BARGE_LOOK_KIND ? [BARGE_LOOK_KIND] : []),
]);
