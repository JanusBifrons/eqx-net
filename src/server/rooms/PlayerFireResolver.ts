/**
 * Per-player weapon-fire pipeline.
 *
 * Server-authoritative `fire` message handler. Mirrors the AI counterpart
 * (`AiFireResolver`) but adds:
 *   - zod parse + `clientShotId` plumbing
 *   - per-session cooldown ack (`hit_ack { rejected:true }`)
 *   - lag-comp rewind via `SnapshotRing.getPoseAt` (preferred) →
 *     `shipPoseCache` fallback
 *   - temporal-plausibility CLAMP (clampFireTick → effTick) — stale
 *     claims resolve against the OLDEST ring pose instead of being
 *     rejected (2026-05-19 fix; see capture `uf0o8g`)
 *   - 3-target sweep (other players + lingering hulls + swarm);
 *     earliest-entry wins
 *   - per-mount `laser_fired` broadcast PLUS the aggregate `hit_ack`
 *     for the closest mount-hit, with the WIRE id (`swarm-<entityId>`)
 *     so the client's prediction reconcile compares like-for-like
 *
 * Single-fire-path-per-side contract (Invariant #12). Composes
 * `clampFireTick` + `pickTarget`/`rotateMountToward` (via the mount
 * ticker that owns the angles map) + the pure ray helpers.
 *
 * Extracted from SectorRoom (commit 21 partial). The deps interface is
 * intentionally fat: handleFire is the densest collaboration point in
 * the server, and the seams document themselves.
 */

import { shipRayHit } from '../../core/combat/shipHitShape.js';
import { wreckRayHit } from '../../core/destruction/wreckHits.js';
import { isWeaponTransparent } from '../net/SwarmEntityRegistry.js';
import type { Client } from 'colyseus';
import type { Logger } from 'pino';
import {
  MissileWeaponDef,
  WeaponId,
  getWeapon,
  hitscanFalloffFrac,
} from '../../core/combat/WeaponCatalogue.js';
import {
  rayHitsSphere,
  rayHitsConvexPolygon,
} from '../../core/combat/Weapons.js';
import { shipShotMuzzle, navalTurret, navalBarrelOffset } from '../../core/combat/muzzle.js';
import { hasTurretFireControl, mountRangeFactor } from '../../core/combat/mountReach.js';
import { GLOBAL_SHIP_TUNING } from '../../shared-types/shipScale/lookup.js';
import { getWeaponObject } from '../../core/combat/weapons/index.js';
import type { WeaponFireContext, WeaponFireSink } from '../../core/combat/weapons/Weapon.js';
import { clampFireTick, NEVER_FIRED } from '../../core/combat/fireTemporal.js';
import { canAfford, spendEnergy, resolveSlotEnergyCost } from '../../core/combat/Energy.js';
import { FIRE_HOLD, type FireHoldCode } from '../../shared-types/fireHold.js';
import { FireHoldLedger } from './fireHoldLedger.js';
import { groupBearMask, type BearMaskOut } from './fireBearMask.js';
import { gateMountSalvo, spendFiredCharges, releaseFullCharges, type MountSalvoOut } from './mountSalvoGate.js';
import type { MountCharges } from './WeaponMountTicker.js';
import { deriveStatMultipliers } from '../../core/leveling/shipStats.js';
import {
  SLOT_X_OFF,
  SLOT_Y_OFF,
  SLOT_ANGLE_OFF,
  slotBase,
} from '../../shared-types/sabLayout.js';
import {
  FireMessageSchema,
  type HitAckMessage,
  type LaserFiredEvent,
} from '../../shared-types/messages.js';
import {
  getShipKind,
  type ShipKind,
  type WeaponMount,
} from '../../shared-types/shipKinds.js';
import type { Vec2 } from '../../core/swarm/asteroidShape.js';
import type { ShipPhysicsState } from '../../core/physics/World.js';
import type { ShipState } from './schema/SectorState.js';
import type { WeaponId as _WeaponId } from '../../core/combat/WeaponCatalogue.js';
import { allPointDefence, isOrdnanceOnlyWeapon } from '../../core/combat/pointDefence.js';

const LAG_COMP_WINDOW = 12;

/** Subset of SwarmEntityRecord PlayerFireResolver iterates for hits. */
export interface SwarmHitTarget {
  id: string;
  slot: number;
  kind: number;
  entityId: number;
  radius: number;
  vertices?: ReadonlyArray<Vec2> | undefined;
  /** Structures (phase V): footprint half extents (nearest quarter). */
  halfW?: number; halfH?: number;
  /** Structures: weapon-hit parts, kind frame (see SwarmEntityRecord.hitParts). */
  hitParts?: ReadonlyArray<ReadonlyArray<Vec2>>;
  hitBound?: number;
  /** Capital wreck pieces (kind 4): convex parts, body-local. */
  wreckParts?: ReadonlyArray<ReadonlyArray<Vec2>>;
  /** Drone ship kind (its hit shape, `shipHitShape.ts`). */
  shipKind?: string;
  /** A drone's shield is down: hit on its hull, not its bubble. */
  shieldDown?: boolean;
}

export interface SwarmHitSource {
  get(id: string): { entityId: number } | null | undefined;
  all(): Iterable<SwarmHitTarget>;
}

/** Cached per-tick player pose. */
export interface PlayerPose {
  x: number;
  y: number;
  angle: number;
}

/** Narrow snapshot-ring view for lag-comp rewind. */
export interface SnapshotRingReader {
  getPoseAt(entityId: string, tick: number): { x: number; y: number; vx: number; vy: number; angle: number } | null | undefined;
}

export interface PlayerFireResolverDeps {
  /** SAB Float32 view — swarm pose source. */
  sabF32: Float32Array;
  /** Current server tick (lag-comp window + log lines). */
  serverTick: () => number;
  /** Session → playerId binding. */
  sessionToPlayer: Map<string, string>;
  /** Resolves the active ShipState for a playerId. */
  getActiveShip: (playerId: string) => ShipState | undefined;
  /** Per-shooter cooldown ledger. */
  lastFireClientTick: Map<string, number>;
  /** Fire control (universal): may this pilot's group fire now? A group fires
   *  only at a LOCKED target. The room always supplies it; absent only in
   *  resolver unit harnesses that test geometry, not the gate. */
  fireAllowed?: (playerId: string, slotId: string | undefined) => boolean;
  /** Fire control: may this mount's barrel (world origin + world angle) fire at
   *  its group's lock target? `FIRE_HOLD.firing` when it may, else why not. A
   *  turret parked at its arc limit never may, so it never fires out of its arc
   *  (`size`: the mount's, mining reach; a beam or slug also holds on a blocked line, mount `mountIdx`). Absent only in resolver unit harnesses. */
  mountFireHold?: (playerId: string, mountId: string, mountIdx: number, ox: number, oy: number, angle: number, weaponId: WeaponId, size: WeaponMount['size']) => FireHoldCode;
  /** RTS Part B: the AI pilot's line of fire for a `fireHull` shot only (the
   *  room's one `LineOfFireGate`): true holds this barrel's `weaponId`
   *  shot (mount size `size`), from its muzzle (fx, fy) along unit (dx, dy),
   *  fired from a hull moving at (svx, svy), because a friendly body is (or
   *  will be) on its line. A pilot's own fire is never gated. */
  hullLineBlocked?: (
    shipInstanceId: string, fx: number, fy: number, dx: number, dy: number,
    weaponId: WeaponId, svx: number, svy: number, size: WeaponMount['size'],
  ) => boolean;
  /** Tractor fire: renew `mount`'s lease on its group lock (as the AI's). */
  fireTractor?: (playerId: string, mount: WeaponMount) => void;
  /** Body id of the target `mountId`'s group has LOCKED (null = none): a
   *  missile the mount launches homes on it (lock-to-fire #19). */
  missileLockTarget?: (playerId: string, mountId: string) => string | null;
  /** THE charge store (`WeaponMountTicker.charges`) + testMode cap: a charge weapon winds up first (`mountSalvoGate.ts`). */
  mountCharges?: MountCharges;
  chargeTicksCap?: () => number | undefined;
  /** Lag-comp pose ring. */
  snapshotRing: SnapshotRingReader;
  /** Per-tick cached player poses (fallback when ring misses). */
  shipPoseCache: Map<string, ShipPhysicsState>;
  /** Iterable of `[playerId, _]` for other-player hit search. */
  playerToSlot: Iterable<[string, number]>;
  /** Phase 6b lingering hulls — `shipInstanceId` → slot. */
  lingeringSlots: Map<string, number>;
  /** Phase 6b lingering pose mirror (no lag-comp; slow-drifting). */
  lingeringPoseCache: Map<string, ShipPhysicsState>;
  /** A lingering hull's ship state, so a beam tests it with the same per-kind
   *  shield/hull shape as an active ship (`playerHitscanDist`). Absent /
   *  undefined ⇒ the fighter-sized `hitRadius` circle (unit harnesses). */
  lingeringShip?: (shipInstanceId: string) => ShipState | undefined;
  /** Swarm registry (sphere / convex-hull hit candidates). */
  swarmRegistry: SwarmHitSource;
  /** Per-player slewed mount angles. */
  playerMountAngles: Map<string, Float32Array>;
  /** Resolves the active-slot mount list for a kind. */
  resolveSlotMounts: (kind: ShipKind, slotId?: string) => ReadonlyArray<WeaponMount>;
  /** WS-B3 — the firing ship's FULL per-instance mount list `[...kind.mounts,
   *  ...activated latent]` — the `playerMountAngles` index space (so the fire
   *  ray reads the SAME slewed angle the ticker wrote). Reads `ship.mounts`. */
  resolveInstanceMounts: (ship: ShipState) => ReadonlyArray<WeaponMount>;
  /** WS-B3 — the firing ship's FIRING mount set `[...active-slot for slotId,
   *  ...activated latent]`. Only these mounts spawn a shot; every other instance
   *  mount is in the angle array but does not fire. Reads `ship.mounts` + slotId. */
  resolveInstanceFireMounts: (ship: ShipState, slotId?: string) => ReadonlyArray<WeaponMount>;
  /** Pure mount world-origin helper. */
  mountWorldOrigin: (
    shipX: number, shipY: number, shipAngle: number, mount: WeaponMount,
  ) => { x: number; y: number };
  /** Shield-aware ray-vs-ship test; `halfWidth`: a wide beam's (absent ⇒ thin). */
  playerHitscanDist: (
    ship: ShipState,
    fromX: number, fromY: number, dirX: number, dirY: number, maxDist: number,
    cx: number, cy: number, angle: number, halfWidth?: number,
  ) => number | null;
  /** Spawn a server-side projectile (delegates to ProjectilePipeline). */
  spawnServerProjectile: (
    ownerId: string,
    x: number, y: number, vx: number, vy: number,
    damage: number, radius: number, maxTicks: number,
    weaponId: WeaponId,
  ) => void;
  /** Spawn a server-side missile (delegates to MissileSimulation). Returns
   *  the assigned missileId on success or `null` on pool overflow. */
  spawnServerMissile: (
    ownerId: string,
    spawnX: number, spawnY: number,
    dirX: number, dirY: number,
    def: MissileWeaponDef,
    /** The firing group's locked target (body id); the missile homes on it.
     *  null / absent ⇒ the nearest-hostile pick (MissileSimulation.spawn). */
    lockTargetId?: string | null,
  ) => number | null;
  /** Damage sink — invoked on a confirmed hit. (dirX, dirY) is the beam's
   *  direction: a capital wreck piece it hits is knocked along it. `weaponId`
   *  is the firing weapon (kept with the hull's last hit). */
  applyDamage: (
    targetId: string,
    shooterId: string,
    damage: number,
    hitX?: number,
    hitY?: number,
    dirX?: number,
    dirY?: number,
    weaponId?: WeaponId,
  ) => void;
  /** Shield-fence plan — if an ACTIVE shield wall lies along the beam within
   *  `maxDist`, absorb the shot (apply the wall's grid-power damage model) and
   *  return the crossing distance; else null. Absent ⇒ no walls (byte-identical). */
  blockBeamAtWall?: (
    fromX: number, fromY: number, dirX: number, dirY: number, maxDist: number, damage: number,
  ) => number | null;
  /** Broadcast a laser_fired event to every client. */
  broadcast: (type: 'laser_fired', msg: LaserFiredEvent) => void;
  /** Diagnostic log sink. */
  serverLogEvent: (tag: string, data: Record<string, unknown>) => void;
  /** Pino logger for the 1% sample line. */
  logger: Logger;
  /** Per-connection malformed-packet counter + sampled warn (campaign 1.3 —
   *  fire is an unbounded message-rate channel, so it must not warn per packet). */
  malformed: { record(sessionId: string, messageType: string): void };
}

export class PlayerFireResolver implements WeaponFireSink {
  constructor(private readonly deps: PlayerFireResolverDeps) {}

  /** Reused per-mount fire geometry (the resolver IS the WeaponFireSink — see
   *  `src/core/combat/weapons/`). Mutated per mount; no per-fire allocation. */
  private readonly _fireCtx: WeaponFireContext = {
    fromX: 0, fromY: 0, dirX: 0, dirY: 0, shooterVx: 0, shooterVy: 0, mountId: '', rangeMul: 1,
  };
  // Per-fire-event sink state — set in resolve() before the salvo, read by the
  // sink methods. resolve() is synchronous + single-threaded, so race-free.
  /** Per-(shooter, weapon group) fire tick. Groups fire independently, so
   *  each keeps its own cooldown (exp/fire-control P0). The per-shooter
   *  scalar `lastFireClientTick` still records the latest fire of ANY group
   *  (it is what persistence / transit restore carry); an empty group map
   *  falls back to it, so a restored ship can't skip its cooldown. */
  private readonly _lastFireByGroup = new Map<string, Map<string, number>>();
  /** Per-(shooter, mount) fire tick: capital turrets reload one by one. */
  private readonly _lastFireByMount = new Map<string, Map<string, number>>();
  /** The fire gate's last answer per (shooter, group): fired or why not. */
  readonly fireHolds = new FireHoldLedger();
  private readonly _bear: BearMaskOut = { near: FIRE_HOLD.firing };
  /** Quad AA: which barrel of each mount fires next (per shooter). */
  private readonly aaBarrel = new Map<string, Uint8Array>();
  private _shooterId = '';
  private _effTick = 0;
  /** The pilot's client for this fire's `hit_ack`; null for a wingman shot. */
  private _ackClient: Client | null = null;
  /** True inside `fireHull`: the shooter pose is live, never the ring's. */
  private _hullShot = false;
  private _releasing = false; // inside `releaseCharges`: full charges only, live pose
  private readonly _salvo: MountSalvoOut = { bearMask: 0, bearing: 0, fired: 0, charging: 0, ready: 0, chargeReady: 0 };
  private _ackShotId = '';
  /** The weapon of the barrel now resolving (set per mount before
   *  `resolveFire`), so a beam hit tells applyDamage what landed it. */
  private _weaponId: WeaponId | undefined = undefined;
  private _mount: WeaponMount | null = null; // the mount now resolving
  // Review must-fix #1 — the shooter's per-instance outgoing-DAMAGE multiplier
  // (`mul.damage`, derived from ship.statAlloc), set once per resolve() and
  // applied to every barrel's damage in the sink methods. ONLY player ships
  // level, so this lives in the PLAYER resolver — drone (AiFireResolver) and
  // structure/turret damage are untouched. 1 = un-upgraded (byte-identical).
  private _damageMul = 1;
  private _bestHitId: string | null = null;
  private _bestHitDist = Infinity;
  private _bestHitDamage = 0;
  private _bestHitWireId: string | undefined = undefined;

  /**
   * Handle a player's `fire` message. Drops silently on malformed
   * input (zod parse fail), missing shooter, dead shooter, or zero
   * mounts. Sends a `hit_ack { rejected:true }` on cooldown rejection
   * AND on every successful fire (hit:true with the closest mount-hit
   * OR hit:false when every mount missed; projectile fires always ack
   * hit:false — their resolution rides the snapshot's projectiles[]
   * slice).
   */
  resolve(client: Client, raw: unknown): void {
    const d = this.deps;
    const parsed = FireMessageSchema.safeParse(raw);
    if (!parsed.success) {
      d.malformed.record(client.sessionId, 'fire');
      return;
    }
    const { tick, clientShotId, weapon, dirAngle, slotId } = parsed.data;

    const shooterId = d.sessionToPlayer.get(client.sessionId);
    if (!shooterId) return;

    const ship = d.getActiveShip(shooterId);
    if (!ship || !ship.alive) return;

    // Temporal CLAMP (LESSONS 2026-05-19 fix). Stale claims resolve
    // against the oldest ring pose instead of being hard-rejected.
    const serverTick = d.serverTick();
    const effTick = clampFireTick(tick, serverTick, LAG_COMP_WINDOW);
    this._ackClient = client;
    this._ackShotId = clientShotId;
    this.fireCore(shooterId, ship, slotId, tick, effTick, serverTick, dirAngle, weapon);
    this._ackClient = null;
  }

  /**
   * RTS slice 5 — a WINGMAN pulls the trigger of weapon group `slotId` on the
   * AI-flown (lingering) hull `shipInstanceId`, now. The SAME pipeline as a
   * pilot's `fire` message (lock gate, mount bearing, cooldown, energy, damage
   * upgrade, per-mount broadcast), minus the wire parts: no parse, no lag-comp
   * rewind (the claim tick IS the server tick), no `hit_ack`. Owner rule: a
   * wingman has exactly the powers a pilot in that ship has. Returns true when
   * at least one mount fired.
   */
  fireHull(shipInstanceId: string, ship: ShipState, slotId: string | undefined): boolean {
    if (!ship.alive) return false;
    const t = this.deps.serverTick();
    this._ackClient = null;
    this._hullShot = true;
    try {
      return this.fireCore(shipInstanceId, ship, slotId, t, t, t, 0, 'hull');
    } finally {
      this._hullShot = false;
    }
  }

  /** Fire every pilot / AI-flown hull's full charge whose gun bears (room, each tick). */
  releaseCharges(): void { releaseFullCharges(this.deps, this._fireRelease); }
  private readonly _fireRelease = (id: string, ship: ShipState, slotId: string, hull: boolean): void => {
    const t = this.deps.serverTick();
    this._ackClient = null; this._releasing = true; this._hullShot = hull;
    try { this.fireCore(id, ship, slotId, t, t, t, 0, 'release'); } finally { this._releasing = false; this._hullShot = false; }
  };
  /** The shooter's live pose: an active pilot (playerId key) or a lingering hull. */
  private livePose(shooterId: string): ShipPhysicsState | undefined {
    return this.deps.shipPoseCache.get(shooterId) ?? this.deps.lingeringPoseCache.get(shooterId);
  }

  /** `hit_ack` to the pilot's client; a wingman shot (no client) sends none. */
  private sendAck(hit: boolean, rejected: boolean): void {
    const client = this._ackClient;
    if (client === null) return;
    const ack: HitAckMessage = rejected
      ? { type: 'hit_ack', clientShotId: this._ackShotId, hit: false, rejected: true }
      : hit
        ? { type: 'hit_ack', clientShotId: this._ackShotId, hit: true, targetId: this._bestHitWireId, damage: this._bestHitDamage }
        : { type: 'hit_ack', clientShotId: this._ackShotId, hit: false };
    client.send('hit_ack', ack);
  }

  /** A gate refused group `groupKey`: record why, reject, spend nothing. */
  private hold(shooterId: string, groupKey: string, code: FireHoldCode, tick: number, readyTick = 0): false {
    this.fireHolds.record(shooterId, groupKey, code, tick, readyTick);
    this.sendAck(false, true);
    return false;
  }

  private fireCore(
    shooterId: string,
    ship: ShipState,
    slotId: string | undefined,
    tick: number,
    effTick: number,
    serverTick: number,
    dirAngle: number,
    weapon: string,
  ): boolean {
    const d = this.deps;

    // Resolve the active slot's mounts up-front. Weapons/energy/AI overhaul
    // (2026-06-01 §1): the server fires each mount's BOUND weapon
    // (`mount.weaponId`) and STOPS TRUSTING the client's claimed `weapon`
    // field (kept on the wire for back-compat but ignored for selection).
    const shipKind = getShipKind(ship.kind);
    // WS-B3 — the FIRING set is the active slot's mounts PLUS every activated
    // latent mount; un-upgraded ⇒ exactly the active slot (byte-identical).
    const slotMounts = d.resolveInstanceFireMounts(ship, slotId);
    const groupKey = slotId ?? '';
    if (slotMounts.length === 0) {
      this.fireHolds.record(shooterId, groupKey, FIRE_HOLD.noGuns, serverTick);
      return false;
    }

    // Slot-level cooldown gate. The slot fires as ONE synchronised trigger,
    // so the whole trigger is rejected unless the slot is off cooldown — the
    // slot cooldown is the MAX over its mounts' weapons (so parallel lasers
    // never desync, and a mixed slot can't fire its fast barrel while its
    // slow barrel is still cooling). For today's single-slot ships the
    // per-shooter scalar `lastFireClientTick` IS the slot-fire tick (with one
    // slot there is no slot-switching exploit); when multi-slot ships ship,
    // track fire time per-(shooter, slotId).
    let slotCooldown = 0;
    for (let i = 0; i < slotMounts.length; i++) {
      const c = getWeapon(slotMounts[i]!.weaponId).cooldownTicks;
      if (c > slotCooldown) slotCooldown = c;
    }
    // No lock for this group: refuse without spending its cooldown.
    if (d.fireAllowed && !d.fireAllowed(shooterId, slotId)) return this.hold(shooterId, groupKey, FIRE_HOLD.noLock, serverTick);
    // A point-defence group shoots missiles only, never at a group lock (ordnance 1b).
    if (allPointDefence(slotMounts)) return this.hold(shooterId, groupKey, FIRE_HOLD.noLock, serverTick);
    // Fire control: only mounts aimed at their lock fire. None ⇒ refuse, and
    // spend neither cooldown nor energy (the turret is still slewing, or the
    // target is outside every mount's arc).
    let bearMask = -1;
    if (d.fireAllowed && d.mountFireHold) {
      bearMask = groupBearMask(d, d.mountFireHold, shooterId, ship, shipKind, slotMounts, this.livePose(shooterId), this._hullShot, this._bear);
      if (bearMask === 0) return this.hold(shooterId, groupKey, this._bear.near, serverTick);
    }
    // Capital turrets fire independently (PR 1d slice 4): each mount on its
    // OWN weapon reload, as soon as it bears on its target, instead of the
    // whole group waiting out one group cooldown. A multi-barrel turret is
    // still one mount, so its barrels still fire together.
    const perMount = bearMask !== -1 && hasTurretFireControl(shipKind);
    let groupTicks = this._lastFireByGroup.get(shooterId);
    let mountTicks = this._lastFireByMount.get(shooterId);
    // The scalar is deleted on leave/death/transit — drop the stale maps.
    if (!d.lastFireClientTick.has(shooterId)) {
      groupTicks?.clear();
      mountTicks?.clear();
      this.aaBarrel.delete(shooterId);
    }
    let slotEnergyCost = resolveSlotEnergyCost(shipKind, slotId);
    if (perMount) {
      // An empty mount map (a restored ship) falls back to the per-shooter
      // tick, so a restored ship can't skip its reload.
      const fallback = mountTicks && mountTicks.size > 0 ? NEVER_FIRED : (d.lastFireClientTick.get(shooterId) ?? NEVER_FIRED);
      // Reload per mount; a charge weapon winds up first (`mountSalvoGate.ts`).
      const g = this._salvo;
      bearMask = gateMountSalvo(slotMounts, d.resolveInstanceMounts(ship), bearMask, tick, serverTick, mountTicks, fallback, d.mountCharges, shooterId, d.chargeTicksCap?.(), this._releasing, g);
      if (g.fired === 0 && g.charging > 0) return this.hold(shooterId, groupKey, FIRE_HOLD.charging, serverTick, g.chargeReady);
      if (g.bearing === 0 || g.fired === 0) return this.hold(shooterId, groupKey, FIRE_HOLD.reloading, serverTick, serverTick + g.ready - tick);
      // A partial salvo pays its share of the group's energy cost.
      slotEnergyCost = (slotEnergyCost * g.fired) / Math.min(slotMounts.length, 31);
    } else {
      const lastFireCt = groupTicks && groupTicks.size > 0
        ? (groupTicks.get(groupKey) ?? NEVER_FIRED)
        : (d.lastFireClientTick.get(shooterId) ?? NEVER_FIRED);
      if (tick - lastFireCt < slotCooldown) return this.hold(shooterId, groupKey, FIRE_HOLD.reloading, serverTick, serverTick + lastFireCt + slotCooldown - tick);
    }

    // Energy gate (weapons/energy/AI overhaul §3.1). The slot trigger drains
    // its cost ONCE (not per mount). Reject — WITHOUT consuming the cooldown,
    // so a depleted ship keeps trying and fires the instant it can afford —
    // when the pool is short. Drain atomically on a successful gate.
    if (!canAfford(ship.energy, slotEnergyCost)) return this.hold(shooterId, groupKey, FIRE_HOLD.noEnergy, serverTick);
    this.fireHolds.record(shooterId, groupKey, FIRE_HOLD.firing, serverTick);
    if (!groupTicks) {
      groupTicks = new Map(); // once per shooter, not per fire
      this._lastFireByGroup.set(shooterId, groupTicks);
    }
    groupTicks.set(groupKey, tick);
    if (perMount) {
      if (!mountTicks) {
        mountTicks = new Map(); // once per shooter
        this._lastFireByMount.set(shooterId, mountTicks);
      }
      for (let mIdx = 0; mIdx < slotMounts.length && mIdx < 31; mIdx++) {
        if ((bearMask & (1 << mIdx)) !== 0) mountTicks.set(slotMounts[mIdx]!.id, tick);
      }
      spendFiredCharges(slotMounts, d.resolveInstanceMounts(ship), bearMask, d.mountCharges, shooterId);
    }
    d.lastFireClientTick.set(shooterId, tick);
    ship.energy = spendEnergy(ship.energy, slotEnergyCost);

    // Lag-comp rewind → fallback → angle anchor.
    // A wingman (`fireHull`) fires from its LIVE pose: no claim, no rewind.
    // The ring is keyed by id, and a hull id it once saw (a fleet hull spawned
    // through a player slot) reads back an unwritten (0, 0, angle 0) entry, so
    // every bolt left the world origin heading north (RTS take 2026-11-14:
    // 2 hits on the robots, 29 on the wingmen near the origin).
    const rewoundShooter = this._hullShot || this._releasing ? null : d.snapshotRing.getPoseAt(shooterId, effTick);
    const fallbackShooter = this.livePose(shooterId);
    const sx = rewoundShooter?.x ?? fallbackShooter?.x;
    const sy = rewoundShooter?.y ?? fallbackShooter?.y;
    if (sx === undefined || sy === undefined) return false;
    const shooterVx = rewoundShooter?.vx ?? fallbackShooter?.vx ?? 0;
    const shooterVy = rewoundShooter?.vy ?? fallbackShooter?.vy ?? 0;
    const shipAngleAtFireTick = rewoundShooter?.angle ?? fallbackShooter?.angle ?? dirAngle;

    // Reset the per-fire-event sink accumulator (the resolver IS the sink).
    this._shooterId = shooterId;
    this._effTick = effTick;
    // Outgoing-damage upgrade multiplier for THIS shooter (review must-fix #1).
    // deriveStatMultipliers allocates one small literal — fire is a LOW-
    // frequency discrete event (cooldown-gated), not a per-tick hot loop, so
    // invariant #14's hot-loop ban does not bite.
    this._damageMul = deriveStatMultipliers(ship.statAlloc).damage;
    this._bestHitId = null;
    this._bestHitDist = Infinity;
    this._bestHitDamage = 0;
    this._bestHitWireId = undefined;

    const playerAngles = d.playerMountAngles.get(shooterId);
    // WS-B3 — the slewed angle array is indexed by the FULL per-instance mount
    // list `[...kind.mounts, ...activated]` (what the mount ticker writes), NOT
    // the firing-set order. Resolve each firing mount's angle by its index in
    // that list so an activated latent mount reads ITS slewed angle (not a base
    // mount's). For un-upgraded single-slot ships the firing set == the instance
    // list, so this is byte-identical to the pre-WS-B3 `playerAngles[mIdx]`.
    const instanceMounts = d.resolveInstanceMounts(ship);
    const ctx = this._fireCtx;
    for (let mIdx = 0; mIdx < slotMounts.length; mIdx++) {
      if (mIdx < 31 && (bearMask & (1 << mIdx)) === 0) continue; // not on its lock
      const mount = slotMounts[mIdx]!;
      if (isOrdnanceOnlyWeapon(mount.weaponId)) continue; // point defence: missiles only
      // Each barrel fires its own catalogue weapon (data-driven loadout).
      const weaponId: WeaponId = mount.weaponId;
      this._weaponId = weaponId;
      this._mount = mount;
      const mountWorld = d.mountWorldOrigin(sx, sy, shipAngleAtFireTick, mount);
      // Find this firing mount's slot in the full instance angle array by id.
      let angleIdx = mIdx;
      for (let k = 0; k < instanceMounts.length; k++) {
        if (instanceMounts[k]!.id === mount.id) { angleIdx = k; break; }
      }
      const currentMountAngle = playerAngles?.[angleIdx] ?? 0;
      const mountFireAngle = shipAngleAtFireTick + mount.baseAngle + currentMountAngle;
      const ndx = -Math.sin(mountFireAngle);
      const ndy = Math.cos(mountFireAngle);
      // The shot leaves the barrel tip: a turning turret's own length, else
      // (chin guns) the shared clearance. Same function the client uses (#15).
      const muzzleD = shipShotMuzzle(shipKind, mount);
      const rayFromX = mountWorld.x + ndx * muzzleD;
      const rayFromY = mountWorld.y + ndy * muzzleD;

      d.serverLogEvent('fire_received', {
        shooterId,
        mountId: mount.id,
        clientTick: tick,
        serverTick,
        tickDelta: serverTick - tick,
        effTick,
        claimedWeapon: weapon,
        firedWeapon: weaponId,
        rewoundFromRing: rewoundShooter != null,
        shooter: { x: parseFloat(sx.toFixed(3)), y: parseFloat(sy.toFixed(3)) },
        ray: {
          fromX: parseFloat(rayFromX.toFixed(3)),
          fromY: parseFloat(rayFromY.toFixed(3)),
          dirX: parseFloat(ndx.toFixed(4)),
          dirY: parseFloat(ndy.toFixed(4)),
        },
      });

      // Per-mode fire dispatch: one virtual call (GEP B3); the weapon calls
      // back the matching sink method below (hitscan / spawnProjectile / spawnMissile).
      ctx.rangeMul = mountRangeFactor(mount.weaponId, mount.size); // a mining tool's sized beam
      ctx.fromX = rayFromX;
      ctx.fromY = rayFromY;
      ctx.dirX = ndx;
      ctx.dirY = ndy;
      ctx.shooterVx = shooterVx;
      ctx.shooterVy = shooterVy;
      ctx.mountId = mount.id;
      // A naval turret fires every barrel, each from its own drawn tip, like
      // an NPC's (`AiFireResolver.fireMount`, shared offsets in
      // core/combat/muzzle.ts). It fired one shell per mount from the
      // centreline (owner 2026-11-12: "isn't firing 9 shells?").
      const naval = navalTurret(shipKind, mount);
      if (naval === null || naval.barrels <= 1) {
        getWeaponObject(weaponId).resolveFire(ctx, this);
        continue;
      }
      const rightX = ndy, rightY = -ndx;
      if (mount.size === 'AA') {
        // Quad AA: the barrels fire in turn, one per trigger (a stream).
        let cyc = this.aaBarrel.get(shooterId);
        if (cyc === undefined || cyc.length < slotMounts.length) { cyc = new Uint8Array(slotMounts.length); this.aaBarrel.set(shooterId, cyc); }
        const k = cyc[mIdx]! % naval.barrels;
        cyc[mIdx] = k + 1;
        const off = navalBarrelOffset(naval, k);
        ctx.fromX = rayFromX + rightX * off;
        ctx.fromY = rayFromY + rightY * off;
        getWeaponObject(weaponId).resolveFire(ctx, this);
        continue;
      }
      for (let k = 0; k < naval.barrels; k++) {
        const off = navalBarrelOffset(naval, k);
        ctx.fromX = rayFromX + rightX * off;
        ctx.fromY = rayFromY + rightY * off;
        getWeaponObject(weaponId).resolveFire(ctx, this);
      }
    }

    // Aggregate hit_ack (from the sink's best-hit accumulator).
    this.sendAck(this._bestHitId !== null, false);
    return true;
  }

  // ─── WeaponFireSink — the per-mode server bodies, dispatched by the weapon
  //     flyweight; relocated VERBATIM from the former mode if-tree (GEP B3). ───

  /** Beam: the 4-pass lag-comp candidate sweep + applyDamage + laser_fired,
   *  updating the best-hit accumulator for the aggregate hit_ack. `hw`: a wide
   *  beam's half-width (the heavy beam hits by its width, owner 2026-11-15). */
  hitscan(ctx: WeaponFireContext, range: number, damage: number, falloffMinDamageFrac?: number, maxRange?: number, hw = 0): void {
    const d = this.deps;
    // P3.13 — `range` is the OPTIMAL (full-damage) range; the ray reaches
    // `maxRange` (≥ range) and damage falls off reverse-square BEYOND optimal.
    const rayRange = maxRange ?? range;
    const rayFromX = ctx.fromX;
    const rayFromY = ctx.fromY;
    const ndx = ctx.dirX;
    const ndy = ctx.dirY;
    const effTick = this._effTick;
    const shooterId = this._shooterId;
    let mountHitId: string | null = null;
    let mountHitDist = Infinity;
    let mountHitIsObstacle = false;

    // 1. Other player ships (lag-comp via snapshot ring).
    for (const [targetId] of d.playerToSlot) {
      if (targetId === shooterId) continue;
      const targetShip = d.getActiveShip(targetId);
      if (!targetShip || !targetShip.alive) continue;
      const rewound = d.snapshotRing.getPoseAt(targetId, effTick);
      const fallback = d.shipPoseCache.get(targetId);
      const cx = rewound?.x ?? fallback?.x;
      const cy = rewound?.y ?? fallback?.y;
      if (cx === undefined || cy === undefined) continue;
      const dist = d.playerHitscanDist(targetShip, rayFromX, rayFromY, ndx, ndy, rayRange, cx, cy, rewound?.angle ?? fallback?.angle ?? 0, hw);
      if (dist !== null && dist < mountHitDist) {
        mountHitDist = dist;
        mountHitId = targetId;
        mountHitIsObstacle = false;
      }
    }

    // 2. Lingering hulls (live pose; no ring rewind).
    for (const [shipInstanceId] of d.lingeringSlots) {
      if (shipInstanceId === shooterId) continue; // a wingman never hits its own hull
      const lingeringPose = d.lingeringPoseCache.get(shipInstanceId);
      if (!lingeringPose) continue;
      // A parked hull is the same ship it was when flown: its own size (#18),
      // not a fighter-sized circle (a beam 60 u off a parked capital's centre
      // went straight through it).
      const lship = d.lingeringShip?.(shipInstanceId);
      const dist = lship !== undefined
        ? d.playerHitscanDist(lship, rayFromX, rayFromY, ndx, ndy, rayRange, lingeringPose.x, lingeringPose.y, lingeringPose.angle, hw)
        : rayHitsSphere(rayFromX, rayFromY, ndx, ndy, rayRange, lingeringPose.x, lingeringPose.y, GLOBAL_SHIP_TUNING.hitRadius + hw);
      if (dist !== null && dist < mountHitDist) {
        mountHitDist = dist;
        mountHitId = shipInstanceId;
        mountHitIsObstacle = false;
      }
    }

    // 3. Swarm (drones + asteroids).
    for (const rec of d.swarmRegistry.all()) {
      if (isWeaponTransparent(rec)) continue; // no weapon touches a cargo pod or a road (owner 2026-11-17; #15: displayPoseHitscan)
      const rewound = d.snapshotRing.getPoseAt(rec.id, effTick);
      const b = slotBase(rec.slot);
      const cx = rewound?.x ?? d.sabF32[b + SLOT_X_OFF]!;
      const cy = rewound?.y ?? d.sabF32[b + SLOT_Y_OFF]!;
      const ca = rewound?.angle ?? d.sabF32[b + SLOT_ANGLE_OFF]!;
      let dist: number | null;
      if (rec.kind === 4 || rec.wreckParts !== undefined) { // a wreck piece (S2a) or cut-field rock (C1b): its convex parts
        dist = wreckRayHit(rec.wreckParts, rec.radius, rayFromX, rayFromY, ndx, ndy, rayRange, cx, cy, ca, hw);
      } else if (rec.kind === 0 && rec.vertices) {
        dist = rayHitsConvexPolygon(rayFromX, rayFromY, ndx, ndy, rayRange, cx, cy, ca, rec.vertices, hw);
      } else if (rec.hitParts !== undefined) { // structures: their turned parts
        dist = wreckRayHit(rec.hitParts, rec.hitBound ?? rec.radius, rayFromX, rayFromY, ndx, ndy, rayRange, cx, cy, ca, hw);
      } else if (rec.kind === 1 && rec.shipKind) {
        // A ship: the same shape as if a player flew it (`shipHitShape.ts`,
        // owner's rule 2026-11-13; the room's `playerHitscanDist` twin).
        dist = shipRayHit(rec.shipKind, !rec.shieldDown, rayFromX, rayFromY, ndx, ndy, rayRange, cx, cy, ca, hw);
      } else {
        dist = rayHitsSphere(rayFromX, rayFromY, ndx, ndy, rayRange, cx, cy, rec.radius + hw);
      }
      if (dist !== null && dist < mountHitDist) {
        mountHitDist = dist;
        mountHitId = rec.id;
        mountHitIsObstacle = true;
      }
    }

    // Resolve wire target id (swarm hits → `swarm-${entityId}`).
    let wireTargetId: string | undefined = mountHitId ?? undefined;
    if (mountHitId && mountHitIsObstacle) {
      const rec = d.swarmRegistry.get(mountHitId);
      if (rec) wireTargetId = `swarm-${rec.entityId}`;
    }

    // Shield-fence plan: an ACTIVE shield wall in front of the target absorbs
    // the beam (the wall takes the hit; the target behind takes nothing). Only
    // walls closer than the resolved target (or the range) count.
    const scanDist = mountHitDist === Infinity ? rayRange : mountHitDist;
    const wallDist = d.blockBeamAtWall?.(rayFromX, rayFromY, ndx, ndy, scanDist, damage) ?? null;
    const blocked = wallDist !== null;

    if (!blocked && mountHitId) {
      if (Math.random() < 0.01) {
        d.logger.info({ shooterId, mountId: ctx.mountId, hitId: mountHitId, hitIsObstacle: mountHitIsObstacle }, 'LASER_FIRED (1% sample)');
      }
      const hitX = rayFromX + ndx * mountHitDist;
      const hitY = rayFromY + ndy * mountHitDist;
      // Review must-fix #1 — scale the BASE damage by the shooter's per-instance
      // damage upgrade (player ships only; un-upgraded ⇒ ×1) BEFORE the range
      // falloff. R2.29 — reverse-square falloff over range (server-authoritative;
      // the client reads the scaled number off the DamageEvent, never predicts it).
      const upgraded = damage * this._damageMul;
      const effDamage = falloffMinDamageFrac !== undefined
        ? upgraded * hitscanFalloffFrac(mountHitDist, range, rayRange, falloffMinDamageFrac)
        : upgraded;
      d.applyDamage(mountHitId, shooterId, effDamage, hitX, hitY, ndx, ndy, this._weaponId);
      if (mountHitDist < this._bestHitDist) {
        this._bestHitDist = mountHitDist;
        this._bestHitId = mountHitId;
        this._bestHitDamage = effDamage;
        this._bestHitWireId = wireTargetId;
      }
    }

    const endDist = blocked ? wallDist : scanDist;
    const beamEndX = rayFromX + ndx * endDist;
    const beamEndY = rayFromY + ndy * endDist;
    d.broadcast('laser_fired', {
      type: 'laser_fired',
      shooterId,
      mountId: ctx.mountId,
      fromX: rayFromX,
      fromY: rayFromY,
      toX: beamEndX,
      toY: beamEndY,
      hit: blocked || !!mountHitId,
      targetId: blocked ? undefined : wireTargetId,
    });
  }

  /** Bolt: spawn a server projectile (collision resolved by ProjectilePipeline). */
  spawnProjectile(
    ctx: WeaponFireContext,
    vx: number,
    vy: number,
    damage: number,
    radius: number,
    maxTicks: number,
    weaponId: WeaponId,
  ): void {
    // Review must-fix #1 — scale outgoing bolt damage by the shooter's
    // per-instance damage upgrade (player ships only; ×1 un-upgraded).
    this.deps.spawnServerProjectile(this._shooterId, ctx.fromX, ctx.fromY, vx, vy, damage * this._damageMul, radius, maxTicks, weaponId);
  }

  /** Missile: lock-at-launch + lifecycle owned by MissileSimulation. The
   *  missile's damage is baked into `def` (the catalogue WeaponDef); scale it by
   *  the shooter's damage upgrade so a player missile shot also benefits (review
   *  must-fix #1). A shallow clone keeps the catalogue record immutable. */
  spawnMissile(ctx: WeaponFireContext, def: MissileWeaponDef): void {
    const scaled = this._damageMul === 1 ? def : { ...def, damage: def.damage * this._damageMul };
    const lock = this.deps.missileLockTarget?.(this._shooterId, ctx.mountId) ?? null;
    this.deps.spawnServerMissile(this._shooterId, ctx.fromX, ctx.fromY, ctx.dirX, ctx.dirY, scaled, lock);
  }

  /** Tractor: renew the mount's lease (no ray, no damage, no hit). */
  tractor(): void {
    if (this._mount !== null) this.deps.fireTractor?.(this._shooterId, this._mount);
  }
}
