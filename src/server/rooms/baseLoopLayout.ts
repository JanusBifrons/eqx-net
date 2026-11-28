/** The `base-loop` perf scene layout (`perfRooms.ts`). Its own file so
*  `scenarioLayouts.ts` stays under the 600-line cap. */

import { CAPITAL_STARTING_MINERALS } from '../../core/structures/structureGridConstants.js';
import { prebuiltPoses } from './prebuiltPoses.js';
import { PREBUILT_ADOPT_OWNER } from './scenarioLayouts.js';

/** Perf scene `base-loop`: the Sunday-loop base as a FENCED deck base (deck
 *  only s4), laid by the base generator round sol-prime's centre clearing
 *  (r 7500, the one clearing the fenced deck fits; no rock inside): the
 *  Capital, a Shipyard building an Interceptor, a Refinery, a Cargo Bay, a
 *  powered Teleporter pair (paired at seed) and twelve Solars inside the
 *  shield fence (its pylons draw most of the power: 1490 made for 1430 used),
 *  with the Turret on a bastion outside it. An Ancients' gate stands past the
 *  fence. The first joiner adopts the base (not the gate: the Ancients own it). */
export const BASE_LOOP_AT = { x: 0, y: 0 } as const;
export const BASE_LOOP_PREBUILT = [
  { kind: 'capital' },
  ...Array.from({ length: 12 }, () => ({ kind: 'solar' }) as const),
  { kind: 'shipyard', recipe: 'build_interceptor' },
  { kind: 'refinery' }, { kind: 'cargo_bay' }, { kind: 'turret' },
  { kind: 'shield_gate' }, { kind: 'teleporter' }, { kind: 'teleporter' },
] as const;
/** The laid base (what the room seeds). */
export const BASE_LOOP_POSES = prebuiltPoses(BASE_LOOP_PREBUILT);
export const BASE_LOOP_OPTS = {
  deck: true,
  prebuiltStructures: BASE_LOOP_PREBUILT,
  prebuiltStructuresOwner: PREBUILT_ADOPT_OWNER,
  prebuiltCapitalMinerals: CAPITAL_STARTING_MINERALS,
  pairTeleporters: true,
  /** The Ancients' gate south-west, past the fence and inside the clearing
   *  (its own seeder, `seedAlienGates`; `baseLoopLayout.test.ts`). */
  testAlienGate: { x: -3100, y: -5370, neighbour: 'vega-reach' },
};
