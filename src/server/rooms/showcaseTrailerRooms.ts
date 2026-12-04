/**
 * Trailer B3 (plan trailer-tracer-2026-12-02): the trailer battle room,
 * `showcase-trailer-battle`, one sector that hosts beats 1-5 (each beat is
 * its own take). Kept out of showcaseRooms.ts (god-file ceiling); the caller
 * adds the base's owner (SHOWCASE_PILOT_ID), so this file never imports
 * showcaseRooms.ts.
 *
 * Built only from existing pieces: the laid coastal plant with a battery of
 * siege guns (`prebuiltPoses`), a wreck field (`WreckFieldSource`), and scene
 * steps (`fleet` with `escort`, hostile `spawn` + `aggro`, `warp`).
 *
 * Layout (y north, game units):
 * - The base at the origin: a Capital, two Reactors and a shield pylon inside
 *   the fence, and five 80 cm siege guns the base generator lays on bastions
 *   outside it, every gun turned to face south-south-west (rot 150) so all
 *   five bear on the rail battleship's arrival. Every shot hits the first
 *   thing in its path, own side included, and a laid battery stands in a
 *   clump: from these bastions, every gun's path to the arrival is clear of
 *   the base.
 * - The rail battleship waits far west-north-west and warps (`warp`) to RAIL_ARRIVAL at
 *   RAIL_WARP_AT_MS, due west of our line, landing 20° off it, so its
 *   slugs run down the line.
 * - Our capital line on y = RAIL_ARRIVAL.y, running east from the arrival:
 *   heavy cruiser (nearest), battlecruiser, battleship. A warp lands clear of
 *   other hulls (each kept off by both ships' `spawnClearance`), so the head
 *   stands just past that: nearer, and the rail ship would land short of the
 *   point. The head is still nearer the arrival than any structure of the
 *   base: a heavy gun ranks capitals and structures alike and takes the
 *   nearer (`mountPriority`), so the rail ship's slugs go down the line, not
 *   into the base. The siege shells' paths to the arrival pass clear of every
 *   hull of the line.
 * - A light cruiser (hostile) that waits far east and warps in south-east of
 *   our battleship at CRUISER_WARP_AT_MS, for the broadside; its fighters are
 *   there from the start. The rail ship warps in after the cruiser is dead. No hostile but the rail ship is in any gun's ±30° arc,
 *   so the guns save their one shell in two minutes for it.
 * - A wreck field north of the battleship, the pilot's fighter on its south-
 *   east edge with a V of four fighters (`escort`, wedge).
 */
import { getShipKind, type ShipKindId } from '../../shared-types/shipKinds.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import { CAPITAL_STARTING_MINERALS } from '../../core/structures/structureGridConstants.js';
import type { PrebuiltEntry } from './prebuiltPoses.js';

type Pt = { x: number; y: number };
type Step = Record<string, unknown>;

/** Gap between neighbouring capitals in our line, hull edge to hull edge (the
 *  battle rooms' gap). */
const CAPITAL_GAP = 1500;
const r = (kind: ShipKindId): number => getShipKind(kind).radius;

/** Five siege guns all facing south-south-west (rot is degrees, bore
 *  (-sin, cos): 180 = bore to -y, 150 = 30° west of it). The shield pylon
 *  fences the base, so the generator lays the guns on bastions outside the
 *  fence. */
export const TRAILER_SIEGE_GUNS = 5;
export const TRAILER_GUN_ROT = 150;
export const TRAILER_BASE_PREBUILT: readonly PrebuiltEntry[] = [
  { kind: 'capital' }, { kind: 'reactor' }, { kind: 'reactor' }, { kind: 'shield_pylon' },
  ...Array.from({ length: TRAILER_SIEGE_GUNS }, () => ({ kind: 'siege_gun_80cm', rot: TRAILER_GUN_ROT })),
];

/** Where the rail battleship warps to and lands, south-south-west of the
 *  battery. */
export const RAIL_ARRIVAL: Pt = { x: -11_000, y: -17_000 };
/** The rail ship comes out of warp heading this far off our line (east), to
 *  the south: its mains clear its own bow (`mountLineClear`; head-on, from the
 *  west, they were masked and it turned onto a siege gun), yet traverse
 *  (4°/s) and charge in time: measured without test caps, its first slug
 *  kills down our line ~10.6 s after landing and the siege volley erases it
 *  ~13 s after (beat 4, then beat 5). At 30° and 40° the volley killed it
 *  first; landing north-south (edge-on to the shells) every shell missed. */
const RAIL_LAND_OFF_LINE_RAD = (20 * Math.PI) / 180;
/** It waits here, 60 km back along that heading (out of everyone's reach
 *  and every siege gun's arc), until it warps. */
export const RAIL_WAIT: Pt = {
  x: Math.round(RAIL_ARRIVAL.x - 60_000 * Math.cos(RAIL_LAND_OFF_LINE_RAD)),
  y: Math.round(RAIL_ARRIVAL.y + 60_000 * Math.sin(RAIL_LAND_OFF_LINE_RAD)),
};
/** After the broadside: the cruiser warps in at CRUISER_WARP_AT_MS and our
 *  battleship kills it 16-38 s after it lands (the warp spools ~12 s and our
 *  guns share their fire with its fighters; trailerBattleTimeline.test.ts). */
export const RAIL_WARP_AT_MS = 100_000;
const RAIL_KIND: ShipKindId = 'battleship-rail';

/** Our line, nearest the arrival first, centres on y = RAIL_ARRIVAL.y. */
const LINE_KINDS: readonly ShipKindId[] = ['heavy-cruiser', 'battlecruiser', 'battleship'];
const clearance = (kind: ShipKindId): number => shipTuning(getShipKind(kind)).spawnClearance;
/** The head's centre is this far east of the arrival: just past the warp's
 *  landing clearance (the head's and the rail ship's), so the rail ship lands
 *  on the point. */
export const LINE_HEAD_DX = Math.round(clearance(LINE_KINDS[0]!) + clearance(RAIL_KIND) + 1000);
export const TRAILER_LINE: ReadonlyArray<{ kind: ShipKindId; x: number; y: number }> = (() => {
  const out: Array<{ kind: ShipKindId; x: number; y: number }> = [];
  let x = RAIL_ARRIVAL.x + LINE_HEAD_DX;
  LINE_KINDS.forEach((kind, i) => {
    if (i > 0) x += r(LINE_KINDS[i - 1]!) + CAPITAL_GAP + r(kind);
    out.push({ kind, x: Math.round(x), y: RAIL_ARRIVAL.y });
  });
  return out;
})();
const BATTLESHIP = TRAILER_LINE[TRAILER_LINE.length - 1]!;
/** Our line starts battered (plan: no railgun balancing): this share of each
 *  hull's hit points, so the rail slug kills its way down it. The battleship
 *  starts less battered: the light cruiser's turrets fight back (they engage
 *  fleet ships), and at 0.4 it lost the broadside at 41-59 s. */
export const LINE_HEALTH_SHARE = 0.4;
export const BATTLESHIP_HEALTH_SHARE = 0.7;

/** The enemy light cruiser, ~9.5 km south-east of our battleship (in its
 *  guns' reach, out of every siege gun's arc). */
export const ENEMY_CRUISER: Pt = { x: BATTLESHIP.x + 3000, y: BATTLESHIP.y - 9000 };
/** It waits far east (out of everyone's reach) and warps in at
 *  CRUISER_WARP_AT_MS: a take needs ~20 s for the art to bake and the V to
 *  reach the battleship, and a cruiser there from the start was dead at 11 s. */
export const CRUISER_WAIT: Pt = { x: 70_000, y: ENEMY_CRUISER.y };
export const CRUISER_WARP_AT_MS = 20_000;
/** The wreck field's centre, north of our battleship. */
export const TRAILER_WRECKS: Pt = { x: BATTLESHIP.x, y: -2_000 };
/** The pilot's fighter, on the field's south-east edge. */
export const TRAILER_SPAWN: Pt = { x: TRAILER_WRECKS.x + 5000, y: TRAILER_WRECKS.y - 6000 };

const AGGRO_EVERY_MS = 20_000;
const AGGRO_UNTIL_MS = 600_000;
const hostile = (tag: string, kind: ShipKindId, count: number, p: Pt, spread?: number): Step[] => [
  { atMs: 0, action: 'spawn', tag, kind, count, x: p.x, y: p.y, ...(spread !== undefined ? { spread } : {}), hostile: true },
  { atMs: AGGRO_EVERY_MS, action: 'aggro', tag, count, repeatEveryMs: AGGRO_EVERY_MS, repeatUntilMs: AGGRO_UNTIL_MS },
];

const SCENE: readonly Step[] = [
  // Our line: the pilot's own hulls, AI-flown, holding their spots and firing.
  ...TRAILER_LINE.map((s) => ({
    atMs: 0, action: 'fleet', tag: 'line', kind: s.kind, count: 1, x: s.x, y: s.y,
    mode: 'defend', stance: 'aggressive', health: Math.round(getShipKind(s.kind).maxHealth * (s.kind === 'battleship' ? BATTLESHIP_HEALTH_SHARE : LINE_HEALTH_SHARE)),
  })),
  // The pilot's V: four fighters escorting the flown ship.
  { atMs: 0, action: 'fleet', tag: 'v', kind: 'fighter', count: 4, x: TRAILER_SPAWN.x, y: TRAILER_SPAWN.y - 400, spread: 200, mode: 'escort', shape: 'wedge', stance: 'aggressive' },
  ...hostile('cruiser', 'light-cruiser', 1, CRUISER_WAIT),
  { atMs: CRUISER_WARP_AT_MS, action: 'warp', tag: 'cruiser', x: ENEMY_CRUISER.x, y: ENEMY_CRUISER.y },
  ...hostile('raiders', 'fighter', 6, { x: ENEMY_CRUISER.x - 3000, y: ENEMY_CRUISER.y + 2000 }, 500),
  ...hostile('rail', RAIL_KIND, 1, RAIL_WAIT),
  { atMs: RAIL_WARP_AT_MS, action: 'warp', tag: 'rail', x: RAIL_ARRIVAL.x, y: RAIL_ARRIVAL.y },
];

/** Kept-clear discs for the wreck field: the base, the arrival and each hull
 *  in our line, so no wreck lies on a ship or the battery. */
const CLEARINGS = [
  { x: 0, y: 0, r: 10_000 },
  { x: RAIL_ARRIVAL.x, y: RAIL_ARRIVAL.y, r: r(RAIL_KIND) + 2000 },
  ...TRAILER_LINE.map((s) => ({ x: s.x, y: s.y, r: r(s.kind) + CAPITAL_GAP })),
  { x: ENEMY_CRUISER.x, y: ENEMY_CRUISER.y, r: 4000 },
];

/** The room options (the caller adds `prebuiltStructuresOwner`). Roster-backed
 *  (a `sectorKey` outside the galaxy graph): the `fleet` steps need a roster.
 *  No fast grid pulse: the battery runs on the real one. */
export const TRAILER_BATTLE_OPTS = {
  sectorKey: 'showcase-trailer-battle',
  testMode: true,
  asteroidConfig: [],
  droneCount: 0,
  prebuiltStructures: TRAILER_BASE_PREBUILT,
  prebuiltStorageGoods: { munitions: 400, fuel: 400 },
  // The beat-6 build take (C1) builds on this base: a player's starting bank.
  prebuiltCapitalMinerals: CAPITAL_STARTING_MINERALS,
  wreckField: { seed: 'trailer', x: TRAILER_WRECKS.x, y: TRAILER_WRECKS.y, sides: ['ashen-league', 'vel-concord'] as const, clearings: CLEARINGS },
  sceneScript: SCENE,
  defaultSpawnX: TRAILER_SPAWN.x,
  defaultSpawnY: TRAILER_SPAWN.y,
  maxClients: 4,
};
