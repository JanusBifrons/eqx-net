/**
 * Scene script schema (plan prancy-squishing-donut P1): the timed world
 * events a perf-scene room plays. Shared so the catalogue (and the phone perf
 * lab) can be read on both sides; the server's `SceneScriptRunner` plays it.
 */
import { z } from 'zod';
import { isShipKindId } from '../shipKinds.js';
import { FLEET_FORMATION_SHAPES } from '../messages/fleetStatusMessages.js';

/** Bound per step: the slot pool and the payload guard (S5) both matter. */
export const SCENE_MAX_SPAWN = 64;

/** Ship groups (spawn / fleet): instead of the `spread` disc, lay the ships
 *  in the fleet's own `formation` slots (`formationSlotOffset`, the group
 *  Move's one slot generator; ship 0 on the lead slot at (x, y)), its travel
 *  frame pointing along `heading` (ship angle convention: forward =
 *  (-sin, cos); default 0 = north). Battle wings start in a wedge pointing
 *  at the enemy (battleRooms.ts). */
const SceneFormation = {
  formation: z.enum(['wedge', 'lineAbreast', 'column']).optional(),
  heading: z.number().finite().optional(),
};

const SpawnStep = z.object({
  atMs: z.number().min(0).max(600_000),
  action: z.literal('spawn'),
  tag: z.string().min(1).max(16).regex(/^[a-z0-9-]+$/),
  kind: z.string().refine(isShipKindId, 'unknown ship kind'),
  count: z.number().int().min(1).max(SCENE_MAX_SPAWN),
  x: z.number().finite(),
  y: z.number().finite(),
  spread: z.number().min(0).max(20_000).optional(),
  ...SceneFormation,
  warpIn: z.boolean().optional(),
  hostile: z.boolean().optional(),
  /** Play this spawn again every `repeatEveryMs` while the repeat's time is
   *  before `repeatUntilMs` (a long soak's reinforcements without one step
   *  per wave; the 64-step seed guard still holds). Repeat `k` uses the tag
   *  `<tag>-r<k>`. */
  repeatEveryMs: z.number().min(1000).max(600_000).optional(),
  repeatUntilMs: z.number().min(0).max(600_000).optional(),
}).strict();

/** RTS fleet perf: `count` PARKED hulls of `kind` owned by the first pilot,
 *  each AI-flown by its wingman brain in `mode` / `stance`. `health` sets the
 *  hulls' hit points (a huge value keeps the fleet size fixed over the window,
 *  like the pilot's `initialHull`). */
const FleetStep = z.object({
  atMs: z.number().min(0).max(600_000),
  action: z.literal('fleet'),
  tag: z.string().min(1).max(16).regex(/^[a-z0-9-]+$/),
  kind: z.string().refine(isShipKindId, 'unknown ship kind'),
  count: z.number().int().min(1).max(SCENE_MAX_SPAWN),
  x: z.number().finite(),
  y: z.number().finite(),
  spread: z.number().min(0).max(20_000).optional(),
  ...SceneFormation,
  /** `escort` (trailer B1): the step's hulls form one squad escorting the
   *  first pilot's flown ship in `shape` (default the fleet default, Wedge). */
  mode: z.enum(['defend', 'hunt', 'escort']).optional(),
  shape: z.enum(FLEET_FORMATION_SHAPES).optional(),
  stance: z.enum(['aggressive', 'defensive', 'holdFire']).optional(),
  health: z.number().positive().max(10_000_000).optional(),
  /** Then order each hull to fly here (a fleet MOVE, routed by navigation). */
  moveTo: z.object({ x: z.number().finite(), y: z.number().finite() }).strict().optional(),
}).strict();

/** Rock cut perf (salvage stream): `count` still rocks of `radius` in a disc,
 *  ids `scene-<tag>-<i>` (`rocks`); a later `rockCut` mines the first `count`
 *  rocks of a tag to a break with the mining laser (the real wear path), so
 *  their wreck pieces are on screen. */
const RocksStep = z.object({
  atMs: z.number().min(0).max(600_000),
  action: z.literal('rocks'),
  tag: z.string().min(1).max(16).regex(/^[a-z0-9-]+$/),
  count: z.number().int().min(1).max(SCENE_MAX_SPAWN),
  x: z.number().finite(),
  y: z.number().finite(),
  spread: z.number().min(0).max(20_000).optional(),
  radius: z.number().min(10).max(400),
}).strict();

const RockCutStep = z.object({
  atMs: z.number().min(0).max(600_000),
  action: z.literal('rockCut'),
  tag: z.string().min(1).max(16).regex(/^[a-z0-9-]+$/),
  count: z.number().int().min(1).max(SCENE_MAX_SPAWN),
}).strict();

/** Fly scene ship `scene-<tag>-<i>` (i = `index`, default 0) in a straight
 *  line from where it is to (x, y) at `speed` u/s, nose first, and stop there
 *  (`ScriptedPathBehaviour`, no combat brain). The articulation sandbox's
 *  hauler: in, park on the pad, out. */
const MoveStep = z.object({
  atMs: z.number().min(0).max(600_000),
  action: z.literal('move'),
  tag: z.string().min(1).max(16).regex(/^[a-z0-9-]+$/),
  index: z.number().int().min(0).max(SCENE_MAX_SPAWN - 1).optional(),
  x: z.number().finite(),
  y: z.number().finite(),
  speed: z.number().min(1).max(2000),
}).strict();

/** Send scene ship `scene-<tag>-<i>` (i = `index`, default 0) on an
 *  in-sector warp to (x, y): the same spool → run → drop machine as a
 *  pilot's and the flagship fleets' (`LivingWorldRoom.warpBot`, route check
 *  and clear landing included). Trailer B2: a fleet warps into the fight. */
const WarpStep = z.object({
  atMs: z.number().min(0).max(600_000),
  action: z.literal('warp'),
  tag: z.string().min(1).max(16).regex(/^[a-z0-9-]+$/),
  index: z.number().int().min(0).max(SCENE_MAX_SPAWN - 1).optional(),
  x: z.number().finite(),
  y: z.number().finite(),
}).strict();

/** Start rig clip `clip` (null = rest) on the first structure of `structure`
 *  kind (structure-restyle 2f sandbox, `SectorRoom.startStructureRigClip`).
 *  Target (host frame) is one of: `targetShip` (scene ship
 *  `scene-<tag>-0`'s position now), `keepTarget` (the clip now playing's
 *  target) or `fromTip` (where the targeted chain's tip is now: an early
 *  retract starts from the pose the rig is in). */
const RigClipStep = z.object({
  atMs: z.number().min(0).max(600_000),
  action: z.literal('rigClip'),
  structure: z.string().min(1).max(32).regex(/^[a-z0-9_]+$/),
  clip: z.string().min(1).max(32).nullable(),
  targetShip: z.string().min(1).max(16).regex(/^[a-z0-9-]+$/).optional(),
  keepTarget: z.boolean().optional(),
  fromTip: z.boolean().optional(),
}).strict();

/** Battle scenarios: mark scene ships `scene-<tag>-0..count-1` hostile to
 *  every pilot again (the same ledger + `bot_aggro` path as a `spawn` step's
 *  `hostile`). A mark is forgotten after ~30 s without a hit, so a fleet that
 *  starts out of range repeats this (`repeatEveryMs` / `repeatUntilMs`, as on
 *  `spawn`) and keeps closing instead of going back to patrol. A dead ship
 *  is skipped. */
const AggroStep = z.object({
  atMs: z.number().min(0).max(600_000),
  action: z.literal('aggro'),
  tag: z.string().min(1).max(16).regex(/^[a-z0-9-]+$/),
  count: z.number().int().min(1).max(SCENE_MAX_SPAWN),
  repeatEveryMs: z.number().min(1000).max(600_000).optional(),
  repeatUntilMs: z.number().min(0).max(600_000).optional(),
}).strict();

const EndStep = z.object({
  atMs: z.number().min(0).max(600_000),
  action: z.literal('end'),
}).strict();

export const SceneStepSchema = z.discriminatedUnion('action', [SpawnStep, FleetStep, RocksStep, RockCutStep, MoveStep, WarpStep, RigClipStep, AggroStep, EndStep]);
export const SceneScriptSchema = z.array(SceneStepSchema).min(1).max(64);
export type SceneStep = z.infer<typeof SceneStepSchema>;

