/**
 * Server-side missile lifecycle: spawn + per-tick guidance + swept collision +
 * detonate (splash damage, impulse queued for the physics worker). Pre-allocated
 * pool of POOL_CAPACITY records with a free-list; zero per-tick allocation;
 * `spawn()` returns null on overflow (a soft cooldown reject for the caller).
 * Lock-at-launch via `pickTarget`; the locked id stays server-internal; a lost
 * lock re-acquires the nearest hostile (a cruise missile coasts instead:
 * `core/combat/missileFlight.ts` holds its boost and life rules). A missile has hit points
 * (`interceptHp`): `damageMissile` shoots it down ('intercepted': a pop, no
 * damage); `forEachMissileNear` is the point-defence target query.
 * `MISSILE_FIRED` / `MISSILE_DETONATED` are local bus events; clients get
 * the zod-schema'd `missile_fired` / `missile_detonated` broadcasts.
 * Full walkthrough: docs/architecture/missile-simulation.md.
 */

import { pickTarget, type MountTargetView } from '../../core/ai/WeaponMountController.js';
import { isDirectorBotId } from '../livingworld/directorBotIds.js';
import { projectileSweepCircle } from '../../core/combat/Weapons.js';
import { shipSweepHit } from '../../core/combat/shipHitShape.js';
import {
  SLOT_X_OFF, SLOT_Y_OFF, SLOT_VX_OFF, SLOT_VY_OFF, SLOT_ANGLE_OFF,
  slotBase,
} from '../../shared-types/sabLayout.js';
import { wreckSweepHit } from '../../core/destruction/wreckHits.js';
import type { Vec2 } from '../../core/swarm/asteroidShape.js';
import { wrapPi } from '../../core/ai/WeaponMountController.js';
import { DEFAULT_MISSILE_INTERCEPT_HP, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import {
  missileLifeAtLaunch, missileLifeOnLostTarget, missileLifeRuns, missileLockReach, missileReacquires, missileSpeedAt,
} from '../../core/combat/missileFlight.js';
import type { ShipState } from './schema/SectorState.js';
import type { ShipPhysicsState } from '../../core/physics/World.js';
import type { Bus } from '../../core/events/Bus.js';
import type {
  MissileFiredEvent,
  MissileDetonatedEvent,
  MissileDetonateCause,
  MissileWeaponId,
} from '../../shared-types/messages/missileMessages.js';
import { GLOBAL_SHIP_TUNING } from '../../shared-types/shipScale/lookup.js';
import { isTerrainLockKind } from '../../core/combat/lockState.js';
import { pilotLockKind, PILOT_LOCK_NO_SCAN } from './missilePilotLock.js';
import { isFlatDeckKind } from '../../shared-types/structureKinds.js';
import { aimOffsetX, aimOffsetY, pickMissileAimOffset } from '../../core/combat/missileAimPoint.js';
import { MissileRouter, type MissileRouteDeps } from './missileRouting.js'; import { missileMayPick, type MissileSightDeps } from './missileSight.js';

/** Max in-flight missiles per sector (~4x steady state); overflow: `spawn()` → null. */
const POOL_CAPACITY = 256;

const DT_SEC = 1 / 60;
/** A hard stall moves a missile at most this many ticks in one update. */
const MISSILE_MAX_CATCH_UP_TICKS = 30;

/** Re-acquisition cadence for an unlocked missile (~6 Hz, not every tick). */
const MISSILE_REACQUIRE_INTERVAL_TICKS = 10;

/** Owner-skip predicate for splash query: missiles by default do not damage
 *  their owner during splash (the catalogue's `splashExcludeOwner` toggles
 *  this per-weapon). */
type SplashKind = 'ship' | 'swarm';
/** A locked target's live pose, heading and kind (`resolveLockPose`). */
type LockPose = { x: number; y: number; vx: number; vy: number; angle: number; kindId: string | null };

export interface MissileRecord {
  /** Stable id within this sector (monotonic counter). Public on the
   *  wire (`MissileFiredEvent.missileId`, `SnapshotMessage.missiles[].id`). */
  id: number;
  /** Owner shooter id. Wire form (`swarm-${entityId}` for AI shooters,
   *  playerId for players) — same as `LaserFiredEvent.shooterId`. */
  ownerId: string;
  /** Catalogue id of the weapon that spawned this missile. */
  weaponId: MissileWeaponId;
  /** Hit points left; `damageMissile` to 0 shoots it down. */
  hp: number;
  /** Cached weapon def (read-only). Avoids per-tick map lookup. */
  weaponDef: MissileWeaponDef;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Heading (rad). Pixi-up convention: forward = -y at angle 0. */
  angle: number;
  /** SIGNED angular velocity (rad/s) for THIS tick — `(angle − prevAngle) / DT`,
   *  computed in `advance()` after guidance. Rides the missile snapshot slice so
   *  the client can integrate the homing CURVE between 20 Hz snapshots instead of
   *  dead-reckoning a straight line off `vx/vy` (WS-C #5). 0 on a dumb-flying /
   *  just-spawned missile (no turn this tick). */
  angvel: number;
  /** Locked target id (server-internal). null = dumb-mode (fly straight).
   *  Re-verified each tick; lost-lock → null without changing trajectory. */
  lockedTargetId: string | null;
  /** Whether the locked target is a ship (playerId) or swarm entity
   *  (`swarm-...` id). Determines the pose-lookup path. */
  lockedKind: SplashKind | null;
  /** Aim point on the locked target, target-local (`missileAimPoint.ts`): a capital's random hull point, else 0, 0. Server-only. */
  aimLx: number; aimLy: number;
  /** Ticks remaining before lifetime detonation; decrements while `missileLifeRuns`. */
  ticksRemaining: number;
  /** Ticks flown since launch (the boost ramp, `missileSpeedAt`). */
  ageTicks: number;
  /** The worker tick this missile last stepped at (`advance` steps it once
   *  per elapsed worker tick; MISSILE_MAX_CATCH_UP_TICKS). */
  lastTick: number;
  /** Per-owner hostility predicate, captured at launch so `advance()` can
   *  RE-ACQUIRE a lost lock onto the nearest remaining hostile (playtest
   *  2026-06-10 Issue 10). null on a free-list record. */
  isHostile: ((id: string) => boolean) | null;
  /** Its id as a fire-control target key (`missile-<id>`), made once at launch. */
  targetKey: string;
  /** Pool flag — true = active; false = on free-list. */
  alive: boolean;
  /** Pool index — stable for the record's lifetime. */
  poolIndex: number;
}

/** Pose snapshot for the snapshot-broadcaster slice. */
export interface MissileSnapshotEntry {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  /** Signed angular velocity (rad/s) for the latest tick — drives client-side
   *  curve-aware interpolation (WS-C #5). */
  angvel: number; hp: number; // hp left (snapshot `hp`: client hit sparks)
  ownerId: string;
  weaponId: MissileWeaponId;
  /** Remaining life as a fraction [0..1]. 0 = about to expire. */
  lifePct: number;
}

/** Pending physics impulse — drained by SectorRoom each tick and posted
 *  as a `MISSILE_IMPULSE` worker command. */
export interface PendingImpulse {
  /** Target id — playerId for players or `swarm-${entityId}` for drones.
   *  The worker resolves to a Rapier body by id (same id used in
   *  player→body and drone→body maps). */
  targetId: string;
  fx: number;
  fy: number;
}

/** Narrow view of swarmRegistry the simulation reads. `kind` is the
 *  SwarmKind enum (0 = asteroid, 1 = drone) — exposed so missile
 *  lock-on and sweep collision can skip asteroids by kind rather than
 *  by string-prefix (galaxy asteroids spawn as `asteroid-N` per
 *  `galaxy/asteroidConfigs.ts`, NOT `swarm-asteroid-N`, so any prefix-
 *  based filter is a leaky abstraction). */
interface SwarmRecLookup {
  get(id: string): { entityId: number; radius: number; kind: number } | null | undefined;
  all(): Iterable<{ id: string; slot: number; radius: number; kind: number; hitParts?: ReadonlyArray<ReadonlyArray<Vec2>>; hitBound?: number; wreckParts?: ReadonlyArray<ReadonlyArray<Vec2>>; shipKind?: string | null; shieldDown?: boolean }>;
}

export interface MissileSimulationDeps extends MissileRouteDeps, MissileSightDeps {
  /** SAB Float32 view — swarm pose source. */
  sabF32: Float32Array;
  serverTick: () => number;
  /** Iterable of `[playerId, _]` for player target candidates. */
  playerToSlot: Iterable<[string, number]>;
  getActiveShip: (playerId: string) => ShipState | undefined;
  shipPoseCache: Map<string, { x: number; y: number; vx: number; vy: number; angle?: number }>;
  /** Phase 6b lingering hulls (R2.22 symptom 3). `lingeringSlots` is the
   *  authoritative set of lingering hulls (`shipInstanceId` → SAB slot);
   *  `lingeringPoseCache` carries each one's live mirror pose (lazily written
   *  by `SabPoseMirror`). Missiles COLLIDE with + splash-damage lingering hulls
   *  exactly like active hulls — a fired missile must not pass through an
   *  abandoned hull. Iterate `lingeringSlots`, read the pose from the cache
   *  (skip if not yet mirrored), mirroring `PlayerFireResolver`. */
  lingeringSlots: Map<string, number>;
  lingeringPoseCache: Map<string, ShipPhysicsState>;
  /** A lingering hull's ship (its kind and shield set its hit shape, as when
   *  flown). Absent ⇒ the fighter-sized `hitRadius` circle (unit harnesses). */
  lingeringShip?: (shipInstanceId: string) => ShipState | undefined;
  swarmRegistry: SwarmRecLookup;
  /** Damage sink — same one ProjectilePipeline + handleFire use. Routes
   *  through `damageRouter` to shield/hull layered application. */
  applyDamage: (
    targetId: string,
    shooterId: string,
    damage: number,
    hitX?: number,
    hitY?: number,
  ) => void;
  /** Colyseus broadcast facade. Type-narrowed at the call site. */
  broadcastFired: (msg: MissileFiredEvent) => void;
  broadcastDetonated: (msg: MissileDetonatedEvent, ownerId?: string) => void; // sensors B1: owner for the per-side gate (not on the wire)
  /** A fence blocks every shot, missiles included (user ruling 2026-11-02):
   *  if this tick's step crosses a blocking shield wall, absorb the missile
   *  (the wall's grid-power damage model) and return true. Absent ⇒ no walls.
   *  Alloc-free. */
  wallBlocksMissile?: (x: number, y: number, stepX: number, stepY: number, damage: number) => boolean;
  /** Local per-process bus (SFX/Pino subscribers). Cross-process is
   *  handled by the broadcast* callbacks above. */
  bus: Bus;
  /** Diagnostic ring-buffer sink. Optional so pool unit tests can omit it.
   *  Production wiring: `serverLogEvent` from src/server/debug/ServerEventLog.
   *  Emits `missile_spawned` / `missile_detonated` / `missile_lock_lost`. */
  serverLogEvent?: (tag: string, data: Record<string, unknown>) => void;
  /** [0, 1) source for the hull aim pick; absent ⇒ Math.random (tests inject a seeded one). */
  random?: () => number;
}

/** Detonation cause (diag entries; only 'intercepted' rides the wire). */
export type DetonateCause = MissileDetonateCause;

/** `forEachMissileNear` visitor: one live missile, positional (alloc-free); `isHostile`: its launch hostility rule (would it home on an id?); `key`: its target key. */
export type MissileNearVisitor = (
  id: number, x: number, y: number, vx: number, vy: number, radius: number, ownerId: string, isHostile: ((id: string) => boolean) | null, key: string,
) => void;

export class MissileSimulation {
  /** Pre-allocated record pool. Indices are stable for the record's
   *  lifetime (free-list reuses them). */
  private readonly pool: MissileRecord[];
  /** Free indices (LIFO — recently freed reused first for cache locality). */
  private readonly freeIndices: number[];
  /** Active record indices. Compacted on release (swap-with-last). */
  private readonly liveIndices: number[] = [];
  /** Monotonic per-sector id counter. u32 — practically unbounded. */
  private missileCounter = 0;
  /** Peak `liveIndices.length` observed since last reset. Telemetry. */
  private highWater = 0;
  /** Pending physics impulses drained by SectorRoom each tick. */
  private readonly pendingImpulses: PendingImpulse[] = [];
  /** Cruise routing round obstacles (missileRouting.ts, plan ordnance 4b). */
  private readonly router = new MissileRouter(POOL_CAPACITY);

  constructor(private readonly deps: MissileSimulationDeps) {
    this.pool = new Array<MissileRecord>(POOL_CAPACITY);
    this.freeIndices = new Array<number>(POOL_CAPACITY);
    for (let i = 0; i < POOL_CAPACITY; i++) {
      this.pool[i] = this.makeBlankRecord(i);
      this.freeIndices[i] = POOL_CAPACITY - 1 - i; // pop returns 0 first
    }
  }

  private makeBlankRecord(index: number): MissileRecord {
    return {
      id: 0,
      ownerId: '',
      weaponId: 'heat-seeker',
      hp: 0,
      // Placeholder, overwritten in spawn() (the def is constant per weapon id).
      weaponDef: null as unknown as MissileWeaponDef,
      x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0,
      lockedTargetId: null,
      lockedKind: null, aimLx: 0, aimLy: 0,
      ticksRemaining: 0, ageTicks: 0,
      lastTick: -1,
      isHostile: null, targetKey: '',
      alive: false,
      poolIndex: index,
    };
  }

  /** Telemetry — current in-flight count. */
  size(): number {
    return this.liveIndices.length;
  }

  /** Telemetry — peak in-flight count since last reset. */
  highWaterCount(): number {
    return this.highWater;
  }

  /** Reset the high-water mark (telemetry sampler). */
  resetHighWater(): void {
    this.highWater = this.liveIndices.length;
  }

  /**
   * Drain pending physics impulses. SectorRoom calls this each tick and
   * posts each entry as a `MISSILE_IMPULSE` worker command. Clears the
   * queue on return.
   */
  drainImpulses(): readonly PendingImpulse[] {
    if (this.pendingImpulses.length === 0) return EMPTY_IMPULSE_ARRAY;
    const copy = this.pendingImpulses.slice();
    this.pendingImpulses.length = 0;
    return copy;
  }

  /**
   * Spawn a missile. Returns the missile id on success, `null` when the
   * pool is full. Locks the target at launch via `pickTarget` over the
   * player + swarm candidate set, filtered by `isHostile`.
   *
   * `dirX`/`dirY` is the launch heading (pre-normalised by the mount-fire
   * geometry). For a heat-seeker the initial velocity is `dir * speed`;
   * lock-on adjusts course over the missile's lifetime.
   */
  spawn(
    ownerId: string,
    spawnX: number,
    spawnY: number,
    dirX: number,
    dirY: number,
    weaponDef: MissileWeaponDef,
    isHostile: (id: string) => boolean,
    lockTargetId: string | null = null,
  ): number | null {
    const idx = this.freeIndices.pop();
    if (idx === undefined) return null; // pool exhausted

    const rec = this.pool[idx]!;
    const missileId = this.missileCounter++;
    rec.id = missileId;
    rec.targetKey = `missile-${missileId}`;
    rec.ownerId = ownerId;
    rec.weaponId = weaponDef.id;
    rec.hp = weaponDef.interceptHp ?? DEFAULT_MISSILE_INTERCEPT_HP;
    rec.weaponDef = weaponDef;
    rec.x = spawnX;
    rec.y = spawnY;
    const len = Math.hypot(dirX, dirY);
    const ndx = len > 1e-6 ? dirX / len : 0;
    const ndy = len > 1e-6 ? dirY / len : 1;
    const speed0 = missileSpeedAt(weaponDef, 0); // `launchSpeed` for a boosted missile
    rec.vx = ndx * speed0;
    rec.vy = ndy * speed0;
    // Pixi-up: angle 0 → forward (-y). dir=(-sin θ, cos θ) ⇒ θ = atan2(-dx, dy).
    rec.angle = Math.atan2(-ndx, ndy);
    rec.angvel = 0; // fresh missile hasn't turned yet
    rec.lastTick = this.deps.serverTick() - 1; // the first advance steps once

    // Lock-at-launch: the group's lock (`lockTargetId`, missilePilotLock.ts), else pickTarget.
    const pilotKind = lockTargetId === null ? null : pilotLockKind(lockTargetId, ownerId, this.deps);
    const lockResult = pilotKind !== null ? PILOT_LOCK_NO_SCAN : this.lockOnTarget(spawnX, spawnY, ownerId, isHostile, weaponDef);
    rec.lockedTargetId = pilotKind !== null ? lockTargetId : lockResult.lock?.id ?? null;
    rec.lockedKind = pilotKind ?? lockResult.lock?.kind ?? null;
    pickMissileAimOffset(rec.lockedTargetId === null ? null : this.resolveLockPose(rec.lockedTargetId, rec.lockedKind!)?.kindId, this.deps.random ?? Math.random, rec);
    rec.ticksRemaining = missileLifeAtLaunch(weaponDef, rec.lockedTargetId !== null);
    rec.ageTicks = 0;
    rec.isHostile = isHostile; // for mid-flight re-acquisition (Issue 10)
    rec.alive = true;

    // Diag — surfaces the "no lock acquired" smoke-test class. When
    // `lockedTargetId` is null and `candidateCount` is non-zero, the
    // hostility filter rejected all candidates; when both are zero,
    // the sector simply had no candidates in lock range.
    this.deps.serverLogEvent?.('missile_spawned', {
      missileId,
      ownerId,
      x: spawnX,
      y: spawnY,
      dirX: ndx,
      dirY: ndy,
      lockedTargetId: rec.lockedTargetId,
      lockedKind: rec.lockedKind,
      candidateCount: lockResult.candidateCount,
      hostileCandidateCount: lockResult.hostileCandidateCount,
    });

    this.liveIndices.push(idx);
    if (this.liveIndices.length > this.highWater) {
      this.highWater = this.liveIndices.length;
    }

    // Local bus — SFX/Pino subscribers in-process only.
    this.deps.bus.emit('MISSILE_FIRED', {
      type: 'MISSILE_FIRED',
      missileId,
      ownerId,
      x: spawnX,
      y: spawnY,
      angle: rec.angle,
      weaponId: rec.weaponId,
    });
    // Cross-process — Colyseus broadcast to clients.
    this.deps.broadcastFired({
      type: 'missile_fired',
      missileId,
      ownerId,
      x: spawnX,
      y: spawnY,
      angle: rec.angle,
      weaponId: rec.weaponId,
    });

    return missileId;
  }

  /**
   * Advance every in-flight missile by one fixed tick. Lock-verify →
   * proximity-fuse → guide → integrate → sweep → lifetime → release.
   */
  advance(): void {
    // A missile steps once per WORKER tick that passed since its last step,
    // not once per room update: under load the room loop can run slower than
    // the physics worker (~25 Hz vs ~34 Hz on a loaded E2E host), so missiles
    // fell behind the ships (2026-11-12, missile-frigate-homing E2E). `max(1, …)` keeps
    // a room that keeps pace exactly as before (see ProjectilePipeline
    // MAX_CATCH_UP_TICKS for the same rule on bolts).
    const serverTick = this.deps.serverTick();
    // Iterate by index so we can swap-pop releases without restarting.
    let i = 0;
    while (i < this.liveIndices.length) {
      const idx = this.liveIndices[i]!;
      const m = this.pool[idx]!;
      if (!m.alive) {
        // Defensive — shouldn't normally happen mid-advance.
        this.releaseAtPos(i);
        continue;
      }
      let n = serverTick - m.lastTick;
      if (n < 1) n = 1;
      else if (n > MISSILE_MAX_CATCH_UP_TICKS) n = MISSILE_MAX_CATCH_UP_TICKS;
      if (serverTick > m.lastTick) m.lastTick = serverTick;
      let released = false;
      for (let k = 0; k < n; k++) {
        if (this.stepMissile(m, i)) { released = true; break; }
      }
      if (!released) i++;
    }
  }

  /** One worker tick of one missile (lock check, re-acquire, fuse, guidance,
   *  swept move, lifetime). Returns true when it released the missile (the
   *  slot at `i` now holds another live missile). */
  private stepMissile(m: MissileRecord, i: number): boolean {
    const def = m.weaponDef;

    // 1. Verify lock still resolves.
    let target: LockPose | null = null;
    if (m.lockedTargetId !== null) {
      target = this.resolveLockPose(m.lockedTargetId, m.lockedKind!);
      if (target === null) {
        // Diag — lock dropped mid-flight (target died, despawned,
        // or became inactive).
        this.deps.serverLogEvent?.('missile_lock_lost', {
          missileId: m.id,
          previousTargetId: m.lockedTargetId,
          previousKind: m.lockedKind,
          ageTicks: m.ageTicks,
        });
        m.lockedTargetId = null;
        m.lockedKind = null;
        m.ticksRemaining = missileLifeOnLostTarget(def, m.ticksRemaining);
      }
    }

    // 1b. Re-acquire a lost / never-acquired lock (playtest 2026-06-10 Issue 10):
    // the SAME pure-nearest pickTarget from the missile's CURRENT position,
    // throttled to every MISSILE_REACQUIRE_INTERVAL_TICKS. A new lock picks a new aim point.
    if (target === null && m.isHostile !== null && missileReacquires(def)) {
      const ageTicks = def.lifetimeTicks - m.ticksRemaining;
      if (ageTicks % MISSILE_REACQUIRE_INTERVAL_TICKS === 0) {
        const reacq = this.lockOnTarget(m.x, m.y, m.ownerId, m.isHostile, def);
        if (reacq.lock !== null) {
          m.lockedTargetId = reacq.lock.id;
          m.lockedKind = reacq.lock.kind;
          target = this.resolveLockPose(m.lockedTargetId, m.lockedKind);
          pickMissileAimOffset(target?.kindId, this.deps.random ?? Math.random, m);
          this.deps.serverLogEvent?.('missile_reacquired', {
            missileId: m.id,
            targetId: m.lockedTargetId,
            targetKind: m.lockedKind,
            ageTicks,
          });
        }
      }
    }

    // 2. Proximity-fuse check (only when locked + def opts in), at the aim point turned by the target's heading.
    const tx = target === null ? 0 : target.x + aimOffsetX(m.aimLx, m.aimLy, target.angle);
    const ty = target === null ? 0 : target.y + aimOffsetY(m.aimLx, m.aimLy, target.angle);
    if (target !== null && def.proximityFuseRadius > 0) {
      const dxp = tx - m.x;
      const dyp = ty - m.y;
      const d2p = dxp * dxp + dyp * dyp;
      if (d2p <= def.proximityFuseRadius * def.proximityFuseRadius) {
        this.detonate(m, m.x, m.y, m.lockedTargetId, m.lockedKind, 'fuse');
        this.releaseAtPos(i);
        return true;
      }
    }

    // 3. Guidance: yaw toward the aim point by at most turnRate * dt per tick. angvel is the
    // APPLIED (wrapped) turn so the client integrates the homing curve between snapshots (WS-C #5).
    // Speed follows the boost ramp (`missileSpeedAt`, shared with the client).
    const angleBefore = m.angle;
    const speed = missileSpeedAt(def, m.ageTicks);
    if (target !== null) {
      const desired = this.router.heading(m, tx, ty, this.deps); // straight, or a waypoint, toward the hull aim point
      const delta = wrapPi(desired - m.angle);
      const maxStep = def.turnRate * DT_SEC;
      const step = Math.abs(delta) <= maxStep ? delta : (delta > 0 ? maxStep : -maxStep);
      m.angle = wrapPi(m.angle + step);
    }
    if (target !== null || speed !== def.speed || m.ageTicks === def.boostTicks) {
      m.vx = -Math.sin(m.angle) * speed;
      m.vy = Math.cos(m.angle) * speed;
    }
    m.angvel = wrapPi(m.angle - angleBefore) / DT_SEC;

    // 4+5. SWEPT integrate (campaign 5.1a) — test the FULL step segment
    // against every collider BEFORE moving, so a fast missile can never
    // jump across a target between samples (the "missiles pass through
    // lingering ships" tunnelling hole; the projectile pipeline has used
    // the same swept-circle since its own tunnelling fix). On hit the
    // missile detonates at the parametric ENTRY point, not the tunnelled
    // post-step position.
    const stepX = m.vx * DT_SEC;
    const stepY = m.vy * DT_SEC;
    const hit = this.sweepCollision(m, stepX, stepY);
    if (hit !== null) {
      this.detonate(m, hit.x, hit.y, hit.id, hit.kind, 'sweep');
      this.releaseAtPos(i);
      return true;
    }
    // A shield wall in the way takes the missile (no splash past it).
    if (this.deps.wallBlocksMissile?.(m.x, m.y, stepX, stepY, def.damage)) {
      this.detonate(m, m.x, m.y, null, null, 'wall');
      this.releaseAtPos(i);
      return true;
    }
    m.x += stepX;
    m.y += stepY;

    // 6. Lifetime (paused while a `lostTargetTicks` missile has its target).
    // Expiry deals NO damage but still DETONATES with a `missile_detonated`
    // broadcast, so the client removes it at once (WS-C #14; history in the guide).
    m.ageTicks += 1;
    if (missileLifeRuns(def, target !== null)) m.ticksRemaining -= 1;
    if (m.ticksRemaining <= 0) {
      this.deps.serverLogEvent?.('missile_expired', {
        missileId: m.id,
        ownerId: m.ownerId,
        x: m.x,
        y: m.y,
        lockedTargetId: m.lockedTargetId,
      });
      this.detonate(m, m.x, m.y, null, null, 'lifetime');
      this.releaseAtPos(i);
      return true;
    }

    return false;
  }

  /**
   * Snapshot slice for the per-recipient broadcaster. Caller supplies an
   * AOI filter (returns true for missiles the recipient should see); the
   * default (no filter) returns every in-flight missile.
   *
   * Pose entries are *constructed* per snapshot — they leave the encoder's
   * AOI loop as plain objects on the wire. Wire-side cost: ~6×8 bytes
   * pose + ownerId + id + weaponId + lifePct ≈ 40-50 bytes/missile JSON.
   */
  snapshotSlice(filter?: (m: MissileRecord) => boolean): MissileSnapshotEntry[] | undefined {
    if (this.liveIndices.length === 0) return undefined;
    const out: MissileSnapshotEntry[] = [];
    for (const idx of this.liveIndices) {
      const m = this.pool[idx]!;
      if (!m.alive) continue;
      if (filter && !filter(m)) continue;
      const lifePct = m.ticksRemaining / m.weaponDef.lifetimeTicks;
      out.push({
        id: m.id,
        x: m.x,
        y: m.y,
        vx: m.vx,
        vy: m.vy,
        angle: m.angle,
        angvel: m.angvel, hp: m.hp,
        ownerId: m.ownerId,
        weaponId: m.weaponId,
        lifePct: lifePct > 0 ? lifePct : 0,
      });
    }
    return out.length > 0 ? out : undefined;
  }

  /** Read-only iterator over live missiles (for the interest-grid AOI). */
  *live(): IterableIterator<MissileRecord> {
    for (const idx of this.liveIndices) {
      const m = this.pool[idx]!;
      if (m.alive) yield m;
    }
  }

  /** Visit every live missile within `r` of (x, y) (its own radius counts).
   *  Alloc-free: positional visitor, no result objects. */
  forEachMissileNear(x: number, y: number, r: number, visit: MissileNearVisitor): void {
    for (let i = 0; i < this.liveIndices.length; i++) {
      const m = this.pool[this.liveIndices[i]!]!;
      const dx = m.x - x, dy = m.y - y, reach = r + m.weaponDef.radius;
      if (m.alive && dx * dx + dy * dy <= reach * reach) visit(m.id, m.x, m.y, m.vx, m.vy, m.weaponDef.radius, m.ownerId, m.isHostile, m.targetKey);
    }
  }

  /** Deal `amount` to missile `missileId`. At 0 hp it is shot down: detonates
   *  with cause 'intercepted' (a pop to clients; NO damage, NO impulse) and is
   *  released. Returns true when this call shot it down. Never call it from
   *  inside `advance()` (it swap-pops the live list). Alloc-free. */
  damageMissile(missileId: number, amount: number): boolean {
    for (let i = 0; i < this.liveIndices.length; i++) {
      const m = this.pool[this.liveIndices[i]!]!;
      if (m.id !== missileId || !m.alive) continue;
      m.hp -= amount;
      if (m.hp > 0) return false;
      this.detonate(m, m.x, m.y, null, null, 'intercepted');
      this.releaseAtPos(i);
      return true;
    }
    return false;
  }

  // ── Internal: lock + collision + detonate ────────────────────────────

  private lockOnTarget(
    spawnX: number,
    spawnY: number,
    ownerId: string,
    isHostile: (id: string) => boolean,
    def: MissileWeaponDef,
  ): {
    lock: { id: string; kind: SplashKind } | null;
    candidateCount: number;
    hostileCandidateCount: number;
  } {
    const candidates: MountTargetView[] = [];
    // Players.
    for (const [playerId] of this.deps.playerToSlot) {
      if (playerId === ownerId) continue;
      const ship = this.deps.getActiveShip(playerId);
      if (!ship || !ship.alive || !ship.isActive || !missileMayPick(this.deps.sees, ownerId, playerId)) continue; // sensors S7b: seen only
      const pose = this.deps.shipPoseCache.get(playerId);
      if (!pose) continue;
      candidates.push({ id: playerId, x: pose.x, y: pose.y, vx: pose.vx, vy: pose.vy });
    }
    // Swarm — contacts only. Asteroids (kind=0) are EXCLUDED at the
    // candidate-build site (not via a string-prefix predicate, which
    // misses galaxy-sector asteroid ids like `asteroid-0`). They have
    // no `swarmHealth` entry so `damageSwarmLayered` short-circuits to
    // null → broadcast is silently dropped → user sees missile hit a
    // rock with zero damage (the "fires, tracks, aims, hits, zero
    // damage" smoke-test class). Drones (kind=1) and Living World
    // bots both pass this gate.
    for (const rec of this.deps.swarmRegistry.all()) {
      if (rec.id === ownerId) continue;
      // Terrain (asteroids, scrap / loot pods, wreck pieces; shared
      // `isTerrainLockKind`) is never a seeker's lock, even though a pilot's
      // weapon group may lock it as a neutral target.
      if (isTerrainLockKind(rec.kind) || !missileMayPick(this.deps.sees, ownerId, rec.id)) continue; // sensors S7b: seen only
      const b = slotBase(rec.slot);
      const cx = this.deps.sabF32[b + SLOT_X_OFF]!;
      const cy = this.deps.sabF32[b + SLOT_Y_OFF]!;
      const vx = this.deps.sabF32[b + SLOT_VX_OFF]!;
      const vy = this.deps.sabF32[b + SLOT_VY_OFF]!;
      candidates.push({ id: rec.id, x: cx, y: cy, vx, vy });
    }
    let hostileCount = 0;
    for (const c of candidates) if (isHostile(c.id)) hostileCount++;
    // Range gate: full-life travel, or the sector span for an unlimited missile.
    const maxLockDistance = missileLockReach(def);
    const picked = pickTarget(spawnX, spawnY, candidates, null, isHostile, {
      maxDistance: maxLockDistance,
    });
    if (!picked) {
      return {
        lock: null,
        candidateCount: candidates.length,
        hostileCandidateCount: hostileCount,
      };
    }
    const kind: SplashKind = picked.id.startsWith('swarm-') || isDirectorBotId(picked.id)
      ? 'swarm'
      : 'ship';
    return {
      lock: { id: picked.id, kind },
      candidateCount: candidates.length,
      hostileCandidateCount: hostileCount,
    };
  }

  private resolveLockPose(
    id: string,
    kind: SplashKind,
  ): LockPose | null {
    if (kind === 'ship') {
      const ship = this.deps.getActiveShip(id);
      if (!ship || !ship.alive || !ship.isActive) return null;
      const pose = this.deps.shipPoseCache.get(id);
      if (!pose) return null;
      return { x: pose.x, y: pose.y, vx: pose.vx, vy: pose.vy, angle: pose.angle ?? 0, kindId: ship.kind };
    }
    // swarm
    const rec = this.deps.swarmRegistry.get(id);
    if (!rec) return null;
    // SwarmRecLookup's get() has no `slot`: iterate (O(swarm) per missile per
    // tick; swap in a slot-indexed cache if profiling shows it dominates).
    for (const r of this.deps.swarmRegistry.all()) {
      if (r.id !== id) continue;
      const b = slotBase(r.slot);
      const cx = this.deps.sabF32[b + SLOT_X_OFF]!;
      const cy = this.deps.sabF32[b + SLOT_Y_OFF]!;
      const vx = this.deps.sabF32[b + SLOT_VX_OFF]!;
      const vy = this.deps.sabF32[b + SLOT_VY_OFF]!;
      return { x: cx, y: cy, vx, vy, angle: this.deps.sabF32[b + SLOT_ANGLE_OFF]!, kindId: r.shipKind ?? null };
    }
    return null;
  }

  /**
   * SWEPT collision against players + lingering hulls + swarm (campaign
   * 5.1a). Tests the missile's full per-tick step segment `(m.x, m.y) →
   * (m.x + stepX, m.y + stepY)` via the shared `projectileSweepCircle`
   * (the projectile pipeline's tunnel-proof Minkowski sweep), keeping the
   * EARLIEST entry across all colliders — so a fast missile can never jump
   * across a target between samples, and two colliders in one step resolve
   * to the first one crossed. Excludes the owner. Returns `null` on no hit.
   */
  private sweepCollision(
    m: MissileRecord,
    stepX: number,
    stepY: number,
  ): { id: string; kind: SplashKind; x: number; y: number } | null {
    const mr = m.weaponDef.radius;
    let bestEntry = Infinity;
    let bestId: string | null = null;
    let bestKind: SplashKind = 'ship';
    let bestX = 0;
    let bestY = 0;

    // Players: the ship's own hit shape (`shipHitShape.ts`), the same as an
    // NPC of that kind (owner's rule 2026-11-13).
    for (const [playerId] of this.deps.playerToSlot) {
      if (playerId === m.ownerId) continue;
      const ship = this.deps.getActiveShip(playerId);
      if (!ship || !ship.alive || !ship.isActive) continue;
      const pose = this.deps.shipPoseCache.get(playerId);
      if (!pose) continue;
      const sweep = shipSweepHit(ship.kind, ship.shield > 0, m.x, m.y, stepX, stepY, mr, pose.x, pose.y, pose.angle ?? 0);
      if (sweep && sweep.entry < bestEntry) {
        bestEntry = sweep.entry;
        bestId = playerId;
        bestKind = 'ship';
        bestX = sweep.hitX;
        bestY = sweep.hitY;
      }
    }

    // Lingering hulls (disconnected / fresh-spawn-displaced, isActive=false).
    // They are NOT in the active playerToSlot set above but are still solid
    // world objects (R2.22 symptom 3) — a missile must COLLIDE with them, not
    // pass through. Alloc-free for-of over the slot set; pose from the mirror
    // cache (skip if not yet written). Returns the shipInstanceId so
    // EntityResolver routes the hit to the lingering leaf.
    for (const [shipInstanceId] of this.deps.lingeringSlots) {
      const pose = this.deps.lingeringPoseCache.get(shipInstanceId);
      if (!pose) continue;
      const lship = this.deps.lingeringShip?.(shipInstanceId);
      const sweep = lship !== undefined
        ? shipSweepHit(lship.kind, lship.shield > 0, m.x, m.y, stepX, stepY, mr, pose.x, pose.y, pose.angle)
        : projectileSweepCircle(m.x, m.y, stepX, stepY, mr, pose.x, pose.y, GLOBAL_SHIP_TUNING.hitRadius);
      if (sweep && sweep.entry < bestEntry) {
        bestEntry = sweep.entry;
        bestId = shipInstanceId;
        bestKind = 'ship';
        bestX = sweep.hitX;
        bestY = sweep.hitY;
      }
    }

    // Swarm — drones AND asteroids. Per the asteroid-interaction-model ADR
    // (R2.22 symptom 2 / WS-2b), asteroids are SOLID indestructible rock: a
    // missile must DETONATE on contact + despawn, NOT pass through. The 0-HP
    // detonation on the immune rock is CORRECT (applyDamage no-ops on the
    // asteroid id — no swarmHealth); the bug was the pass-through. Asteroids
    // are still NOT lockable (lockOnTarget keeps the kind===0 skip — you don't
    // home on rock, you just can't fly through it).
    for (const rec of this.deps.swarmRegistry.all()) {
      if (rec.id === m.ownerId) continue;
      if (rec.kind === 2 && isFlatDeckKind(rec.shipKind)) continue; // a road (flat deck tile): flown over (`isWeaponTransparent`)
      const b = slotBase(rec.slot);
      const cx = this.deps.sabF32[b + SLOT_X_OFF]!;
      const cy = this.deps.sabF32[b + SLOT_Y_OFF]!;
      const sweep = rec.kind === 4 || rec.wreckParts !== undefined
        ? wreckSweepHit(rec.wreckParts, rec.radius, m.x, m.y, stepX, stepY, mr, cx, cy, this.deps.sabF32[b + SLOT_ANGLE_OFF]!)
        : rec.hitParts !== undefined // a structure: its turned parts, grown by the missile's radius
          ? wreckSweepHit(rec.hitParts, rec.hitBound ?? rec.radius, m.x, m.y, stepX, stepY, mr, cx, cy, this.deps.sabF32[b + SLOT_ANGLE_OFF]!, true)
          : rec.kind === 1 && rec.shipKind
            ? shipSweepHit(rec.shipKind, !rec.shieldDown, m.x, m.y, stepX, stepY, mr, cx, cy, this.deps.sabF32[b + SLOT_ANGLE_OFF]!)
            : projectileSweepCircle(m.x, m.y, stepX, stepY, mr, cx, cy, rec.radius);
      if (sweep && sweep.entry < bestEntry) {
        bestEntry = sweep.entry;
        bestId = rec.id;
        bestKind = 'swarm';
        bestX = sweep.hitX;
        bestY = sweep.hitY;
      }
    }

    if (bestId === null) return null;
    return { id: bestId, kind: bestKind, x: bestX, y: bestY };
  }

  /**
   * Detonate at `(dx, dy)`. Applies splash damage + impulse to every
   * entity within `splashRadius` (excluding owner if the def opts in).
   * `primaryId` is the directly-struck (or proximity-fused) target — it
   * gets full damage (no centre-distance falloff) plus `directImpulseBonus`.
   */
  private detonate(
    m: MissileRecord,
    dx: number,
    dy: number,
    primaryId: string | null,
    primaryKind: SplashKind | null,
    cause: DetonateCause,
  ): void {
    const def = m.weaponDef;
    const r2 = def.splashRadius * def.splashRadius;
    const ownerSkip = def.splashExcludeOwner ? m.ownerId : null;

    // Diag — BEFORE the splash loop, so it logs even if splash throws.
    this.deps.serverLogEvent?.('missile_detonated', {
      missileId: m.id,
      cause,
      x: dx,
      y: dy,
      ownerId: m.ownerId,
      ageTicks: m.ageTicks,
      primaryId,
      primaryKind,
      lockedTargetId: m.lockedTargetId,
      lockedKind: m.lockedKind,
    });

    // Only a real impact (sweep / fuse) splashes. Lifetime (WS-C #14), wall and
    // intercepted detonations exist only for the broadcast (the client clears
    // the sprite + plays its VFX) and deal NO damage or impulse.
    if (cause === 'sweep' || cause === 'fuse') {
      // Splash against players.
      for (const [playerId] of this.deps.playerToSlot) {
        if (playerId === ownerSkip) continue;
        const ship = this.deps.getActiveShip(playerId);
        if (!ship || !ship.alive || !ship.isActive) continue;
        const pose = this.deps.shipPoseCache.get(playerId);
        if (!pose) continue;
        const px = pose.x - dx;
        const py = pose.y - dy;
        const dist2 = px * px + py * py;
        const isPrimary = primaryKind === 'ship' && primaryId === playerId;
        if (dist2 > r2 && !isPrimary) continue;
        this.applySplash(m, playerId, isPrimary, dx, dy, pose.x, pose.y, dist2);
      }

      // Splash against lingering hulls (R2.22 symptom 3) — identical to the
      // active-player loop minus the isActive gate. The struck lingering hull is
      // the primary; applySplash routes applyDamage by shipInstanceId →
      // EntityResolver's lingering leaf. Alloc-free for-of over the slot set.
      for (const [shipInstanceId] of this.deps.lingeringSlots) {
        if (shipInstanceId === ownerSkip) continue;
        const pose = this.deps.lingeringPoseCache.get(shipInstanceId);
        if (!pose) continue;
        const px = pose.x - dx;
        const py = pose.y - dy;
        const dist2 = px * px + py * py;
        const isPrimary = primaryKind === 'ship' && primaryId === shipInstanceId;
        if (dist2 > r2 && !isPrimary) continue;
        this.applySplash(m, shipInstanceId, isPrimary, dx, dy, pose.x, pose.y, dist2);
      }

      // Splash against swarm.
      for (const rec of this.deps.swarmRegistry.all()) {
        if (rec.id === ownerSkip) continue;
        const b = slotBase(rec.slot);
        const cx = this.deps.sabF32[b + SLOT_X_OFF]!;
        const cy = this.deps.sabF32[b + SLOT_Y_OFF]!;
        const px = cx - dx;
        const py = cy - dy;
        const dist2 = px * px + py * py;
        const isPrimary = primaryKind === 'swarm' && primaryId === rec.id;
        if (dist2 > r2 && !isPrimary) continue;
        this.applySplash(m, rec.id, isPrimary, dx, dy, cx, cy, dist2);
      }
    }

    // Local bus + cross-process broadcast.
    // An intercepted missile pops at its own size; `cause` rides only then.
    const shot = cause === 'intercepted';
    const splashRadius = shot ? def.radius : def.splashRadius;
    if (shot) {
      this.deps.bus.emit('MISSILE_DETONATED', { type: 'MISSILE_DETONATED', missileId: m.id, x: dx, y: dy, splashRadius, weaponId: m.weaponId, cause: 'intercepted' });
      this.deps.broadcastDetonated({ type: 'missile_detonated', missileId: m.id, x: dx, y: dy, splashRadius, weaponId: m.weaponId, cause: 'intercepted' }, m.ownerId);
      return;
    }
    this.deps.bus.emit('MISSILE_DETONATED', { type: 'MISSILE_DETONATED', missileId: m.id, x: dx, y: dy, splashRadius, weaponId: m.weaponId });
    this.deps.broadcastDetonated({ type: 'missile_detonated', missileId: m.id, x: dx, y: dy, splashRadius, weaponId: m.weaponId }, m.ownerId);
  }

  /** Apply splash damage + queue an impulse for the worker. */
  private applySplash(
    m: MissileRecord,
    targetId: string,
    isPrimary: boolean,
    detX: number,
    detY: number,
    tgtX: number,
    tgtY: number,
    dist2: number,
  ): void {
    const def = m.weaponDef;
    const distRaw = Math.sqrt(dist2);
    const dist = distRaw < def.splashFalloffMin ? def.splashFalloffMin : distRaw;
    // Inverse-square falloff. At dist = splashFalloffMin → 1.0; at
    // dist = splashRadius → (splashFalloffMin/splashRadius)². The struck
    // target takes 1.0: its centre distance says nothing about the hit.
    const falloffDist = isPrimary ? def.splashFalloffMin : dist;
    const falloff = (def.splashFalloffMin / falloffDist) * (def.splashFalloffMin / falloffDist);
    const baseDamage = def.damage * falloff;
    const damage = isPrimary ? baseDamage + def.directImpulseBonus : baseDamage;
    this.deps.applyDamage(targetId, m.ownerId, damage, detX, detY);
    // Impulse vector: from detonation toward target. At dist=0 (rare —
    // covered by splashFalloffMin clamp) we'd otherwise divide by zero;
    // the clamp handles that.
    const invDist = 1 / dist;
    let nx = (tgtX - detX) * invDist;
    let ny = (tgtY - detY) * invDist;
    if (!isFinite(nx) || !isFinite(ny)) { nx = 0; ny = 0; }
    const impulseMag = def.splashImpulse * falloff;
    this.pendingImpulses.push({
      targetId,
      fx: nx * impulseMag,
      fy: ny * impulseMag,
    });
  }

  /** Release the missile at `liveIndices[i]` (swap-pop). */
  private releaseAtPos(i: number): void {
    const idx = this.liveIndices[i]!;
    const rec = this.pool[idx]!;
    rec.alive = false;
    rec.lockedTargetId = null;
    rec.lockedKind = null;
    rec.isHostile = null; // drop the captured closure (don't pin owner state)
    // Swap-pop.
    const last = this.liveIndices.length - 1;
    if (i !== last) this.liveIndices[i] = this.liveIndices[last]!;
    this.liveIndices.pop();
    this.freeIndices.push(idx);
  }
}

const EMPTY_IMPULSE_ARRAY: readonly PendingImpulse[] = Object.freeze([]);

/** Exposed for tests + dev tools. */
export const MISSILE_POOL_CAPACITY = POOL_CAPACITY;
