import { z } from 'zod';
import { RECIPE_IDS } from '../recipes.js';
import { MAX_BUILD_COUNT } from '../production.js';
import { StructureKindIdSchema } from '../structureKinds.js';
import { GATE_ACCESS_IDS } from '../gateAccess.js';
import { MountWeaponIdSchema } from '../shipKinds/types.js';
import { SelectEntitySchema, DeselectEntitySchema } from './selectionMessages.js';
import {
  FleetModeSchema, FleetStanceSchema, FleetFormationShapeSchema, FleetSpeedSchema, FleetOrderSchema, SetModeSchema, SetStanceSchema, FormSquadSchema, DisbandSquadSchema,
} from './fleetCommandMessages.js';
export { FleetModeSchema, FleetStanceSchema, FleetFormationShapeSchema, FleetSpeedSchema, FleetOrderSchema, SetModeSchema, SetStanceSchema, FormSquadSchema, DisbandSquadSchema };
import { TestFleetWarpSchema, TestTractorSchema, TestDropPodsSchema, TestGateSealSchema } from './testModeMessages.js';
export { TestFleetWarpSchema, TestTractorSchema, TestDropPodsSchema, TestGateSealSchema };

export const InputMessageSchema = z
  .object({
    type: z.literal('input'),
    tick: z.number().int().nonnegative(),
    thrust: z.boolean(),
    turnLeft: z.boolean(),
    turnRight: z.boolean(),
    /** Shift-held boost — multiplies thrust impulse server-side. Optional for
     *  back-compat with clients that pre-date this field. */
    boost: z.boolean().optional(),
    /** Drifty-arcade reverse — S / Down arrow held. Applies a reduced-magnitude
     *  impulse opposite to the ship's facing. Optional for back-compat with
     *  clients that pre-date the car-physics rework. */
    reverse: z.boolean().optional(),
    /** In-sector warp-to (Phase 4): the drop point asked for, held while the
     *  pilot wants the warp. The server keeps it only when it is a pocket's
     *  rim in this sector (solar-system sectors); both or neither. */
    warpX: z.number().finite().optional(),
    warpY: z.number().finite().optional(),
  })
  .strict();

export const IdentifyMessageSchema = z
  .object({
    type: z.literal('identify'),
    playerId: z.string().uuid().nullable(),
  })
  .strict();

export const FireMessageSchema = z
  .object({
    type: z.literal('fire'),
    tick: z.number().int().nonnegative(),
    // Bounded to cap payload size (S5) — a client-generated correlation id,
    // never longer than a UUID-ish token.
    clientShotId: z.string().min(1).max(64),
    // Any mount weapon (the server ignores this field and fires each mount's
    // own bound weapon). It was a 3-value enum, so a group whose first mount
    // carried e.g. an autocannon or naval gun had EVERY fire dropped as
    // malformed (exp/fire-control P0).
    weapon: MountWeaponIdSchema.default('hitscan'),
    /** Fire direction in radians, [-π, π]. Replaces the previous 4-number
     *  `rayFromX/Y, rayDirX/Y` payload (network-discipline P5). The server
     *  reconstructs the ray origin from the shooter's lag-compensated pose
     *  at `tick` plus the standard 20u barrel offset along this direction —
     *  same calculation the client used, but anchored to the server's
     *  authoritative rewound pose.
     *
     *  Deprecated by the multi-mount/turret refactor: Phase 2b.2 drops
     *  this field, leaving the server to reconstruct each mount's fire
     *  direction from authoritative ship.angle + mount.baseAngle + the
     *  mount-angle ring (Phase 4b). Still accepted today; pre-2b clients
     *  remain compatible. */
    dirAngle: z.number(),
    /** Active slot id the pilot fired from. Multi-mount/turret refactor
     *  (Phase 2b.1, 2026-05-11). Optional — when absent the server uses
     *  the firing ship-kind's first slot, which is the legacy single-mount
     *  `'primary'` slot for fighter/scout/heavy. The server validates the
     *  id against the ship's kind catalogue and silently falls back to
     *  the first slot if it doesn't resolve, so a misbehaving client can't
     *  pin its fire on a non-existent slot. */
    slotId: z.string().min(1).max(64).optional(),
  })
  .strict();

// Phase 8 sub-phase B — transit lifecycle messages (client → server entry points).

/** Client → server: "engage hyperspace to <targetSectorKey>". The server
 *  validates that the target is a direct neighbour and starts the
 *  spool-up; the ship stays in the source room and remains damageable.
 *
 *  Optional `arrival` lets the client specify where in the destination
 *  sector the ship should land. Absent ⇒ server uses the departure pose
 *  (current default). Present ⇒ server clamps to playable bounds and
 *  uses the result. PC has no UI for this and never sends it; mobile
 *  may send it via the Galaxy drawer arrival picker. */
export const EngageTransitSchema = z
  .object({
    type: z.literal('engage_transit'),
    // Bounded (S5) — sector keys are short slugs; the server still validates
    // the value is a real direct-neighbour key.
    targetSectorKey: z.string().min(1).max(64),
    arrival: z
      .object({
        x: z.number().finite(),
        y: z.number().finite(),
      })
      .strict()
      .optional(),
    /** Phase 5 multi-ship roster — when present, the destination room binds
     *  the named roster entry instead of letting the current ship continue.
     *  Validated server-side via `PlayerShipStore.get(shipId).playerId ===
     *  <requesting player>` (rejects foreign / unknown ids with
     *  `destination_unavailable`). Absent ⇒ legacy behaviour: the source
     *  ship's pose hydrates into the destination room. Min-length 1 so an
     *  empty string can't sneak past validation as "absent". */
    shipId: z.string().min(1).max(64).optional(),
    /** RTS fleet warp — the SELECTED ships (Command view) warp together and
     *  the sender's seat follows them. 1..64 roster shipInstanceIds, each 1–64
     *  chars; owner-checked per id server-side (foreign / unknown drop; none
     *  valid ⇒ DOCKED `no_ships`). Mutually exclusive with `shipId`. */
    shipIds: z.array(z.string().min(1).max(64)).min(1).max(64).optional(),
  })
  .strict()
  .refine((m) => m.shipId === undefined || m.shipIds === undefined, {
    message: 'shipId and shipIds are mutually exclusive',
  });

/** testMode only (showcase / tests): turn every drone in the room hostile to
 *  the sender NOW, the same as joining with `startHostile`. Lets a shot start
 *  a fight on cue (after art has baked) instead of at join. */
export const TestAggroSchema = z
  .object({
    type: z.literal('test_aggro'),
  })
  .strict();

/** testMode only (showcase / tests): every structure gun in the room is
 *  reloaded NOW (coastal defences: the 80 cm siege gun reloads for two
 *  minutes, so a shot cues its salvo on camera). Aim and targeting are
 *  untouched: a gun still fires only when on target. */
export const TestReloadTurretsSchema = z
  .object({
    type: z.literal('test_reload_turrets'),
  })
  .strict();

/** testMode only (capital destruction S2b E2E): every capital NPC in the room
 *  takes a lethal hit NOW, at a point on its hull, so a test sees the wreck
 *  without a minutes-long gun duel. */
export const TestKillCapitalsSchema = z
  .object({
    type: z.literal('test_kill_capitals'),
  })
  .strict();

/** Fire control (exp/fire-control): a lock target key — `s:<entityId>` for a
 *  swarm entity (drone, robot, structure…), `p:<playerId>` for an active ship,
 *  `p:<shipInstanceId>` for a parked (AI-flown) player hull. */
export const LockTargetKeySchema = z.string().regex(/^(s:\d{1,10}|p:[A-Za-z0-9_-]{1,64})$/);

/** Client → server: start locking `target` with weapon group `groupId`. */
export const LockRequestSchema = z
  .object({
    type: z.literal('lock_request'),
    groupId: z.string().min(1).max(32),
    target: LockTargetKeySchema,
  })
  .strict();

/** Client → server: the pilot's lock line is on `target` (null = on nothing /
 *  let go). The held target builds; a let-go one drains back to 0. Sent only
 *  when the line's target changes, not per frame. `b` is the line's world
 *  bearing (`encodeAim`, 0..4095); the server holds a target only when it lies
 *  on that line (`core/combat/lockLine.ts`, shared with the client's pick), so
 *  a non-null `target` without `b` is ignored. */
export const LockTrackSchema = z
  .object({
    type: z.literal('lock_track'),
    groupId: z.string().min(1).max(32),
    target: LockTargetKeySchema.nullable(),
    b: z.number().int().min(0).max(4095).optional(),
  })
  .strict();

/** Client → server: drop one lock (or every lock in the group when no target). */
export const LockCancelSchema = z
  .object({
    type: z.literal('lock_cancel'),
    groupId: z.string().min(1).max(32),
    target: LockTargetKeySchema.optional(),
  })
  .strict();

/** Client → server: a weapon group's fire mode. */
export const SetGroupModeSchema = z
  .object({
    type: z.literal('set_group_mode'),
    groupId: z.string().min(1).max(32),
    mode: z.enum(['auto', 'manual']),
  })
  .strict();

export type LockRequestMessage = z.infer<typeof LockRequestSchema>;
export type LockCancelMessage = z.infer<typeof LockCancelSchema>;
export type LockTrackMessage = z.infer<typeof LockTrackSchema>;
export type SetGroupModeMessage = z.infer<typeof SetGroupModeSchema>;

/** Client → server: cancel an in-flight spool. No effect once the server
 *  has committed (state is IN_TRANSIT or beyond). */
export const CancelTransitSchema = z
  .object({
    type: z.literal('cancel_transit'),
  })
  .strict();

/** Client → server (plan: crispy-kazoo, Commit 2): "I have finished
 *  bootstrapping (first snapshot applied, predWorld initialised,
 *  renderer first-frame painted, minimum display floor elapsed) — you
 *  may now activate my ship and broadcast the synchronised warp-in."
 *
 *  Idempotent: a second send is silently ignored server-side. No
 *  payload — context (sessionId → playerId) is enough. */
export const ClientReadyMessageSchema = z
  .object({
    type: z.literal('client_ready'),
  })
  .strict();

/** Client → server (structures plan, Phase 2): "place a <kind> blueprint at
 *  world (x, y)". The server validates the kind + clamps the position to
 *  playable sector bounds, then drops a non-operational scaffolding (10 % HP)
 *  that the grid pulse builds up over time (Phase 3). Strict — no extra keys. */
const PLACE_STRUCTURE_ITEM = {
  kind: StructureKindIdSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  /** Rotation in degrees; the server snaps it to 30° steps on a deck room,
   *  quarter turns elsewhere (`snapPlayerStructureRotation`). */
  rot: z.number().finite().optional(),
  /** Build mirror — place it left-right flipped (x → −x in its local frame). */
  mirror: z.boolean().optional(),
};
export const PlaceStructureSchema = z
  .object({ type: z.literal('place_structure'), ...PLACE_STRUCTURE_ITEM })
  .strict();

/** Most buildings one `place_structures` may carry: a few deck plates of
 *  planned buildings, and a bound on the per-message work (the batch is
 *  checked item against item, so 32² box tests at worst). */
export const PLACE_STRUCTURES_MAX = 32;

/** Highest `batchId` a `place_structures` may carry: the client counts its
 *  Builds and wraps here; the server echoes the id in its reply so the
 *  client matches the reply to the Build it sent. */
export const PLACE_STRUCTURES_BATCH_ID_MAX = 0xffff;

/** Client → server (plan then Build): place EVERY planned building, all or
 *  nothing. Each item is what `place_structure` carries; if any one is
 *  refused none is placed and the server replies `place_structures_refused`,
 *  else `place_structures_placed`; both echo `batchId`. */
export const PlaceStructuresSchema = z
  .object({
    type: z.literal('place_structures'),
    batchId: z.number().int().min(0).max(PLACE_STRUCTURES_BATCH_ID_MAX),
    items: z.array(z.object(PLACE_STRUCTURE_ITEM).strict()).min(1).max(PLACE_STRUCTURES_MAX),
  })
  .strict();

/** Why one planned building was refused: a placement-rule rejection
 *  (`PlacementRejection` in core, same names), or `not-buildable` (a kind a
 *  player can never place here), `kind-rule` (the kind's own rule, e.g. one
 *  Territory Lock per sector, counting the batch's earlier items), `no-crate`
 *  (not enough packed crates for the batch), `no-room` (the sector has too
 *  few free entity slots for the whole batch: the items past the room). */
export const PLACE_REFUSAL_CODES = [
  'overlap-structure', 'overlap-obstacle', 'overlap-pad', 'off-deck', 'plate-blocked',
  'not-buildable', 'kind-rule', 'no-crate', 'no-room',
] as const;
export type PlaceRefusalCode = (typeof PLACE_REFUSAL_CODES)[number];

/** Server → client reply to a refused `place_structures`: nothing was placed;
 *  `refused` lists each refused item (its index in `items`) and why, so the
 *  client can paint those ghosts red. Interface-only (server → client). */
export interface PlaceStructuresRefusedEvent {
  type: 'place_structures_refused';
  /** The refused `place_structures`'s `batchId`, echoed. */
  batchId: number;
  refused: Array<{ index: number; code: PlaceRefusalCode }>;
}

/** The client's ingest schema for {@link PlaceStructuresRefusedEvent} (#3). */
export const PlaceStructuresRefusedSchema = z.object({
  type: z.literal('place_structures_refused'),
  batchId: z.number().int().min(0).max(PLACE_STRUCTURES_BATCH_ID_MAX),
  refused: z.array(z.object({
    index: z.number().int().min(0).max(PLACE_STRUCTURES_MAX - 1),
    code: z.enum(PLACE_REFUSAL_CODES),
  })).max(PLACE_STRUCTURES_MAX),
}) satisfies z.ZodType<PlaceStructuresRefusedEvent>;

/** Server → client reply to a `place_structures` that passed every check
 *  and was committed: the plan with this `batchId` landed. Interface-only. */
export interface PlaceStructuresPlacedEvent {
  type: 'place_structures_placed';
  batchId: number;
}

/** The client's ingest schema for {@link PlaceStructuresPlacedEvent} (#3). */
export const PlaceStructuresPlacedSchema = z.object({
  type: z.literal('place_structures_placed'),
  batchId: z.number().int().min(0).max(PLACE_STRUCTURES_BATCH_ID_MAX),
}) satisfies z.ZodType<PlaceStructuresPlacedEvent>;

/** Client → server (structures plan, Phase 2): "remove the structure I own
 *  with this id". The server rejects ids the requester doesn't own. */
export const RemoveStructureSchema = z
  .object({
    type: z.literal('remove_structure'),
    id: z.string().min(1).max(64),
  })
  .strict();

/** Client → server (structures plan, Phase 1 issue 6): act on a structure the
 *  requester OWNS, identified by its numeric swarm `entityId` (what the client
 *  has selected). Actions:
 *   - `toggle_deconstruct` — begin/cancel reverse-construction (drains minerals
 *      back to the network, removes when fully reclaimed);
 *   - `reconnect` — re-wire to the nearest legal in-range hub(s);
 *   - `clear_connections` — sever all of this structure's connections.
 *  Owner-gated server-side; foreign / unknown ids are dropped. Strict. */
export const StructureActionSchema = z
  .object({
    type: z.literal('structure_action'),
    id: z.number().int().nonnegative(),
    action: z.enum(['toggle_deconstruct', 'reconnect', 'clear_connections']),
  })
  .strict();

/** Client → server (Phase 4 WS-B4): "upgrade the structure I OWN with this
 *  numeric swarm `entityId`" — a paid level-up. The server validates ownership
 *  (the requester owns the structure) + that it's BUILT, not deconstructing, and
 *  below the level cap, then starts a NEW construction phase (reusing the grid
 *  pulse) whose cost is drained from the owner's Capital bank. On completion the
 *  level increments and the per-level stat grant (HP / turret range+damage /
 *  power output) applies. A foreign / unbuilt / capped / unknown request is a
 *  silent no-op. Strict — no extra keys. */
export const UpgradeStructureSchema = z
  .object({
    type: z.literal('upgrade_structure'),
    entityId: z.number().int().nonnegative(),
  })
  .strict();

/** Gates — client → server: set who a Shield Gate / Airlock opens for.
 *  Owner-gated server-side; a foreign / non-gate / unknown request is a silent
 *  no-op. Strict — no extra keys. */
export const SetGateAccessSchema = z
  .object({
    type: z.literal('set_gate_access'),
    entityId: z.number().int().nonnegative(),
    access: z.enum(GATE_ACCESS_IDS),
  })
  .strict();

/** Base loop — client → server: the owner switches a structure On or Off
 *  (Off: no draw, no work), optionally setting its power throttle. Owner-gated server-side; a foreign / no-Off kind
 *  request is a silent no-op. Strict. */
export const SetStructurePowerSchema = z
  .object({
    type: z.literal('set_structure_power'),
    entityId: z.number().int().nonnegative(),
    on: z.boolean(),
    /** Optional power throttle in tenths (0..10 = 0..100%; draw scales). */
    throttle: z.number().int().min(0).max(10).optional(),
  })
  .strict();

/** Sensors S9 — client → server: the owner turns a base's main building's
 *  Broadcast on or off (on: KNOWN to every side, `isBroadcastingBase`).
 *  Owner-gated server-side; a foreign / non-main-building request is a silent
 *  no-op. Strict. */
export const SetBaseBroadcastSchema = z
  .object({
    type: z.literal('set_base_broadcast'),
    entityId: z.number().int().nonnegative(),
    on: z.boolean(),
  })
  .strict();

/** P2b (plan soft-leaping-truffle v3) — client → server: pick the recipe a
 *  processor runs. Owner-gated server-side; a foreign / non-processor /
 *  wrong-recipe request is a silent no-op. Strict. Sending it again (same
 *  recipe) resets the build count. */
export const SetRecipeSchema = z
  .object({
    type: z.literal('set_recipe'),
    entityId: z.number().int().nonnegative(),
    recipe: z.enum(RECIPE_IDS),
    /** Build count (job 2E): stop after this many outputs. Absent ⇒ repeat forever. */
    count: z.number().int().min(1).max(MAX_BUILD_COUNT).optional(),
  })
  .strict();

/** P2b — client → server: load the best matching blueprint from the base's
 *  storage into a processor (unload: put it back). Owner-gated; strict. */
export const LoadBlueprintSchema = z
  .object({ type: z.literal('load_blueprint'), entityId: z.number().int().nonnegative() })
  .strict();
export const UnloadBlueprintSchema = z
  .object({ type: z.literal('unload_blueprint'), entityId: z.number().int().nonnegative() })
  .strict();

/** Living World P1a-2 — client → server: refine SALVAGE from the base storage
 *  network into this Capital's mineral bank. Owner-gated server-side; a
 *  foreign / non-Capital / empty request is a silent no-op. */
export const RefineSalvageSchema = z
  .object({
    type: z.literal('refine_salvage'),
    entityId: z.number().int().nonnegative(),
    qty: z.number().int().positive().max(1_000_000),
  })
  .strict();

/** Living World P1a-2 — client → server: instantly repair MY active ship to full
 *  while it sits by my own storage (a credit sink; cost scales with missing
 *  hull). Targets the sender's active hull — no id needed (or trusted). */
export const RepairShipSchema = z
  .object({
    type: z.literal('repair_ship'),
  })
  .strict();

/** Client → server (Phase 4 WS-A2): "pilot the OWNED in-sector ship with this
 *  shipInstanceId". The SAME-SECTOR INSTANT swap — the player (a spectator after
 *  death, or piloting another hull) reclaims one of their own lingering hulls
 *  parked in this sector and resumes control of it AT ITS LIVE POSE, with no
 *  spool / curtain. Owner-gated server-side: a shipId that isn't a lingering hull
 *  owned by the requester (or one piloted by someone else) is dropped. The
 *  camera smooth-lerp + self-prediction re-anchor happen client-side off the
 *  fresh `welcome` the server sends on success. Strict. */
export const PilotShipSchema = z
  .object({
    type: z.literal('pilot_ship'),
    shipId: z.string().min(1).max(64),
  })
  .strict();

/** Equinox Phase-5 audit — STOP PILOTING → spectate. The inverse of `pilot_ship`:
 *  the player toggles Spectate while flying an active hull, and the server
 *  DISPLACES that hull into a lingering hull (via `displaceActiveHullToLingering`)
 *  so the just-left ship is parked in-world AND re-appears in the player's own
 *  the client's parked hulls — which is what the in-world Pilot dropdown lists. Without
 *  this, Spectate was a pure client flip, the active hull stayed `isActive=true`
 *  (never a parked hull), and the Pilot dropdown was always empty ("no
 *  ships to pilot… I just spawned one"). No-op server-side when the player has no
 *  active hull (death-spectator / join-as-spectator). Strict, no payload. */
export const SpectateSchema = z
  .object({
    type: z.literal('spectate'),
  })
  .strict();

/** Client → server: enter command (RTS) view. Future replacement for
 *  `spectate`. Strict, no payload. */
export const CommandSchema = z
  .object({
    type: z.literal('command'),
  })
  .strict();

/** RTS command layer (slice 10) — the `startMode` JOIN option: how the player
 *  lands in the sector. `command` = command view (free camera over the fleet,
 *  the hull parked and AI-flown at the arrival flip); `fly` = at the controls.
 *  The server treats an absent value as `fly`; the client sends `command` by
 *  default for normal galaxy play (`client/app/startMode.ts`). */
export const StartModeSchema = z.enum(['command', 'fly']);
export type StartMode = z.infer<typeof StartModeSchema>;

/** Stat-pool ids spendable by the upgrade modal (Phase 4 WS-B2). Mirrors
 *  `STAT_IDS` in `src/core/leveling/shipStats.ts` — kept as a local zod enum so
 *  `src/shared-types/` stays self-contained (the parity is asserted in
 *  `messages.test.ts`). Append-only: add a new id at the END, never reorder. */
export const StatIdSchema = z.enum(['hull', 'energy', 'damage', 'topSpeed', 'turnRate', 'shield']);

/** A spent stat allocation on the wire — `statId → points (≥ 0 integer)`.
 *  Bounded server-side against the ship instance's point budget (the budget
 *  can't be exceeded); per-entry capped at 64 so a malformed map can't bloat. */
export const StatAllocSchema = z
  .partialRecord(StatIdSchema, z.number().int().min(0).max(64))
  .refine((a) => Object.keys(a).length <= 6, { message: 'too many stat entries' });

/** Client → server (Phase 4 WS-B2): "spend my ship instance's upgrade points
 *  across the stat pool with this allocation". FREE allocation — the player may
 *  re-distribute any way they like within the point BUDGET (`level - 1`). The
 *  server validates ownership + the budget (`isAllocValid`), persists the alloc
 *  on the roster row, applies the per-instance multipliers (physics + combat),
 *  and echoes a `ship_upgrade_applied`. An over-budget / foreign / unknown ship
 *  is dropped. Strict — no extra keys. */
export const ApplyShipUpgradeSchema = z
  .object({
    type: z.literal('apply_ship_upgrade'),
    shipId: z.string().min(1).max(64),
    alloc: StatAllocSchema,
  })
  .strict();

/** Client → server (Phase 4 WS-B2): "respec my ship instance — refund every
 *  spent point back to the pool". Resets the roster `statAlloc` to `{}` and the
 *  multipliers to neutral, then echoes a `ship_upgrade_applied` with the empty
 *  alloc. A resource cost (D11 — optional) is a future balance knob; v1 is free.
 *  Owner-gated; a foreign / unknown ship is dropped. Strict. */
export const RespecShipSchema = z
  .object({
    type: z.literal('respec_ship'),
    shipId: z.string().min(1).max(64),
  })
  .strict();

/** Catalogue-id of the weapon to bind to an activated latent mount (Phase 4
 *  WS-B3). Mirrors `MountWeaponIdSchema` in `shipKinds/types.ts` (kept local so
 *  this module stays self-contained); parity asserted by `messages.test.ts`'s
 *  weapon-catalogue checks. Append-only. */
export const ActivateMountWeaponIdSchema = z.enum(['hitscan', 'laser', 'heat-seeker']);

/** Client → server (Phase 4 WS-B3, plan: effervescent-umbrella): "activate the
 *  latent mount slot `slotId` on my ship instance + bind `weaponId` to it". The
 *  dynamic-weapon-mounts upgrade — the server validates ownership + that
 *  `slotId` names a real `ShipKind.latentMounts` hardpoint + that the slot isn't
 *  already active, persists the `{ slotId, weaponId }` in the roster `mounts`
 *  JSON, mirrors it onto the live `ShipState.mounts`, and echoes a
 *  `mount_activated`. The activated mount's GEOMETRY is looked up CLIENT-SIDE by
 *  `(shipKind, slotId)` from the catalogue — never on the wire. A foreign /
 *  unknown / already-active / non-latent request is a silent no-op. Strict. */
export const ActivateMountSchema = z
  .object({
    type: z.literal('activate_mount'),
    shipId: z.string().min(1).max(64),
    slotId: z.string().min(1).max(64),
    weaponId: ActivateMountWeaponIdSchema,
  })
  .strict();

export const ClientMessageSchema = z.discriminatedUnion('type', [
  InputMessageSchema,
  IdentifyMessageSchema,
  FireMessageSchema,
  EngageTransitSchema,
  CancelTransitSchema,
  TestAggroSchema,
  TestReloadTurretsSchema,
  TestKillCapitalsSchema,
  LockRequestSchema,
  LockCancelSchema,
  LockTrackSchema,
  SetGroupModeSchema,
  TestFleetWarpSchema,
  TestTractorSchema,
  TestDropPodsSchema,
  TestGateSealSchema,
  ClientReadyMessageSchema,
  PlaceStructureSchema,
  PlaceStructuresSchema,
  RemoveStructureSchema,
  StructureActionSchema,
  UpgradeStructureSchema,
  SetGateAccessSchema,
  SetStructurePowerSchema,
  SetBaseBroadcastSchema,
  SetRecipeSchema,
  LoadBlueprintSchema,
  UnloadBlueprintSchema,
  RefineSalvageSchema,
  RepairShipSchema,
  PilotShipSchema,
  SpectateSchema,
  FleetOrderSchema,
  SetModeSchema,
  SetStanceSchema,
  FormSquadSchema,
  DisbandSquadSchema,
  CommandSchema,
  ApplyShipUpgradeSchema,
  RespecShipSchema,
  ActivateMountSchema,
  SelectEntitySchema,
  DeselectEntitySchema,
]);

export type InputMessage = z.infer<typeof InputMessageSchema>;
export type IdentifyMessage = z.infer<typeof IdentifyMessageSchema>;
export type FireMessage = z.infer<typeof FireMessageSchema>;
export type EngageTransitMessage = z.infer<typeof EngageTransitSchema>;
export type CancelTransitMessage = z.infer<typeof CancelTransitSchema>;
export type ClientReadyMessage = z.infer<typeof ClientReadyMessageSchema>;
export type PlaceStructureMessage = z.infer<typeof PlaceStructureSchema>;
export type PlaceStructuresMessage = z.infer<typeof PlaceStructuresSchema>;
export type RemoveStructureMessage = z.infer<typeof RemoveStructureSchema>;
export type StructureActionMessage = z.infer<typeof StructureActionSchema>;
export type UpgradeStructureMessage = z.infer<typeof UpgradeStructureSchema>;
export type SetGateAccessMessage = z.infer<typeof SetGateAccessSchema>;
export type SetRecipeMessage = z.infer<typeof SetRecipeSchema>;
export type SetStructurePowerMessage = z.infer<typeof SetStructurePowerSchema>;
export type SetBaseBroadcastMessage = z.infer<typeof SetBaseBroadcastSchema>;
export type PilotShipMessage = z.infer<typeof PilotShipSchema>;
export type SpectateMessage = z.infer<typeof SpectateSchema>;
export type FleetOrderMessage = z.infer<typeof FleetOrderSchema>;
export type SetModeMessage = z.infer<typeof SetModeSchema>;
export type SetStanceMessage = z.infer<typeof SetStanceSchema>;
export type FormSquadMessage = z.infer<typeof FormSquadSchema>;
export type DisbandSquadMessage = z.infer<typeof DisbandSquadSchema>;
export type CommandMessage = z.infer<typeof CommandSchema>;
export type StatId = z.infer<typeof StatIdSchema>;
export type WireStatAlloc = z.infer<typeof StatAllocSchema>;
export type ApplyShipUpgradeMessage = z.infer<typeof ApplyShipUpgradeSchema>;
export type RespecShipMessage = z.infer<typeof RespecShipSchema>;
export type ActivateMountMessage = z.infer<typeof ActivateMountSchema>;
export type ClientMessage = z.infer<typeof ClientMessageSchema>;
