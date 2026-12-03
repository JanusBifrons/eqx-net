import { Schema, MapSchema, ArraySchema, type } from '@colyseus/schema';
import { SHIP_MAX_HEALTH } from '../../../core/combat/Weapons.js';
import { DEFAULT_SHIP_KIND } from '../../../shared-types/shipKinds.js';
import type { StatAlloc, ActivatedMount } from '../../playerShips/PlayerShipStore.js';

// Wire-traffic invariant (network-discipline P1, see plan):
// Spatial fields (x/y/vx/vy/angle/angvel) MUST NOT live on this schema.
// Pose flows on exactly one channel — the (binary) snapshot — sourced from
// `SectorRoom.shipPoseCache` (mirrored from SAB once per update). Re-adding
// `@type('number') x` here re-introduces the duplicate broadcast that this
// refactor deleted.
export class ShipState extends Schema {
  @type('string') playerId: string = '';
  @type('float32') health: number = SHIP_MAX_HEALTH;
  @type('float32') maxHealth: number = SHIP_MAX_HEALTH;
  @type('boolean') alive: boolean = true;
  /** Ship kind id from `SHIP_KINDS` (e.g. 'scout' | 'fighter' | 'heavy').
   *  Set on join from the client's `JoinOptions.shipKind`, validated server-side
   *  via `isShipKindId`. Drives per-kind physics in the worker and per-kind
   *  silhouette + colour on the client renderer. Defaults to the catalogue
   *  default so legacy snapshots that pre-date this field remain valid. */
  @type('string') kind: string = DEFAULT_SHIP_KIND;
  /** Player display name shown above remote ships in the renderer. Populated
   *  in `SectorRoom.onJoin` from the auth profile (`displayName ?? email`).
   *  Empty string when anonymous; client falls back to a `Pilot ${id}` label.
   *  Discrete UI string — broadcast through Colyseus MapSchema diff and read
   *  by the client's `LabelManager` once per state patch. */
  @type('string') displayName: string = '';
  /** Phase 3 multi-ship roster — the `player_ships.ship_id` UUID this ship
   *  was hydrated from (or freshly created with on first spawn). Empty
   *  string in engineering rooms (no persistence) and during the brief
   *  pre-Phase-3 transition window for galaxy rooms whose Limbo entry
   *  hasn't been backfilled yet. Lets the client roster panel mark the
   *  player's currently-bound ship and the abandon endpoint reject the
   *  active ship. */
  @type('string') shipInstanceId: string = '';
  /** Phase 6a — true while a session is actively piloting this hull;
   *  false for lingering hulls (Phase 6b reserved — invariant in 6a is
   *  "every entry has isActive === true"). Drives the client's
   *  snapshot-filter (skip lingering hulls until Phase 6b enables them)
   *  and the eventual Phase 6c drone-retargeting filter. */
  @type('boolean') isActive: boolean = true;

  // -- Shield (2026-05-16, plan: clever-wombat) --------------------------
  // PLAIN instance fields, intentionally NOT @type-decorated: the
  // authoritative shield value reaches clients via discrete DamageEvent /
  // SHIELD_* bus broadcasts, NEVER the Colyseus diff (locked design
  // decision — Halo regen would otherwise stream a per-tick float on
  // every ship). Living on ShipState means they die with the ship, so no
  // separate map + cleanup path is needed. shield === 0 <=> hull exposed
  // (polygon collision). Seeded to kind.shieldMax on spawn/respawn.
  shield = 0;
  shieldLastDamageTick = 0;
  /** The pilot dropped the shields (`set_shields`): the shield sits at 0 and
   *  does not regenerate until raised (ShieldHullRouter.setShipShieldsLowered).
   *  Own-ship snapshot slice `shieldsLowered` carries it (#16). */
  shieldsLowered = false;

  // -- Level (Phase 4 Leveling & XP, WS-B1) ------------------------------
  // PLAIN instance field, intentionally NOT @type-decorated: like shield /
  // energy, the PUBLIC level reaches clients via the per-recipient
  // SnapshotMessage.states[id].level slice (emit-when > 1), NOT the Colyseus
  // diff. Mirrored from the roster row's `level` on spawn/restore and
  // incremented in-place by the XP-award path (SHIP_DESTROYED → applyKillXp).
  // Source of truth is the roster (PlayerShipStore); this is the live mirror
  // the broadcaster reads. Defaults to 1 (a fresh, un-levelled hull).
  level = 1;

  // -- Stat allocation (Phase 4 Leveling & XP, WS-B2) --------------------
  // PLAIN instance field, intentionally NOT @type-decorated: the per-instance
  // spent stat-point allocation. Mirrored from the roster row's `statAlloc` on
  // spawn/restore + on an `apply_ship_upgrade`/`respec_ship`. The PHYSICS
  // multipliers (topSpeed/turnRate) are pushed to the worker (SET_STAT_MUL) AND
  // ride the OWN-ship snapshot slice so the client predWorld scales movement
  // identically (risk #1). The non-physics factors (hull/energy/damage/shield)
  // are read off THIS field by the server caps + fire path — `effectiveShip*`
  // (maxHull/shield/energy seed + denominators in ShieldHullRouter/tickShipEnergy/
  // entity_stats) and `mul.damage` in PlayerFireResolver (review must-fix #1,
  // 2026-06-20 — these were dead code before). `{}` = un-upgraded.
  statAlloc: StatAlloc = {};

  // -- Teleport epoch (v4 T2) ----------------------------------------------
  // PLAIN instance field: bumped each time a teleporter moves this ACTIVE hull.
  // Rides the OWN-ship snapshot entry (emit-when > 0); a change tells the
  // owner's client to re-seed its prediction at the new pose (#16).
  poseEpoch = 0;

  // -- Warp travel (Phase 4) ------------------------------------------------
  // PLAIN instance field: true while this ACTIVE hull is on a warp run. A
  // travelling ship is out of the world: hidden from other players'
  // snapshots, not targetable, not damageable (rooms/warpTravel.ts).
  travelling = false;

  // -- Activated dynamic mounts (Phase 4 WS-B3) --------------------------
  // PLAIN instance field, intentionally NOT @type-decorated: the per-instance
  // ACTIVATED latent mount slots (`{ slotId, weaponId }[]`). Mirrored from the
  // roster row's `mounts` on spawn/restore + on an `activate_mount`. PUBLIC —
  // rides the per-recipient SnapshotMessage.states[id].mounts slice (emit-when-
  // non-empty, for active AND lingering hulls) so OTHER players see the extra
  // turrets, NOT the Colyseus diff. The per-instance fire/aim/render mount list
  // is `[...kind.mounts, ...activated]` (geometry looked up by `slotId` from the
  // catalogue, never on the wire). `[]` = no activated mounts (the default).
  mounts: ActivatedMount[] = [];

  // -- Energy (weapons/energy/AI overhaul, 2026-06-01) -------------------
  // PLAIN instance field, intentionally NOT @type-decorated: the
  // authoritative energy value reaches the OWNING client via the
  // per-recipient SnapshotMessage.states[id].energy slice (own-ship only),
  // NEVER the Colyseus diff (it changes every tick — same reason shield is
  // off the diff). Seeded to kind.energyMax on spawn/respawn. Transient like
  // shield (respawns full, never persisted ⇒ exempt from the catalogue
  // hull-drift clamp). Drained per slot-fire trigger + per boost tick;
  // regenerated every tick by tickShipEnergy.
  energy = 0;
}

// Phase 5c: ObstacleState removed. Asteroids and drones now flow through the
// binary swarm channel (see src/server/net/BinarySwarmBroadcast.ts) which
// bypasses MapSchema entirely. This was the master plan's "binary packed
// broadcast" deliverable for scaling past ~16 entities.
//
// Wire-discipline P3 follow-on: ProjectileState removed. Live projectiles now
// flow per-recipient on the (interest-filtered) snapshot message; the
// in-memory `liveProjectiles` map in `SectorRoom` is the sole source of
// truth.

// Wrecks RETIRED (Equinox P6.3 / C3, 2026-06-15). An abandoned hull now
// shatters into SCRAP (kind 3) and leaves the world — see
// `OwnerlessShipEvictor.abandonShipToScrap` / `abandonLingeringHullToScrap`. The
// former `WreckState` schema + `state.wrecks` MapSchema are removed; nothing
// creates a wreck any more.

/**
 * A structure's slow-changing grid state (plan soft-leaping-truffle v2, A2).
 * Lives in ROOM STATE — sent once on join, then only changed fields as delta
 * patches — instead of riding every 20 Hz snapshot to every client (A0
 * measured that at ~79 B per structure per snapshot: 689 KB/s per client at
 * citadel scale). Keyed by the structure's swarm entityId (decimal string).
 * Quantised: hp is a 0-100 percent, flags pack the booleans. Fields have NO
 * initialisers and are assigned only when they differ from the current value
 * (or, while unset, from STRUCTURE_DEFAULTS) — so the join payload carries only
 * non-default fields and an idle base sends nothing. Unset ⇒ the default. Two-sided contract (#15): the client decodes these
 * into the same `mirror.structures` shape (`STRUCTURE_FLAG_*` are shared).
 */
export class StructureState extends Schema {
  /** Index into `SectorState.structureOwners` / `structureOwnerNames`
   *  (owners are interned once per sector: a citadel's ~400 rows share one
   *  owner, so per-row id + name strings dominated the join payload). */
  @type('uint16') ownerIdx?: number;
  /** STRUCTURE_FLAG_* bits (built / powered / deconstructing / wallActive /
   *  … / lockHolding). uint16: LOCK_HOLDING (bit 8) outgrew the uint8. */
  @type('uint16') flags?: number;
  @type('uint8') hpPct?: number;
  @type('uint8') level?: number;
  @type('float32') netPower?: number;
  @type('number') minerals?: number;
  /** 0..1 while a blueprint (or upgrade) builds. */
  @type('float32') buildPct?: number;
  /** ms to completion while building (STRUCTURE_ETA_* sentinels otherwise). */
  @type('int32') etaMs?: number;
  @type('float32') deconstructPct?: number;
  @type('uint16') storedPower?: number;
  /** > 0 only for power-storage kinds. */
  @type('uint16') storedPowerMax?: number;
  /** Pylon: the other post's entityId of its (first) wall; -1 ⇒ none. */
  @type('int32') shieldWallTo?: number;
  /** Gates / airlocks: door motion, bit 7 heading open + power level in bits
   *  0-3 (`encodeDoorMotion`; the segment's clip / t0 / p0 ride rigClip /
   *  rigStart / rigHold). */
  @type('uint8') gateOpen?: number;
  /** Gates: access setting (GATE_ACCESS_IDS index). */
  @type('uint8') gateAccess?: number;
  /** Production (P2b): selected recipe as index + 1 (0 = the kind's default). */
  @type('uint8') recipe?: number;
  /** Production: PROD_STATE (shared-types/production.ts). */
  @type('uint8') prodState?: number;
  /** Production: the good a starved processor waits for, as index + 1. */
  @type('uint8') prodMissing?: number;
  /** Production: the slot blueprint's runs (0 = none, 65535 = an original). */
  @type('uint16') bpRuns?: number;
  /** Production: the slot blueprint's glance quality (0–100). */
  @type('uint8') bpQuality?: number;
  /** Loop 3L: the loaded cycle's progress, 0..PROD_FRAC_MAX (shared-types/production.ts);
   *  a Research Lab's job progress (S10). */
  @type('uint8') prodFrac?: number;
  /** Loop 3R: a Shipyard's build bay + queued count (`encodeProdBay`, shared-types/production.ts). */
  @type('uint8') prodBay?: number;
  /** v4 T1 — teleporters: the jump-cycle phase (TP_PHASE), how long it lasts
   *  (ms), the capacitor (% of the jump's charge), the partner (entityId; -2 in
   *  another sector), the rule bits (TP_RULE_*), the "loaded" and "keep
   *  loaded" rules (good index + 1, 0 = weight; qty), and the pad hold's weight. */
  @type('uint8') tpPhase?: number;
  @type('uint16') tpPhaseMs?: number;
  @type('uint8') tpChargePct?: number;
  @type('int32') tpPartner?: number;
  @type('uint8') tpRules?: number;
  @type('uint8') tpLoadGood?: number;
  @type('uint16') tpLoadQty?: number;
  @type('uint8') tpKeepGood?: number;
  @type('uint16') tpKeepQty?: number;
  @type('uint16') padWeight?: number;
  /** T4 — the toll, credits per 1000 charge (0 = free). */
  @type('uint16') tpToll?: number;
  /** Structure-restyle 2e — the rig clip playing (`encodeRigClip`: clip index
   *  + 1, target bit), the server tick it started on, and its target in the
   *  structure's frame (only with the target bit). */
  @type('uint8') rigClip?: number;
  @type('uint32') rigStart?: number;
  @type('float32') rigTx?: number;
  @type('float32') rigTy?: number;
  /** Structure-restyle 3e — a holding clip's length + cargo direction
   *  (`encodeRigHold`; 0 = none). */
  @type('uint16') rigHold?: number;
  /** Connected structures' entityIds. */
  @type(['uint16']) connTo = new ArraySchema<number>();
  /** Structure-restyle 0d — parallel to `connTo`: each link's cable sockets,
   *  this end and the other end packed by `encodeConnSock`
   *  (shared-types/structureStateWire.ts). A collection, so it is initialised
   *  like `connTo`; written in the same change check (`writeConnToRow`). */
  @type(['uint16']) connSock = new ArraySchema<number>();
  /** Build count (job 2E): outputs left + 1 (0 = no count, repeat forever;
   *  1 = done). Appended after connSock (append-only field order). */
  @type('uint8') prodCount?: number;
  /** Mine Layers: how many of this layer's mines are out in space
   *  (0..MINES_PER_LAYER); the client lights one rack lamp per mine. */
  @type('uint8') minesOut?: number;
  /** Storage (`holdCapacity` > 0): how full the hold is, percent in steps of
   *  `FILL_PCT_STEP` (`writeStorageFillRow`); the client lights a fill gauge. */
  @type('uint8') fillPct?: number;
  /** Building panels B4 — the recipe queue after the head, packed by
   *  `encodeProdQ0` / `encodeProdQ1` (shared-types/production.ts): four
   *  recipe bytes, then three more plus the repeat flag in bit 31. Scalars, not
   *  a collection, so the row-skip dirty hook needs nothing new. */
  @type('uint32') prodQ0?: number;
  @type('uint32') prodQ1?: number;
  /** Building panels B7 — processors with blueprint recipes: bit i = network
   *  storage holds a blueprint for the kind's recipe i (`decodeBpAvail`,
   *  shared-types/production.ts). The slot blueprint rides prodQ1 bits 24..30. */
  @type('uint32') bpAvail?: number;
  /** Structure-shapes S10 — gauge levels in steps of 1/GAUGE_STEPS
   *  (`encodeGaugeSteps`, shared-types/structureStateWire.ts): an ammo-using
   *  kind's magazine, a fuelled kind's burning unit, a shield emitter's stun
   *  left. Appended (append-only field order); written by `writeGaugeRow`. */
  @type('uint8') ammoFill?: number;
  @type('uint8') fuelFill?: number;
  @type('uint8') stunFill?: number;
  /** Teleporter roles R5 — a jump between sectors waiting for its far sector
   *  (`encodeLockOn`, core/galaxy/teleportLock.ts; 0 = not waiting). Appended. */
  @type('uint16') tpLockOn?: number;
  /** Freight dock D5 — extra crane arms' clips (movement slots 1+),
   *  `RIG_ARM_STRIDE` numbers per slot (shared-types/structureStateWire.ts).
   *  Created only on a kind with more than one arm (`writeRigArmsRow`).
   *  Appended (append-only field order). */
  @type(['number']) rigArms?: ArraySchema<number>;
  /** Sensors S9 — the main building's Broadcast is OFF (1; unset = on, the
   *  default, so the join payload carries nothing for a broadcasting base).
   *  Appended (append-only field order). */
  @type('uint8') broadcastOff?: number;
}

/** A proximity mine (Mine Layer). Static, so room state carries it: the join
 *  payload has every mine, and a laid / detonated mine is one patch (#16). */
export class MineState extends Schema {
  /** Index into `SectorState.structureOwners` (the layer's owner). */
  @type('uint16') ownerIdx?: number;
  @type('float32') x?: number;
  @type('float32') y?: number;
}

export class SectorState extends Schema {
  @type({ map: ShipState }) ships = new MapSchema<ShipState>();
  /** Structure grid state, keyed by entityId (A2 — see StructureState). */
  @type({ map: StructureState }) structures = new MapSchema<StructureState>();
  /** Interned structure owners: owner index (decimal) → playerId / owner id. */
  @type({ map: 'string' }) structureOwners = new MapSchema<string>();
  /** owner index → display name ('' ⇒ unresolved; the client shows "Unknown"). */
  @type({ map: 'string' }) structureOwnerNames = new MapSchema<string>();
  /** Proximity mines, keyed by mine id. */
  @type({ map: MineState }) mines = new MapSchema<MineState>();
  @type('number') tick: number = 0;
  @type('number') clockRate: number = 1.0;
  /** Base-platforms prototype: this room builds on hex deck plates (room opt
   *  `deck`, testMode only). Synced so join + snapshots carry it (invariant 16). */
  @type('boolean') deck: boolean = false;
  /** Sandbox: every player build is free (room opt `freeBuilds`, sealed rooms
   *  only). Synced so the build menu drops the crate rule (invariant 16). */
  @type('boolean') freeBuilds: boolean = false;
}
