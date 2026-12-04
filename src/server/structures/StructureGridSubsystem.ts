/**
 * The grid pulse (speed-dial-resource-structures plan, Phase 3) — the 1 Hz
 * heartbeat that drives the whole logistics web. Runs OFF the 60 Hz physics tick
 * (LivingWorldDirector pattern); `pulse()` is directly callable so tests drive
 * it deterministically without wall-clock waits.
 *
 * Each pulse, in order:
 *   1. Rebuild grid topology if `registry.topologyDirty`.
 *   2. Construction flow: each blueprint reachable from a Capital with minerals
 *      receives up to `CONSTRUCTION_PULSE_AMOUNT`/pulse, debited from that
 *      Capital. On completion → `isConstructed = true`, HP reset to max,
 *      topology dirtied (the node now relays). Dry source ⇒ construction simply
 *      pauses (emergent, no flag).
 *   3. Repair: damaged BUILT structures receive up to `REPAIR_PULSE_AMOUNT`/pulse
 *      at `REPAIR_COST_PER_HP` per HP.
 *   4. Deconstruction: `isDeconstructing` structures drain at
 *      `DECONSTRUCTION_RATE_KG`/pulse, returning minerals to their Capital;
 *      removed when fully reclaimed.
 *   5. Flash every connection that carried flow (drives the client `grid_pulse`).
 *
 * Power is AGGREGATED (not routed per-connection), so power doesn't flash — only
 * the mineral streams do. The single Phase-3 flow material is `minerals`.
 */
import { ASTEROID_YIELD, yieldHasGoods, yieldInto, type YieldRow } from '../../shared-types/asteroidResources.js';
import { GOOD_IDS, type GoodId } from '../../shared-types/goods.js';
import { PROD_STATE } from '../../shared-types/production.js';
import { AMMO_SHOTS_PER_UNIT } from '../../shared-types/ammo.js';
import { redrawStructure, switchStructure, throttleStructure } from './structurePowerSwitch.js';
import { getStructureKind, isFlatDeckKind } from '../../shared-types/structureKinds.js';
import { structureWorkRate } from '../../shared-types/structurePower.js';
import {
  canUpgradeStructure,
  effectiveStructureMaxHealth,
  structureLevelFactor,
  structureUpgradeCost, structureUpgradeGoods,
} from '../../core/leveling/structureLevel.js';
import { isWeaponId, type WeaponDef, type WeaponId, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import { MINING_BEAM_PLAYER_DPS, resolveMiningBeamEndpoint, type MiningBeamObstacle } from '../../core/combat/miningBeamHazard.js';
import { Grid, type GridObstacle, type ObstacleBox, type PowerSummary } from '../../core/structures/Grid.js';
import { buildStallReason, buildCostsOnlyTime } from './constructionStall.js';
import { deckTileFundingTarget } from './deckTileFunding.js';
import { flashRouteConnections } from './routeFlash.js';
import { batteryChargeOf, chargeComponentBatteries, dischargeComponentBatteries, drainBatteries } from './gridBatteries.js';
import type { Connection, FlowMaterial } from '../../core/structures/Connection.js';
import {
  CONSTRUCTION_PULSE_AMOUNT,
  REPAIR_PULSE_AMOUNT,
  REPAIR_MIN_HP_QUANTUM,
  REPAIR_COST_PER_HP,
  DECONSTRUCTION_RATE_KG,
  CONNECTION_THROUGHPUT,
  MINING_BEAM_CADENCE_MS,
  TRANSFER_PULSE_MS,
  TURRET_TICK_MS,
} from '../../core/structures/structureGridConstants.js';
import { autoConnectStructure, buildGridNodes, linkReachBox, reconnectWithNotice } from './structureGridView.js';
import { captureOwnerlessGrids } from './ownerlessBase.js';
import { structureMountMuzzle, structureNavalTurret, navalBarrelOffset } from '../../core/combat/muzzle.js';
import type { WeaponMount } from '../../shared-types/shipKinds.js';
import type { StructureKind } from '../../shared-types/structureKinds.js';
import { StructureMountTicker, type TurretTargetView } from './StructureMountTicker.js';
import { createRigPose, rigDeployed, type RigPose } from '../../core/articulation/evaluate.js';
import { rigForStructureKind } from '../../core/articulation/rigCatalogue.js';
import type { Rig } from '../../core/articulation/rig.js';
import type { LockEntry } from '../../core/combat/lockState.js';
import type { StructureRecord, StructureRegistry } from './StructureRegistry.js';
import { settleBlueprintBody, settleBuiltGhosts, type BlueprintBodyHooks } from './blueprintBody.js';

/** Cap on reconnect attempts per pulse so a sector full of permanently-stranded
 *  structures (e.g. collinear-blocked leaves) can't make the 1 Hz pulse rescan
 *  the whole registry every beat. Bounded work; the next pulse retries the rest. */
const MAX_RECONNECT_ATTEMPTS_PER_PULSE = 8;
/** Turret ticks between sweeps of fire-control state for removed structures. */
const PRUNE_EVERY_TICKS = 50;
/** Lock signature (u) of the unit-harness fallback target ("a small craft": fighter-sized). */
const FALLBACK_TARGET_SIGNATURE = 10;

/** Shared empty obstacle list for the mining-beam surface clip (the building-block
 *  leg is deferred — see `resolveMiningClip`). Module const ⇒ no per-pulse alloc. */
const EMPTY_MINING_OBSTACLES: readonly MiningBeamObstacle[] = [];

import { resolveTurretBeam } from './turretBeam.js';
export { resolveTurretBeam };

/** `BlueprintBodyHooks`: hologram pass-through (a blueprint turns solid only
 *  with no ship inside; absent ⇒ it turns solid at once). */
export interface StructureGridHooks extends BlueprintBodyHooks {
  registry: StructureRegistry;
  /** Read a structure's current hull (from `swarmHealth`). */
  getHealth(id: string): number;
  /** Sensors S3b: the turrets' sight gate (`StructureMountSink.trackable`). Absent ⇒ always. */
  turretTrackable?(owner: string, targetId: string): boolean;
  /** Write a structure's hull (into `swarmHealth`). */
  setHealth(id: string, hp: number): void;
  /** Despawn a structure's swarm entity (used by deconstruction). */
  despawn(id: string): void;
  /** Phase 4 — nearest mineable asteroid (swarm kind 0) within `range` of
   *  (x, y), or null. Returns the asteroid's dense entityId + pose. */
  findNearestAsteroid(x: number, y: number, range: number): { entityId: number; x: number; y: number; radius: number } | null;
  /** WS-4 / R2.27 — draw up to `amount` from an asteroid's FINITE resource pool;
   *  returns the amount ACTUALLY mined (0 once exhausted). Absent ⇒ infinite
   *  (pre-WS-4 / unit-harness fallback). MUST be reachable only from mining —
   *  combat never depletes asteroid resources (asteroid-interaction-model ADR). */
  drawAsteroidResources?(entityId: number, amount: number): number;
  /** P2c — what an asteroid yields per 10 mined (`ASTEROID_YIELD` by kind, or a
   *  cut-field rock's ore row); absent hook ⇒ plain rock. */
  asteroidYieldOf?(entityId: number): YieldRow;
  /** P2c — put `n` of a good into `rec`'s owner network storage (all or
   *  nothing); returns what was stored. */
  depositGoods?(rec: StructureRecord, good: GoodId, n: number): number;
  /** Would ALL of `goods` fit in `rec`'s owner network storage? A drill asks
   *  before it draws from a rock, so a full network never burns finite ore. */
  canDepositGoods?(rec: StructureRecord, goods: Readonly<Partial<Record<GoodId, number>>>): boolean;
  /** P2c — this sector has a nebula (Gas Collectors work). */
  sectorHasNebula?(): boolean;
  /** P2d — take ONE unit of munitions from `rec`'s owner network storage;
   *  false when there is none. Absent ⇒ unlimited ammo. */
  takeMunition?(rec: StructureRecord): boolean;
  /** P2e — take exactly these goods from `rec`'s owner network storage (all or
   *  nothing; the level 3+ upgrade bill). Absent ⇒ upgrades cost minerals only. */
  takeGoods?(rec: StructureRecord, goods: Partial<Record<GoodId, number>>): boolean;
  /** Phase 5 — nearest target within `range` of (x, y) for a turret owned by
   *  `owner`, or null. Returns the target's damage id + entityId + pose. B2: a
   *  player-owned turret engages drones and robots (unchanged); an NPC-owned
   *  turret engages whatever `relationOf` says is hostile to its owner,
   *  players included. A player target has `playerId` set (entityId -1). */
  findNearestDrone?(
    x: number,
    y: number,
    range: number,
    owner: string,
  ): { id: string; entityId: number; x: number; y: number; playerId?: string } | null;
  /** Coastal defences — EVERY target hostile to `owner` within `range` of
   *  (x, y), written into the pooled `out` with its velocity and target class;
   *  returns how many. Each turret then picks by its own calibre's priority
   *  (`StructureMountTicker`). Absent ⇒ the nearest from `findNearestDrone`,
   *  standing still, as a small craft (unit harnesses). */
  turretTargets?(x: number, y: number, range: number, owner: string, out: TurretTargetView[]): number;
  /** Phase 5 — apply turret damage to a target through the standard path. */
  applyDamage?(targetId: string, shooterId: string, damage: number): void;
  /** A fence blocks every shot, its owner's turret beams included (user
   *  ruling 2026-11-02): if a blocking shield wall lies along the beam within
   *  `maxDist`, it absorbs the hit; returns the crossing distance, else null.
   *  Absent ⇒ no walls (unit harnesses). */
  blockBeamAtWall?(fromX: number, fromY: number, dirX: number, dirY: number, maxDist: number, damage: number): number | null;
  /** Friendly fire (owner decision 2026-11-10) — the first thing along the
   *  beam within `maxDist`, of ANY side (its owner's own ship and structures
   *  included), skipping only `skipId` (the turret). Returns the internal id
   *  (for `applyDamage`), the wire id (for `broadcastBeam`) and the distance;
   *  the result may be a reused scratch. Absent ⇒ the beam lands on its target
   *  (unit harnesses). */
  beamFirstHit?(
    fromX: number, fromY: number, dirX: number, dirY: number, maxDist: number, skipId: string,
  ): { id: string; wireId: string; dist: number } | null;
  /** NPC line of fire (friendly fire slice 2): true ⇒ a body FRIENDLY to
   *  `rec`'s owner (its own base's structures and NPC ships of its side; for
   *  a player's turret, the owner's own ship and structures) lies on the shot
   *  from (fx, fy) along unit (dx, dy) for `maxDist` (to `targetId`), so the
   *  mount holds fire this turret tick: it keeps aiming, the lock stays and
   *  the reload is not spent. With `weaponId` (mount `mountIdx`), a beam or
   *  slug also holds on a line blocked by any solid body for the tolerance
   *  (`BlockedLineHold`). Absent ⇒ never blocked (unit harnesses). */
  lineOfFireBlocked?(
    rec: StructureRecord, targetId: string, fx: number, fy: number, dx: number, dy: number, maxDist: number, weaponId?: WeaponId, mountIdx?: number,
  ): boolean;
  /** Phase 5 — broadcast the turret fire beam (laser_fired). */
  broadcastBeam?(shooterId: string, fromX: number, fromY: number, toX: number, toY: number, targetId: string, mountId?: string): void;
  /** WS-8 (R2.15) — spawn a server PROJECTILE bolt from a Bolt Turret toward its
   *  target (the player/AI fire path's `spawnServerProjectile`, ownerId = the
   *  turret's `pstruct-` id). Absent ⇒ no bolt (unit-harness fallback). */
  spawnProjectile?(shooterId: string, x: number, y: number, vx: number, vy: number, damage: number, radius: number, maxTicks: number, weaponId: WeaponId): void;
  /** WS-8 (R2.15) — launch a homing MISSILE from a Missile Turret toward its
   *  target (the player/AI fire path's `spawnServerMissile`; ownerId = the
   *  turret's `pstruct-` id, which the missile targeting restricts to drones).
   *  `dirX`/`dirY` are the UNIT aim direction. Absent ⇒ no missile. */
  spawnMissile?(shooterId: string, x: number, y: number, dirX: number, dirY: number, def: MissileWeaponDef): void;
  /** WS-4 Phase 3 — apply the mining beam's light player-damage RAY: any player
   *  ship intersecting the miner→asteroid segment takes `perHitDamage`. A thin
   *  damage ray, NOT a physics collider (movement is unblocked). Absent ⇒ no-op. */
  damagePlayersInBeam?(minerId: string, fromX: number, fromY: number, toX: number, toY: number, perHitDamage: number): void;
  /** Live non-structure obstacles (asteroids) that block a connection's line of
   *  sight — same source the placement subsystem passes to autoConnectStructure.
   *  Used by the reconnect sweep so a retry honours current asteroid geometry;
   *  `near` (the links' `linkReachBox`) adds the rocks there with no body.
   *  Optional: omitted ⇒ structures-only LOS (byte-identical). */
  getObstacles?: (near?: ObstacleBox) => readonly GridObstacle[];
  /** Gameplay audit — a blueprint finished construction this pulse (1 Hz, room
   *  owns the sectorKey). Optional ⇒ no-op in the unit harness. */
  onConstructed?: (owner: string, kind: string) => void;
  /** Capture 4E S4 — ownerless structures changed owner (the room persists). */
  onCaptured?: () => void;
  /** v4 T1 — spare power left after the batteries fill goes to teleporter
   *  capacitors in the component. Returns how much was used. */
  chargeCapacitors?: (members: readonly string[], spare: number) => number;
  /** Economy v2 — a PREPAID structure (placed from a packed item) finished
   *  deconstructing: the room repacks it. Called BEFORE it is despawned. */
  onRepack?: (rec: StructureRecord) => void;
  /** Structure-restyle 2h: the room's game tick (`serverTick`), what a rig
   *  clip record is timed in. A turret whose rig is stowed (a pop-up packed
   *  under its hatch, or still rising) holds fire (`rigDeployed`). Absent ⇒
   *  no rig gate (unit harnesses). */
  rigTick?: () => number;
  /** The room's grid pulse period, ms (the timer that calls `pulse`; a test
   *  room's `structureGridPulseMs`). Absent ⇒ `TRANSFER_PULSE_MS`. */
  pulseMs?: number;
}

export interface GridPulseResult {
  /** Connection endpoints + the flow MATERIAL that crossed them this pulse (for
   *  `grid_pulse`). WS-D (#12) — each edge is tagged with its own material
   *  (`repair` / `minerals` / `construction`) so the client tints per-edge: a
   *  repair route greens, a haul route oranges, a build route cyans, all in the
   *  SAME pulse. Idle edges are simply absent (the client renders muted-blue). */
  flashed: Array<[string, string, FlowMaterial]>;
  /** The DOMINANT pulse material — kept for the back-compat single-material wire
   *  field; `'minerals'` when anything mineral-ish flowed, else the first flashed
   *  edge's material. Per-edge material on `flashed` is the authoritative tint. */
  material: FlowMaterial;
}

export class StructureGridSubsystem {
  private readonly grid = new Grid();
  /** Structures whose component is currently held `powered` by stored battery
   *  charge despite a negative generation balance (rebuilt each `pulse()` by
   *  `processBatteryPower`). The single source of "battery-backed" truth read by
   *  `powerSummaryFor`, so the gates + the snapshot slice agree. */
  private readonly batteryRescued = new Set<string>();

  /** Coastal defences — per-mount fire control for every defence structure. */
  private readonly mounts: StructureMountTicker;
  /** Rig pose scratch per rig (`turretDeployed`), made once per rig. */
  private readonly rigScratch = new Map<Rig, RigPose>();
  /** Quad AA: the next barrel to fire, per structure. */
  private readonly aaBarrel = new Map<string, number>();
  private turretTicks = 0;
  /** Fallback candidate for rooms without `turretTargets` (unit harnesses). */
  private readonly nearestView: TurretTargetView = { id: '', entityId: -1, x: 0, y: 0, vx: 0, vy: 0, cls: 'small', signature: FALLBACK_TARGET_SIGNATURE };
  /** Scratch for `linkReachBox` (the reconnect `near` box). */
  private readonly linkBox: ObstacleBox = { x0: 0, y0: 0, x1: 0, y1: 0 };
  /** The player-facing reason the last `reconnect` made no new link (e.g.
   *  "Can't link: the way is blocked by an asteroid or structure"), or null
   *  when it linked (or the id was unknown). The room sends it as a notice,
   *  like `StructurePlacementSubsystem.lastRefusal`. */
  lastReconnectRefusal: string | null = null;

  /** The grid pulse period, ms: the room's pulse timer AND the build ETA read it. */
  get pulseMs(): number { return this.hooks.pulseMs ?? TRANSFER_PULSE_MS; }

  constructor(private readonly hooks: StructureGridHooks) {
    this.mounts = new StructureMountTicker({
      targets: (x, y, range, owner, out) => this.turretTargets(x, y, range, owner, out),
      fire: (rec, kind, mountIdx, mount, def, ndx, ndy, target, nowMs) =>
        this.fireMount(rec, kind, mountIdx, mount, def, ndx, ndy, target, nowMs),
      trackable: (owner, targetId) => this.hooks.turretTrackable?.(owner, targetId) !== false,
    });
  }

  /** Sensors S3b: every completed structure-turret lock (`SensorSubsystem.beat`). */
  forEachTurretLock(v: { lockedOn(lockerId: string, targetId: string): void }): void {
    this.mounts.forEachLocked(v);
  }

  /** A defence structure's slewed mount angles (arc-local, catalogue order),
   *  for the snapshot. Undefined before its first turret tick. */
  mountAnglesOf(id: string): Float32Array | undefined {
    return this.mounts.anglesOf(id);
  }

  /** testMode `instantLock`: every structure-turret lock completes on the step it starts. */
  setInstantTurretLocks(on: boolean): void {
    this.mounts.setInstantLocks(on);
  }

  /** testMode `lockTimeCapS`: no structure-turret lock takes longer than `capS` s. */
  setTurretLockTimeCap(capS: number | undefined): void {
    this.mounts.setLockTimeCap(capS);
  }

  /** Test seam: mount `i`'s lock on structure `id`. */
  turretLockOf(id: string, i: number): Readonly<LockEntry> | undefined {
    return this.mounts.lockOf(id, i);
  }

  /** testMode trigger (`test_reload_turrets`): reload every structure gun. */
  reloadAllTurrets(): void {
    this.mounts.reloadAll();
  }

  /** Effective power for a structure, read by the turret/miner gates AND the
   *  snapshot slice. `netPower` is the raw generation balance (may be negative
   *  while batteries carry the load); `powered` is BATTERY-BACKED — a
   *  capital-connected deficit stays powered while its component's batteries
   *  hold enough charge to cover the per-pulse shortfall. With no batteries this
   *  is byte-identical to the raw grid summary. A rescue reads full supply. */
  powerSummaryFor(id: string): PowerSummary {
    const raw = this.grid.powerSummaryFor(id);
    if (this.hooks.registry.get(id)?.switchedOff === true) return { netPower: raw.netPower, powered: false, supplyFrac: 0 }; // owner Off
    if (raw.powered || !this.batteryRescued.has(id)) return raw;
    return { netPower: raw.netPower, powered: true, supplyFrac: 1 };
  }

  /**
   * Phase 5 — aim + fire turrets. Called on the faster turret tick (NOT the
   * 1 Hz pulse) so turrets engage responsively. Reads the live grid built by
   * the most recent `pulse()` rebuild.
   *
   * Coastal defences (plan coastal-defences): every built + powered defence
   * structure runs the capital-ship fire control, mount by mount
   * (`StructureMountTicker`): its own target by calibre priority, arcs,
   * tracking, lead, a turning barrel, fire only when on target. The shot is
   * dispatched by the bound weapon's MODE (`fireMount`): hitscan = the
   * continuous beam; projectile = shells / bolts, one per barrel; missile = a
   * homing missile.
   */
  tickTurrets(nowMs: number): void {
    if ((!this.hooks.findNearestDrone && !this.hooks.turretTargets) || !this.hooks.applyDamage) return;
    const dt = this.mounts.beginTick(nowMs, TURRET_TICK_MS / 1000);
    for (const rec of this.hooks.registry.all()) {
      if (!rec.isConstructed) continue;
      const kind = getStructureKind(rec.kind);
      const mounts = kind.mounts;
      // A DEFENCE TURRET = a structure with a `weaponRange` AND a weaponised
      // mount. Data-driven (Open/Closed): includes every turret and coastal gun
      // and EXCLUDES the Miner (it has `miningRange` + a 'laser' DRILL, driven
      // by tickMiners — NOT a `weaponRange`).
      if (kind.weaponRange == null || mounts === undefined || mounts.length === 0 || !isWeaponId(mounts[0]!.weaponId)) continue;
      if (!this.powerSummaryFor(rec.id).powered) {
        rec.turretTargetEntityId = undefined;
        rec.turretTargetPlayer = undefined;
        this.mounts.idle(rec);
        this.setActive(rec, false);
        continue;
      }
      // A stowed pop-up turret neither acquires nor fires (its barrels stay put).
      if (!this.turretDeployed(rec)) {
        rec.turretTargetEntityId = undefined;
        rec.turretTargetPlayer = undefined;
        this.mounts.idle(rec);
        this.setActive(rec, false);
        continue;
      }
      // Reach is the gun's, whatever the level (a level upgrades damage +
      // HP; `fireMount` reads the damage factor).
      const target = this.mounts.tick(rec, kind, mounts, nowMs, dt);
      // B2 — a player target has no swarm entity id; it rides as a player id.
      rec.turretTargetPlayer = target?.playerId;
      rec.turretTargetEntityId = target && target.playerId === undefined ? target.entityId : undefined;
      this.setActive(rec, target !== null);
    }
    // Forget fire-control state of structures that are gone (every ~5 s).
    if (++this.turretTicks % PRUNE_EVERY_TICKS === 0) {
      const reg = this.hooks.registry;
      this.mounts.prune((id) => reg.get(id) !== undefined);
      for (const id of this.aaBarrel.keys()) if (reg.get(id) === undefined) this.aaBarrel.delete(id);
    }
  }

  /** Structure-restyle 2h: is `rec`'s rig deployed (no rig, no lift joint,
   *  or every lift fully raised at the room's tick)? No clip record ⇒ the
   *  rig's idle pose (a pop-up turret idles deployed). Allocation-free after
   *  the first call per rig. */
  private turretDeployed(rec: StructureRecord): boolean {
    const tickOf = this.hooks.rigTick;
    if (tickOf === undefined) return true;
    const rig = rigForStructureKind(rec.kind);
    if (rig === null) return true;
    let scratch = this.rigScratch.get(rig);
    if (scratch === undefined) { scratch = createRigPose(rig); this.rigScratch.set(rig, scratch); }
    return rigDeployed(rig, rec.rigClip ?? null, tickOf(), scratch);
  }

  /** Every hostile in range (the room's hook), else the nearest one from
   *  `findNearestDrone`, standing still, as a small craft. */
  private turretTargets(x: number, y: number, range: number, owner: string, out: TurretTargetView[]): number {
    if (this.hooks.turretTargets) return this.hooks.turretTargets(x, y, range, owner, out);
    const t = this.hooks.findNearestDrone?.(x, y, range, owner) ?? null;
    if (t === null) return 0;
    const v = this.nearestView;
    v.id = t.id; v.entityId = t.entityId; v.playerId = t.playerId; v.x = t.x; v.y = t.y;
    out[0] = v;
    return 1;
  }

  /**
   * Fire one mount along its barrel (unit ndx, ndy). Damage scales with the
   * structure's level. A naval mount fires a salvo, one shell per barrel from
   * each drawn barrel tip; quad AA fires its barrels in turn. A shield wall
   * between the gun and its muzzle takes the shot (a fence blocks its owner's
   * own fire, user ruling 2026-11-02). False when it couldn't fire (no
   * munitions), so the mount keeps its reload.
   */
  private fireMount(
    rec: StructureRecord, kind: StructureKind, _mountIdx: number, mount: WeaponMount, def: WeaponDef,
    ndx: number, ndy: number, target: TurretTargetView, nowMs: number,
  ): boolean {
    const lvlMul = structureLevelFactor(rec.level);
    const damage = (kind.weaponDamage ?? def.damage) * lvlMul;
    const muzzle = structureMountMuzzle(rec.kind, mount);
    // Line of fire: hold while a friendly is between the muzzle and the
    // target (returning false keeps the reload; the lock is untouched).
    if (this.hooks.lineOfFireBlocked) {
      const lx = target.x - rec.x, ly = target.y - rec.y;
      const ll = Math.hypot(lx, ly);
      if (ll > muzzle && this.hooks.lineOfFireBlocked(
        rec, target.id, rec.x + (lx / ll) * muzzle, rec.y + (ly / ll) * muzzle, lx / ll, ly / ll, ll - muzzle, def.id, _mountIdx,
      )) return false;
    }
    if (def.mode === 'hitscan') {
      // Continuous beam: a steady stream of small hits the client renders as
      // one beam (Issue 5). DPS-budget DoT on the beam cadence; the barrel is
      // on target, so the hit lands on it.
      const { perHitDamage } = resolveTurretBeam(damage, kind.fireRateMs ?? 600, def.cooldownTicks);
      rec.lastTurretFireMs = nowMs;
      const bdx = target.x - rec.x;
      const bdy = target.y - rec.y;
      const blen = Math.hypot(bdx, bdy);
      // Drawn from the barrel tip (the shared muzzle, #15).
      const tip = blen > 1e-6 ? Math.min(blen, muzzle) / blen : 0;
      const fromX = rec.x + bdx * tip, fromY = rec.y + bdy * tip;
      // Friendly fire (owner decision 2026-11-10): the beam lands on the FIRST
      // thing it meets between the barrel tip and the target, of any side —
      // its owner's own ship included. Distances below are from the centre.
      let hitId = target.id;
      let hitT = blen;
      let hitX = target.x, hitY = target.y;
      if (blen > 1e-6 && this.hooks.beamFirstHit) {
        const tipD = blen * tip;
        const h = this.hooks.beamFirstHit(fromX, fromY, bdx / blen, bdy / blen, blen - tipD, rec.id);
        if (h !== null && h.id !== target.id) {
          hitId = h.id;
          hitT = tipD + h.dist;
          hitX = rec.x + (bdx / blen) * hitT;
          hitY = rec.y + (bdy / blen) * hitT;
        }
      }
      // A shield wall in the way (its owner's own fence included) takes the
      // hit and the beam ends there.
      const wallT = blen > 1e-6 && this.hooks.blockBeamAtWall
        ? this.hooks.blockBeamAtWall(rec.x, rec.y, bdx / blen, bdy / blen, hitT, perHitDamage)
        : null;
      if (wallT !== null) {
        this.hooks.broadcastBeam?.(rec.id, fromX, fromY, rec.x + (bdx / blen) * wallT, rec.y + (bdy / blen) * wallT, '');
        return true;
      }
      this.hooks.applyDamage!(hitId, rec.id, perHitDamage);
      this.hooks.broadcastBeam?.(rec.id, fromX, fromY, hitX, hitY, hitId);
      return true;
    }
    // P2d — physical ordnance spends munitions (one per salvo).
    if (!this.spendAmmo(rec)) return false;
    rec.lastTurretFireMs = nowMs;
    if (this.hooks.blockBeamAtWall?.(rec.x, rec.y, ndx, ndy, muzzle, damage) != null) return true;
    if (def.mode === 'projectile') this.fireShells(rec, mount, damage, def, ndx, ndy, muzzle);
    else if (def.mode === 'missile') this.hooks.spawnMissile?.(rec.id, rec.x + ndx * muzzle, rec.y + ndy * muzzle, ndx, ndy, def);
    return true;
  }

  /** Spawn a mount's shells: one per barrel of a naval gun (from each drawn
   *  tip, shared offsets #15), the next barrel of a quad AA, or a single bolt.
   *  A static structure has no velocity to inherit. Alloc-free. */
  private fireShells(
    rec: StructureRecord, mount: WeaponMount, damage: number, def: WeaponDef, ndx: number, ndy: number, muzzle: number,
  ): void {
    if (!this.hooks.spawnProjectile || def.mode !== 'projectile') return;
    const ox = rec.x + ndx * muzzle, oy = rec.y + ndy * muzzle;
    const naval = structureNavalTurret(mount);
    const rightX = ndy, rightY = -ndx;
    if (naval === null || naval.barrels <= 1) {
      this.hooks.spawnProjectile(rec.id, ox, oy, ndx * def.speed, ndy * def.speed, damage, def.radius, def.maxTicks, def.id);
      return;
    }
    if (mount.size === 'AA') {
      const k = (this.aaBarrel.get(rec.id) ?? 0) % naval.barrels;
      this.aaBarrel.set(rec.id, k + 1);
      const off = navalBarrelOffset(naval, k);
      this.hooks.spawnProjectile(rec.id, ox + rightX * off, oy + rightY * off, ndx * def.speed, ndy * def.speed, damage, def.radius, def.maxTicks, def.id);
      return;
    }
    for (let k = 0; k < naval.barrels; k++) {
      const off = navalBarrelOffset(naval, k);
      this.hooks.spawnProjectile(rec.id, ox + rightX * off, oy + rightY * off, ndx * def.speed, ndy * def.speed, damage, def.radius, def.maxTicks, def.id);
    }
  }

  /**
   * P2d — spend one shot. An empty magazine reloads AMMO_SHOTS_PER_UNIT shots
   * from one unit of munitions in the owner's network storage; with none, the
   * turret is flagged `noAmmo` and doesn't fire. Kinds that don't use ammo,
   * and rooms without the `takeMunition` hook (unit harnesses), never block.
   */
  private spendAmmo(rec: StructureRecord): boolean {
    const per = (AMMO_SHOTS_PER_UNIT as Record<string, number | undefined>)[rec.kind];
    if (per === undefined || !this.hooks.takeMunition) return true;
    if ((rec.ammo ?? 0) <= 0) {
      if (!this.hooks.takeMunition(rec)) {
        rec.noAmmo = true;
        return false;
      }
      rec.ammo = per;
    }
    rec.ammo = (rec.ammo ?? 0) - 1;
    rec.noAmmo = false;
    return true;
  }

  /** One grid heartbeat. `nowMs` stamps connection flashes. */
  pulse(nowMs: number): GridPulseResult {
    const registry = this.hooks.registry;
    // Reconnect sweep FIRST (playtest Issue 2): placement auto-connects once, so
    // retry stranded structures; the rebuild below sees new edges THIS pulse.
    this.processReconnect();
    if (registry.topologyDirty) {
      // Capture 4E S4 — the ONE seam: ownerless pieces joined to a player's Capital flip first.
      if (captureOwnerlessGrids(registry)) { registry.syncPlateOwners(); this.hooks.onCaptured?.(); }
      this.grid.rebuild(buildGridNodes(registry), registry.adjacencyMap());
      registry.topologyDirty = false;
    }

    // Batteries charge/discharge BEFORE the power-gated steps so this pulse's
    // mining/turret gating sees the battery-backed power state.
    this.processBatteryPower();

    const flashed: Array<[string, string, FlowMaterial]> = [];
    this.processMining();
    this.processGas();
    this.processTransfer(nowMs, flashed);
    this.processConstruction(nowMs, flashed);
    settleBuiltGhosts(registry.all(), this.hooks); // built outside the pulse (restore, seeded bases)
    this.processRepair(nowMs, flashed);
    this.processDeconstruction(nowMs, flashed);
    // Dominant pulse material (back-compat single field): prefer 'minerals' when
    // any haul/reclaim flowed (the common steady-state), else the first edge's.
    let material: FlowMaterial = 'minerals';
    if (flashed.length > 0) {
      material = flashed[0]![2];
      for (let i = 0; i < flashed.length; i++) {
        if (flashed[i]![2] === 'minerals') { material = 'minerals'; break; }
      }
    }
    return { flashed, material };
  }

  /**
   * Retry auto-connection for any structure with zero connections (playtest
   * 2026-06-10 Issue 2). Covers the temporal strandings placement-time
   * connection can't: hub placed AFTER its leaves, a target hub that was at
   * `maxConnections` when the leaf landed but has since freed a slot, an
   * asteroid that has since drifted out of the connecting segment. Capped per
   * pulse. Permanently-blocked geometry (collinear leaves) simply keeps
   * returning null cheaply. `autoConnectStructure` dirties topology on success.
   * Obstacles are gathered per attempt over the box its links may run in
   * (`linkReachBox`, so unloaded cut-field rocks block too), and only when
   * something is in range: a pulse with nothing stranded gathers nothing.
   */
  private processReconnect(): void {
    const registry = this.hooks.registry;
    let attempts = 0;
    for (const rec of registry.all()) {
      if (attempts >= MAX_RECONNECT_ATTEMPTS_PER_PULSE) break;
      if (registry.connectionCount(rec.id) > 0 || isFlatDeckKind(rec.kind)) continue; // a road takes no cable
      // Phase 5 — a structure that has EVER connected and is now at 0 was either
      // deliberately CLEARED by the player or ORPHANED by its hub's destruction.
      // Leave it orphaned until the player manually reconnects (the sweep used to
      // re-wire it instantly, making the Clear button pointless). Only NEVER-
      // connected placements (temporal strandings, Issue 2) auto-connect here.
      if (registry.hasEverConnected(rec.id)) continue;
      attempts++;
      if (!linkReachBox(registry, rec.id, this.linkBox)) continue;
      autoConnectStructure(registry, rec.id, this.hooks.getObstacles?.(this.linkBox));
    }
  }

  /**
   * Battery charge/discharge (batteries plan). Runs each pulse over every
   * capital-connected component:
   *   - a SURPLUS (`netPower > 0`) charges the component's batteries (even split
   *     across those not yet full, capped at `powerStorageCapacity`);
   *   - a DEFICIT (`netPower < 0`) is covered by discharging batteries IF their
   *     combined charge can meet the full per-pulse shortfall — the component
   *     then stays `powered` (battery-backed) and the shortfall is drained from
   *     storage; if they can't cover it, the component browns out (raw rule) and
   *     the batteries hold their charge.
   * Rebuilds `batteryRescued` from scratch each pulse. Power units are per-pulse
   * (same scale as the rest of the pulse economy — mining/construction amounts).
   */
  private processBatteryPower(): void {
    this.batteryRescued.clear();
    this.grid.forEachComponent((members, netPower, hasCapital) => {
      // A capital-less island is unpowered (raw rule) — batteries inert there.
      if (!hasCapital) return;
      if (netPower > 0) {
        const left = chargeComponentBatteries(this.hooks.registry, members, netPower);
        if (left > 0) this.hooks.chargeCapacitors?.(members, left);
      }
      else if (netPower < 0) dischargeComponentBatteries(this.hooks.registry, members, -netPower, this.batteryRescued);
    });
  }

  /** Living World P1a-2 — every structure id in the connected grid component
   *  containing `id` (incl. `id`). The base storage network is a component. */
  componentMembersOf(id: string): readonly string[] {
    return [...this.grid.componentMembers(id)];
  }

  /** Total stored battery charge in the connected component containing `id`
   *  (shield-fence plan — the wall's depletable buffer). 0 if `id` is unbuilt. */
  componentBatteryCharge(id: string): number {
    return batteryChargeOf(this.hooks.registry, this.grid.componentMembers(id));
  }

  /** Drain up to `amount` from the component's batteries (a shield-wall hit).
   *  Returns the amount actually drained. */
  drainComponentBatteries(id: string, amount: number): number {
    return drainBatteries(this.hooks.registry, this.grid.componentMembers(id), amount);
  }

  /** Phase 4 — each built + powered Miner extracts `miningRate` from the
   *  nearest in-range asteroid into its local buffer (capped by storage). */
  /** P2c — powered Gas Collectors gather gas in a nebula sector, straight
   *  into network storage. Elsewhere they report nothing to collect. */
  private processGas(): void {
    const nebula = this.hooks.sectorHasNebula?.() === true;
    for (const rec of this.hooks.registry.all()) {
      if (!rec.isConstructed) continue;
      const rate = getStructureKind(rec.kind).gasRate;
      if (rate == null || rate <= 0) continue;
      const powered = this.powerSummaryFor(rec.id).powered;
      const working = nebula && !!this.hooks.depositGoods && powered;
      this.setActive(rec, working);
      // The row's work state (client work glow): no nebula = nothing to collect.
      const state = !powered ? PROD_STATE.unpowered : working ? PROD_STATE.running : PROD_STATE.starved;
      if ((rec.prodState ?? PROD_STATE.none) !== state) rec.prodState = state;
      // The owner throttle scales the haul (structureWorkRate; 0% gathers nothing).
      const n = Math.round(rate * structureWorkRate(rec));
      if (working && n > 0) this.hooks.depositGoods!(rec, 'gas', n);
    }
  }

  private processMining(): void {
    for (const rec of this.hooks.registry.all()) {
      // P2c — any kind with a mining rate drills (the Miner and the Deep Core Rig).
      if (!rec.isConstructed || getStructureKind(rec.kind).miningRate == null) continue;
      if (!this.powerSummaryFor(rec.id).powered) {
        this.clearMiningTarget(rec);
        this.setActive(rec, false);
        continue;
      }
      const kind = getStructureKind(rec.kind);
      // findNearestAsteroid SKIPS exhausted rocks (resources<=0), so an
      // exhausted asteroid is never returned and the miner auto-retargets to a
      // fresh in-range rock (or clears its target → the beam stops).
      const target = this.hooks.findNearestAsteroid(rec.x, rec.y, kind.miningRange ?? 0);
      if (!target) { this.clearMiningTarget(rec); this.setActive(rec, false); continue; }
      this.setActive(rec, true);
      // Cache the target + its (static) pose so the faster mining-beam tick
      // (tickMiners) can broadcast the beam endpoint without re-scanning. Build
      // the `swarm-<eid>` wire id ONLY when the target rock CHANGES, so the
      // steady-state (mining one rock) never allocates a template string — the
      // ~5 Hz tickMiners reads the cached `miningTargetWireId` (invariant #14).
      if (rec.miningTargetEntityId !== target.entityId) {
        rec.miningTargetWireId = 'swarm-' + target.entityId;
      }
      rec.miningTargetEntityId = target.entityId;
      rec.miningTargetX = target.x;
      rec.miningTargetY = target.y;
      rec.miningTargetRadius = target.radius;
      // P1b — resolve the beam endpoint: clip at the asteroid SURFACE so the beam
      // cuts at the point of impact instead of plunging to the centre.
      this.resolveMiningClip(rec);
      // WS-4 / R2.27 — draw from the asteroid's FINITE resource pool, capped by
      // the miner's per-pulse rate AND its remaining storage (don't burn finite
      // ore into full storage). drawAsteroidResources decrements the pool and
      // returns the amount actually mined; absent hook ⇒ flat rate (pre-WS-4 /
      // unit-harness fallback). Combat never reaches this hook (ADR boundary).
      // P2c — what the rock yields: rock → minerals, ice → ice, crystal-veined
      // → minerals + crystal (a yield row per 10 mined, split by `yieldInto`). Minerals go to the
      // drill's buffer (hauled to the Capital as before); other goods go
      // straight into the owner's network storage.
      const y = this.hooks.asteroidYieldOf?.(target.entityId) ?? ASTEROID_YIELD.rock;
      const deposit = yieldHasGoods(y) ? this.hooks.depositGoods : undefined;
      // The owner throttle scales the per-pulse rate (structureWorkRate).
      let want = Math.min(Math.round((kind.miningRate ?? 0) * structureWorkRate(rec)), kind.storageCapacity - rec.minerals);
      // A full network never burns finite ore: if this pulse's goods wouldn't
      // all fit, the drill idles and the rock keeps them.
      if (deposit && this.hooks.canDepositGoods && want > 0) {
        const plan = yieldInto(y, want, this._yieldScratch);
        plan.minerals = 0;
        if (!this.hooks.canDepositGoods(rec, plan)) {
          this.setActive(rec, false);
          continue;
        }
      }
      const drawn = this.hooks.drawAsteroidResources
        ? this.hooks.drawAsteroidResources(target.entityId, want)
        : want;
      const goods = yieldInto(y, drawn, this._yieldScratch);
      rec.minerals = Math.min(kind.storageCapacity, rec.minerals + (goods.minerals ?? 0));
      if (deposit) {
        // Same order as the check above, and never more than it planned, so it fits.
        for (const g of GOOD_IDS) {
          const n = g === 'minerals' ? 0 : goods[g] ?? 0;
          if (n > 0) deposit(rec, g, n);
        }
      }
    }
  }

  /** Reused yield record for the Miner (alloc-free, #14). */
  private readonly _yieldScratch: Partial<Record<GoodId, number>> = {};

  /**
   * Active power — mark whether a structure draws its full consumption. A
   * change adjusts its grid component's net power in O(1) (no rebuild).
   */
  setActive(rec: StructureRecord, active: boolean): void {
    const on = active && rec.switchedOff !== true; // the owner's Off wins
    if ((rec.drawFull === true) !== on) redrawStructure(rec, rec.switchedOff === true, on, this.adjustDraw);
  }

  /** The owner On/Off switch (`structurePowerSwitch.ts`); false if nothing changed. */
  setSwitchedOn(rec: StructureRecord, on: boolean): boolean { return switchStructure(rec, on, this.adjustDraw); }
  /** The owner's power throttle in tenths (`structurePowerSwitch.ts`); false if nothing changed. */
  setThrottle(rec: StructureRecord, tenths: number): boolean { return throttleStructure(rec, tenths, this.adjustDraw); }
  private readonly adjustDraw = (id: string, delta: number): void => this.grid.adjustDraw(id, delta);

  /** Clear a Miner's target + cached pose (unpowered / no in-range rock) so the
   *  mining beam stops on the next tick. */
  private clearMiningTarget(rec: StructureRecord): void {
    rec.miningTargetEntityId = undefined;
    rec.miningTargetX = undefined;
    rec.miningTargetY = undefined;
    rec.miningTargetRadius = undefined;
    rec.miningClipX = undefined;
    rec.miningClipY = undefined;
    rec.miningBeamBlocked = undefined;
    rec.miningTargetWireId = undefined;
  }

  /**
   * P1b — resolve a Miner's mining-beam endpoint (`miningClipX/Y`) + whether it is
   * blocked (`miningBeamBlocked`). The beam, like a real laser, stops at the first
   * solid thing it meets along the miner→asteroid line:
   *   - default: the asteroid SURFACE (centre − radius), so it visibly CUTS at the
   *     point of impact instead of plunging to the centre;
   *   - sooner: any OTHER built structure whose collider the ray enters first — the
   *     beam stops at that building (it no longer shoots through), and a blocked
   *     beam mines nothing.
   * Pure scalar `rayHitsSphere` per other structure; runs on the 1 Hz pulse (off
   * the 60 Hz tick), so the linear scan over the small structure set is fine.
   */
  private resolveMiningClip(rec: StructureRecord): void {
    // Cut at the asteroid SURFACE (P1b). The building-block leg of the same
    // complaint ("don't shoot THROUGH buildings") is intentionally NOT wired here
    // yet: `resolveMiningBeamEndpoint` supports + unit-tests the obstacle clip, but
    // a miner's OWN base structures sit near its beam line, so a naive block stops
    // legitimate mining — wiring it needs an own-faction-exclusion policy. Pass NO
    // obstacles for now (surface clip only). `EMPTY_OBSTACLES` avoids a per-pulse
    // alloc.
    const result = resolveMiningBeamEndpoint(
      rec.x, rec.y,
      rec.miningTargetX ?? rec.x, rec.miningTargetY ?? rec.y, rec.miningTargetRadius ?? 0,
      EMPTY_MINING_OBSTACLES,
    );
    rec.miningClipX = result.x;
    rec.miningClipY = result.y;
    rec.miningBeamBlocked = result.blocked;
  }

  /**
   * WS-4 Phase 2 (R2.27) — broadcast each built+powered Miner's MINING BEAM
   * (`laser_fired`, mountId `drill`) from the miner to its cached target asteroid
   * pose, on the `MINING_BEAM_CADENCE_MS` gate. Mirrors `tickTurrets`; ticked
   * from the same `structureTurretTick` timer (faster than the 1 Hz pulse so the
   * CONTINUOUS beam doesn't flicker under the client's ~400 ms laser TTL).
   *
   * The drill mount is NOT slewed: a structure shooter's beam renders from the
   * WIRE endpoints (miner → asteroid), so a mount-angle slew would have zero
   * render effect AND would add a second mount-angle ownership site (Invariant
   * #12). The endpoint pose is the static asteroid pose cached by `processMining`.
   * Allocation-free (invariant #14): per-record scalar cadence compare + the
   * target's `swarm-<eid>` wire id is READ from `rec.miningTargetWireId` (built
   * by `processMining` only when the target rock changes), so a steady mining
   * broadcast allocates nothing.
   */
  tickMiners(nowMs: number): void {
    if (!this.hooks.broadcastBeam) return;
    for (const rec of this.hooks.registry.all()) {
      if (!rec.isConstructed || getStructureKind(rec.kind).miningRate == null) continue;
      if (rec.miningTargetEntityId === undefined || rec.miningTargetX === undefined || rec.miningTargetY === undefined) continue;
      if (rec.miningTargetWireId === undefined) continue;
      if (!this.powerSummaryFor(rec.id).powered) continue;
      if (nowMs - (rec.lastMiningBeamMs ?? -Infinity) < MINING_BEAM_CADENCE_MS) continue;
      rec.lastMiningBeamMs = nowMs;
      // P1b — broadcast to the CLIPPED endpoint (asteroid surface, or a structure
      // blocking the line of sight) so the beam cuts at the point of impact instead
      // of plunging through the rock / through buildings. Falls back to the centre
      // before the first pulse resolves the clip.
      const toX = rec.miningClipX ?? rec.miningTargetX;
      const toY = rec.miningClipY ?? rec.miningTargetY;
      this.hooks.broadcastBeam(rec.id, rec.x, rec.y, toX, toY, rec.miningTargetWireId, 'drill');
      // WS-4 Phase 3 — light player-damage ray along the same (clipped) beam.
      // Per-broadcast chip = DPS × cadence so the effective DPS is constant
      // regardless of the beam cadence (the resolveTurretBeam-style DPS model).
      this.hooks.damagePlayersInBeam?.(
        rec.id, rec.x, rec.y, toX, toY,
        MINING_BEAM_PLAYER_DPS * (MINING_BEAM_CADENCE_MS / 1000),
      );
    }
  }

  /** Phase 4 — haul buffered minerals from non-Capital structures toward a
   *  Capital with free storage, along the A* route (capped by throughput). */
  private processTransfer(nowMs: number, flashed: Array<[string, string, FlowMaterial]>): void {
    for (const rec of this.hooks.registry.all()) {
      if (rec.kind === 'capital' || !rec.isConstructed || rec.minerals <= 0) continue;
      const dest = this.findCapitalWithSpace(rec.id);
      if (!dest) continue;
      const capStorage = getStructureKind(dest.capital.kind).storageCapacity;
      const space = capStorage - dest.capital.minerals;
      if (space <= 0) continue;
      const move = Math.min(rec.minerals, CONNECTION_THROUGHPUT, space);
      if (move <= 0) continue;
      rec.minerals -= move;
      dest.capital.minerals += move;
      this.flashRoute(dest.route, nowMs, flashed, 'minerals');
    }
  }

  private findCapitalWithSpace(sourceId: string): { capital: StructureRecord; route: readonly string[] } | null {
    for (const rec of this.hooks.registry.all()) {
      if (rec.kind !== 'capital' || !rec.isConstructed) continue;
      if (rec.minerals >= getStructureKind(rec.kind).storageCapacity) continue;
      const route = this.grid.route(sourceId, rec.id);
      if (route) return { capital: rec, route };
    }
    return null;
  }

  /**
   * Estimate ms-to-completion for a blueprint at the steady delivery rate
   * (`CONSTRUCTION_PULSE_AMOUNT` per `pulseMs`, the real pulse), ASSUMING resources
   * are available — the doc's "the building time is independent of [the supply
   * pulse], assuming no shortage of resources." Returns `null` when there's
   * nothing to time (already built / zero-cost Capital) OR the build is STALLED
   * (no storage route with minerals) so the client freezes the bar + shows a
   * paused timer. Drives the smooth client build bar (issue 1) + the in-world
   * ETA countdown (issue 2). Computed in the 1 Hz slice rebuild, never the
   * 60 Hz tick — the division is free.
   */
  estimateBuildEtaMs(rec: StructureRecord): number | null {
    if (rec.isConstructed || rec.constructionCost <= 0) return null;
    // Mirrors processConstruction: a prepaid unpack (or a free build) needs no route.
    if (!buildCostsOnlyTime(rec) && !this.findStorageRoute(rec.id)) return null; // unreachable / dry → paused
    const remaining = Math.max(0, rec.constructionCost - rec.constructionProgress);
    // The REAL pulse period (a test room pulses faster than 1 s).
    const ratePerMs = CONSTRUCTION_PULSE_AMOUNT / this.pulseMs;
    return ratePerMs > 0 ? remaining / ratePerMs : null;
  }

  /** Why a paused build is paused: minerals owed on a dry bank, or no Capital route (`constructionStall.ts`). */
  buildStallReason(rec: StructureRecord): ReturnType<typeof buildStallReason> { return buildStallReason(rec, this.hooks.registry.all(), (a, b) => this.grid.route(a, deckTileFundingTarget(this.hooks.registry, b))); }

  /**
   * Phase-1 issue 6 — player-triggered "reconnect to the nearest structure(s)".
   * Re-runs the SAME obstacle-aware auto-connect the placement + 1 Hz reconnect
   * sweep use, so a stranded structure (its hub was removed, or it was placed
   * before its hub) re-wires to the nearest legal in-range hub(s). Additive
   * (never severs); `autoConnectStructure` dirties topology on success. Returns
   * false for an unknown id. When nothing new links, `lastReconnectRefusal`
   * says why (nothing in reach, the line blocked, the wrong partner, ...).
   */
  reconnect(id: string): boolean {
    this.lastReconnectRefusal = null;
    if (!this.hooks.registry.get(id)) return false;
    this.lastReconnectRefusal = reconnectWithNotice(this.hooks.registry, id, this.linkBox, this.hooks.getObstacles);
    return true;
  }

  /**
   * Phase-1 issue 6 — player-triggered "clear all connections" (chiefly for a
   * Connector). Severs every connection touching the structure; the registry
   * dirties topology. Returns false for an unknown id.
   */
  clearConnections(id: string): boolean {
    if (!this.hooks.registry.get(id)) return false;
    this.hooks.registry.disconnect(id);
    return true;
  }

  /**
   * Phase 4 WS-B4 — player-triggered "upgrade this structure": start a PAID
   * build phase that, on completion (handled in `processConstruction`),
   * increments the structure's level and applies the per-level stat grant.
   *
   * Validates: the structure exists, is fully BUILT (a half-built blueprint
   * can't be upgraded), is NOT deconstructing, and is below the level cap. A
   * structure already mid-upgrade (its `upgradeTargetLevel` is set) is rejected.
   * Owner-gating is the CALLER's responsibility (the room resolves owner before
   * calling this, like `reconnect`/`clearConnections`).
   *
   * The COST is `structureUpgradeCost(constructionCost, level)` (escalating per
   * level). The cost is NOT pre-charged here — it's drained DURING the build by
   * the construction pulse (the SAME machinery the initial build uses), so an
   * upgrade started against an empty bank simply waits until minerals arrive,
   * exactly like a fresh blueprint. We reset `constructionProgress` to 0 and set
   * `constructionCost` to the upgrade cost so the pulse fills toward it.
   *
   * Returns true if an upgrade build phase was started, false otherwise (unknown
   * / unbuilt / deconstructing / capped / already upgrading).
   */
  upgradeStructure(id: string): boolean {
    const rec = this.hooks.registry.get(id);
    if (!rec) return false;
    if (!rec.isConstructed || rec.isDeconstructing) return false;
    if (rec.upgradeTargetLevel !== undefined) return false; // already upgrading
    if (!canUpgradeStructure(rec.level)) return false; // at the cap
    const baseCost = getStructureKind(rec.kind).constructionCost;
    const cost = structureUpgradeCost(baseCost, rec.level);
    // P2e (plan soft-leaping-truffle v3) — level 3+ also costs goods (alloy,
    // components, machinery), taken up front from the owner's network storage,
    // all or nothing. Missing goods ⇒ the upgrade doesn't start.
    const bill = structureUpgradeGoods(baseCost, rec.level);
    let needsGoods = false;
    for (const g in bill) if ((bill as Record<string, number>)[g]! > 0) needsGoods = true;
    if (needsGoods && rec.free !== true && this.hooks.takeGoods && !this.hooks.takeGoods(rec, bill)) return false;
    // Review must-fix #2 (2026-06-20): the Capital's `constructionCost` is 0, so
    // its upgrade `cost` is 0 — a BALANCE oddity (a free capital upgrade,
    // contradicts D14 "costs resources"; recorded as a follow-up, NOT this fix).
    // It does NOT mean the build "completes on the first pulse": `process-
    // Construction` reaches the FUNDING gate (`findStorageRoute`) BEFORE the
    // `constructionProgress >= constructionCost` completion check, so the upgrade
    // only completes once the capital is routable as a funder. That funding is
    // exactly why a mid-upgrade Capital must stay funding-capable + grid-
    // traversable — see `findStorageRoute` + `structureToGridNode`. The upgrade
    // is gated on `canUpgradeStructure`, not a non-zero cost.
    rec.isConstructed = false;
    rec.constructionProgress = 0;
    rec.constructionCost = cost;
    rec.upgradeTargetLevel = rec.level + 1;
    // A node mid-upgrade is inert (the `isConstructed` gate in structureGridView
    // already projects 0 power for an unbuilt node), so the topology must rebuild
    // so the grid stops counting its power/relaying through it while it rebuilds.
    this.hooks.registry.topologyDirty = true;
    return true;
  }

  /** Find a Capital with minerals that can route to `targetId`.
   *
   *  Review must-fix #2 (2026-06-20, plan effervescent-umbrella): a Capital that
   *  is MID-UPGRADE (`upgradeTargetLevel !== undefined`) STILL counts as a funder.
   *  The Capital is the grid's ONLY mineral bank, and an Upgrade flips its
   *  `isConstructed` false to run a visible re-build (`upgradeStructure`). If the
   *  plain `!rec.isConstructed` exclusion stood, upgrading the Capital would brick
   *  the ENTIRE grid: `findStorageRoute` would return null for EVERY blueprint
   *  (including the capital itself), so `processConstruction` `continue`s before
   *  the completion check — the capital's own upgrade NEVER completes (permanent
   *  blueprint) AND every other structure's construction/upgrade/repair stalls for
   *  the duration. So a mid-upgrade Capital remains funding-capable; it is an
   *  already-operational bank being re-built, not a fresh blueprint. Its
   *  grid-traversability as a route SOURCE is preserved by the matching
   *  `structureToGridNode` projection (a mid-upgrade capital projects
   *  `isConstructed: true` so `Grid.route` accepts it as source + relay). */
  private findStorageRoute(targetId: string): { capital: StructureRecord; route: readonly string[] } | null {
    for (const rec of this.hooks.registry.all()) {
      if (rec.kind !== 'capital' || rec.minerals <= 0) continue;
      const fundingCapable = rec.isConstructed || rec.upgradeTargetLevel !== undefined;
      if (!fundingCapable) continue;
      const route = this.grid.route(rec.id, deckTileFundingTarget(this.hooks.registry, targetId)); // a road: via its plate's anchor
      if (route) return { capital: rec, route };
    }
    return null;
  }

  private flashRoute(route: readonly string[], nowMs: number, flashed: Array<[string, string, FlowMaterial]>, material: FlowMaterial, reversed = false): void {
    flashRouteConnections(route, nowMs, flashed, material, (a, b) => this.findConnection(a, b), reversed);
  }

  private findConnection(aId: string, bId: string): Connection | null {
    for (const c of this.hooks.registry.connectionsOf(aId)) {
      if (c.getOtherNode(aId) === bId) return c;
    }
    return null;
  }

  private processConstruction(nowMs: number, flashed: Array<[string, string, FlowMaterial]>): void {
    for (const bp of this.hooks.registry.all()) {
      if (bp.isConstructed || bp.isDeconstructing) continue;
      if (bp.constructionProgress >= bp.constructionCost) {
        // Fully paid, waiting for a ship to leave its space (below).
      } else if (buildCostsOnlyTime(bp)) {
        // Economy v2 W4b — unpacking a packed structure costs only time: it
        // builds at the normal rate with no minerals and needs no route.
        bp.constructionProgress += CONSTRUCTION_PULSE_AMOUNT;
      } else {
        const source = this.findStorageRoute(bp.id);
        if (!source) continue; // unreachable OR no minerals → pause
        const amount = Math.min(CONSTRUCTION_PULSE_AMOUNT, source.capital.minerals);
        if (amount <= 0) continue;
        source.capital.minerals -= amount;
        bp.constructionProgress += amount;
        this.flashRoute(source.route, nowMs, flashed, 'construction');
      }
      if (bp.constructionProgress >= bp.constructionCost) {
        bp.constructionProgress = bp.constructionCost;
        // Hologram pass-through: never turn solid around a ship; finish the
        // pulse the space is clear.
        if (!settleBlueprintBody(bp, this.hooks)) continue;
        bp.isConstructed = true;
        // Phase 4 WS-B4 — an UPGRADE build (upgradeTargetLevel set) increments
        // the level on completion + applies the per-level stat grant; a normal
        // (initial) build leaves the level untouched. The HP seed uses the
        // LEVELED effective max so a leveled structure builds up to its full
        // (boosted) hull. After an upgrade, restore `constructionCost` to the
        // kind's base so a SUBSEQUENT upgrade re-derives the next cost cleanly.
        if (bp.upgradeTargetLevel !== undefined) {
          bp.level = bp.upgradeTargetLevel;
          bp.upgradeTargetLevel = undefined;
          bp.constructionCost = getStructureKind(bp.kind).constructionCost;
        }
        this.hooks.setHealth(bp.id, effectiveStructureMaxHealth(getStructureKind(bp.kind).maxHealth, bp.level, bp.packedQuality));
        this.hooks.registry.topologyDirty = true; // it now relays
        this.hooks.onConstructed?.(bp.owner, bp.kind);
      }
    }
  }

  private processRepair(nowMs: number, flashed: Array<[string, string, FlowMaterial]>): void {
    for (const rec of this.hooks.registry.all()) {
      if (!rec.isConstructed || rec.isDeconstructing) continue;
      // The LEVELED + quality max (was the base max: a leveled or high-quality
      // structure could never be repaired back to full).
      const max = effectiveStructureMaxHealth(getStructureKind(rec.kind).maxHealth, rec.level, rec.packedQuality);
      const hp = this.hooks.getHealth(rec.id);
      // Campaign 4.3 (review A8) — repair in MEANINGFUL QUANTA. A structure
      // under sustained sub-quantum chip damage used to find `hp < max` + a
      // funded route EVERY 1 Hz pulse, so its repair route flashed forever
      // ("power lines STILL lit up constantly to defensive turrets"). The
      // deficit now accumulates silently until a whole quantum can land; the
      // route flashes on the quantum and reads idle between. Also covers the
      // float-dust case (hp a rounding-sliver below max never re-flashes).
      if (max - hp < REPAIR_MIN_HP_QUANTUM) continue;
      const source = this.findStorageRoute(rec.id);
      if (!source) continue;
      const spend = Math.min(REPAIR_PULSE_AMOUNT, source.capital.minerals);
      if (spend <= 0) continue;
      const hpGain = Math.min(max - hp, spend / REPAIR_COST_PER_HP);
      // A starved bank that can only afford sub-quantum dust waits for a
      // fuller one — no dust-heal, no flash (the WS-D stalled case, tightened
      // from `> 0` to the quantum).
      if (hpGain < REPAIR_MIN_HP_QUANTUM) continue;
      // The route is tagged 'repair' so the client tints it green (healing),
      // distinct from the orange mineral haul off the same Capital (WS-D #12).
      const actualSpend = hpGain * REPAIR_COST_PER_HP;
      source.capital.minerals -= actualSpend;
      this.hooks.setHealth(rec.id, hp + hpGain);
      this.flashRoute(source.route, nowMs, flashed, 'repair');
    }
  }

  private processDeconstruction(nowMs: number, flashed: Array<[string, string, FlowMaterial]>): void {
    // Snapshot the list — we may remove entries mid-iteration.
    const decon: StructureRecord[] = [];
    for (const rec of this.hooks.registry.all()) {
      if (rec.isDeconstructing) decon.push(rec);
    }
    for (const rec of decon) {
      const reclaim = Math.min(DECONSTRUCTION_RATE_KG, rec.constructionProgress);
      rec.constructionProgress -= reclaim;
      // Return reclaimed minerals to a connected Capital (capped by capacity).
      // Economy v2 W4b — a structure unpacked from a packed item never drew
      // minerals, so taking it down returns none (no credits→minerals mint).
      if (reclaim > 0 && rec.prepaid !== true && rec.free !== true) {
        const source = this.returnRoute(rec.id);
        if (source) {
          const cap = getStructureKind(source.capital.kind).storageCapacity;
          source.capital.minerals = Math.min(cap, source.capital.minerals + reclaim);
          this.flashRoute(source.route, nowMs, flashed, 'minerals', true); // flow structure → Capital
        }
      }
      if (rec.constructionProgress <= 0) {
        if (rec.prepaid === true && rec.free !== true) this.hooks.onRepack?.(rec); // a free (sandbox) one repacks into nothing
        this.hooks.despawn(rec.id);
        this.hooks.registry.remove(rec.id);
      }
    }
  }

  /** A route to ANY built Capital (regardless of its mineral level) for
   *  returning reclaimed minerals. */
  private returnRoute(targetId: string): { capital: StructureRecord; route: readonly string[] } | null {
    for (const rec of this.hooks.registry.all()) {
      if (rec.kind !== 'capital' || !rec.isConstructed) continue;
      const route = this.grid.route(rec.id, targetId);
      if (route) return { capital: rec, route };
    }
    return null;
  }
}
