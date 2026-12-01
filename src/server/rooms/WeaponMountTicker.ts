/**
 * Per-tick weapon-mount aim updater.
 *
 * Owns the per-mount target-pick + slew state for every ship + drone:
 *   - `playerMountAngles` / `droneMountAngles` — Float32Array of slewed
 *     arc-local angles, indexed by mount-catalogue order.
 *   - `playerSlotTargets` / `droneSlotTargets` — sticky pickTarget
 *     prevTargetId hysteresis (10 % distance via STICKY_HYSTERESIS_FACTOR).
 *   - `droneMountTargetsScratch` — pooled
 *     MountTargetView arrays, rebuilt once per tick and shared across all
 *     shooters that tick.
 *
 * Composes the pure `pickTarget` / `rotateMountToward` helpers from
 * `@core/ai/WeaponMountController` (the canonical single-write-path per
 * src/core/CLAUDE.md "WeaponMountController contract"). Reads SAB poses
 * for drones (where the kinematic body is live in the worker) and
 * `shipPoseCache` for players (where the main thread already cached the
 * pose from the SAB at the top of the tick).
 *
 * Server-side single write path for mount angles (Invariant #12). The
 * client's `tickLocalMountAim` is the matching client-side single
 * writer; both call into the same pure controller for determinism.
 */

import {
  pickTarget,
  rotateMountToward,
  wrapPi,
  type MountTargetView,
} from '../../core/ai/WeaponMountController.js';

import { mountTargetReach, mountWeaponReach, hasTurretFireControl } from '../../core/combat/mountReach.js';
import { mountLineClear, mountClassPriority, NEVER_PRIORITY, ORDNANCE_TARGET_CLASS } from '../../core/combat/mountTargeting.js';
import { burstOpen, hasPointDefence, isOrdnanceOnlyWeapon, ORDNANCE_LOCK_SECS } from '../../core/combat/pointDefence.js';
import { CapitalTargetList } from './capitalTargetList.js';
import { PilotPdFire, type SpawnRound } from './pilotPointDefence.js';
import type { MissileNearVisitor } from './MissileSimulation.js';
import { turretShotBears, leadArcBearing, mountCanEngage } from '../../core/combat/mountFireControl.js';
import { getWeapon, type WeaponId } from '../../core/combat/WeaponCatalogue.js';
import { shipShotMuzzle } from '../../core/combat/muzzle.js';
import { newLock, stepLock, type LockEntry } from '../../core/combat/lockState.js';
import type { LockInputs } from '../../core/combat/lockTime.js';
import { LOCK_TUNING, sensorFor } from '../../shared-types/combat/lockProfile.js';
import { structureLockSecs } from './structureLockSecs.js';
import { BlockedLineHold } from './BlockedLineHold.js';
import { turretKeeps, turretSees, visitTurretLocks } from './turretSight.js';

import {
  DEFAULT_SHIP_KIND,
  getShipKind,
  type ShipKind,
  type ShipKindId,
  type WeaponMount,
} from '../../shared-types/shipKinds.js';
import {
  SLOT_X_OFF,
  SLOT_Y_OFF,
  SLOT_VX_OFF,
  SLOT_VY_OFF,
  SLOT_ANGLE_OFF,
  slotBase,
} from '../../shared-types/sabLayout.js';
import type { ShipState } from './schema/SectorState.js';
import { NOT_CHARGING, chargeDone, cappedChargeTicks } from '../../core/combat/mountCharge.js';

/** Narrow view of the per-tick cached player pose the room maintains. */
export interface ShipPose {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
}

/** Narrow view of the swarm-registry record the ticker needs. */
export interface SwarmRecord {
  id: string;
  slot: number;
  kind: number;
  shipKind?: ShipKindId | null;
}

/** Narrow view of `swarmRegistry` the ticker iterates. */
export interface SwarmRecordSource {
  all(): Iterable<SwarmRecord>;
  size(): number;
}

/** Narrow view of `aiController` for hostility-filter lookup. */
export interface BehaviourLookup {
  getBehaviour(entityId: string): unknown;
}

/** Narrow view of the per-player slot map the ticker reads. */
export interface PlayerSlotSource {
  size: number;
  // Iterable [playerId, _] pairs — same shape as Map<string, number>.
  [Symbol.iterator](): IterableIterator<[string, number]>;
}

export interface WeaponMountTickerDeps {
  /** SAB Float32 view — drones read pose from here, slot-indexed. */
  sabF32: Float32Array;
  /** Iterable of `[playerId, slot]` (i.e. the `playerToSlot` Map). */
  playerToSlot: PlayerSlotSource;
  /** Source for swarm records (drones; asteroids are filtered out by kind). */
  swarmRegistry: SwarmRecordSource;
  /** Per-tick cached player poses (already SAB-read at top of update()). */
  shipPoseCache: Map<string, ShipPose>;
  /** Returns the active ShipState for a playerId or undefined for lingering/missing. */
  getActiveShip: (playerId: string) => ShipState | undefined;
  /** Hostility ledger lookup — driven by `markHostile`/`purgeHostility`. */
  aiController: BehaviourLookup;
  /** Drone hull health, keyed by swarm id — for health-weighted player aim
   *  (Part C). Same source as the snapshot `hp` percent, so the predicted
   *  client aim (which reads the synced `hp`) and this server aim agree.
   *  LAZY accessor: the backing map (shieldHullRouter.swarmHealth) is built
   *  AFTER this ticker in SectorRoom's constructor, so resolve it per-tick. */
  swarmHealth: () => Map<string, number>;
  /** Resolves the active-slot mount list for a kind (composes mountGeometry).
   *  Used by the DRONE path (drones never carry activated latent mounts). */
  resolveSlotMounts: (kind: ShipKind, slotId?: string) => ReadonlyArray<WeaponMount>;
  /** WS-B3 — the PLAYER's full per-instance mount list `[...kind.mounts,
   *  ...activated latent]` (the `mountAngles[]` index space — base mounts keep
   *  catalogue indices, activated append). Reads `ship.mounts`. */
  resolveInstanceMounts: (ship: ShipState) => ReadonlyArray<WeaponMount>;
  /** WS-B3 — the PLAYER's FIRING mount set `[...active-slot, ...activated]` —
   *  only these aim at the target; every other instance mount slews to base.
   *  Reads `ship.mounts` + the active slotId. */
  resolveInstanceFireMounts: (ship: ShipState) => ReadonlyArray<WeaponMount>;
  /** Capital fire control (plan prancy-squishing-donut Phase 3). The current
   *  server tick, for per-mount reload timing. Optional: absent ⇒ no turret
   *  fire control (unit harnesses that only test aim). */
  currentTick?: () => number;
  /** Called when a pilot's turret state is cleared (leave, respawn, evict). */
  onClearPlayer?: (playerId: string) => void;
  /** Fire control: the lock target pose for one of the pilot's mounts (false =
   *  none: the mount slews home). Absent (aim-only unit harnesses) ⇒ none. */
  aimTargetFor?: (playerId: string, mountId: string, out: { x: number; y: number; vx: number; vy: number }) => boolean;
  /** Owner decision 2026-11-12: visit every pilot's SPECTATE-PARKED hull
   *  (LINGERING, no active hull) under the PILOT's id, so drone turrets and
   *  capital turrets keep engaging it (their `hostileTo` and NPC locks are
   *  keyed by pilot). Absent ⇒ ACTIVE hulls only (unit harnesses). */
  visitParkedPilotHulls?: (
    visit: (pid: string, x: number, y: number, vx: number, vy: number, kindId: string, angle: number, shieldUp: boolean) => void,
  ) => void;
  /** Fire ONE mount of a capital drone along its barrel (the resolver reads
   *  the slewed angle). Called only when that mount is on target, in reach
   *  and reloaded. Returns false when the shot was refused (the ship's energy
   *  pool can't pay): the reload is then not spent. 'killed' = it fired and
   *  destroyed what it hit (starts the weapon's `followThroughTicks`; the hit
   *  point is written to `killAt`). `from`: the hull pose it was aimed from (`AiFireResolver.fireMount`). */
  fireDroneMount?: (
    droneId: string, mountIdx: number, targetId?: string, killAt?: { x: number; y: number }, from?: { x: number; y: number; angle: number },
  ) => boolean | 'killed' | void;
  /** Fire control (PR 1d slice 2): true ⇒ the capital holds no COMPLETED
   *  lock on this mount's target (a pilot), so the mount aims but holds fire
   *  (reload not spent). Absent ⇒ never blocked (unit harnesses). */
  fireBlocked?: (droneId: string, targetId: string) => boolean;
  /** NPC line of fire (friendly fire slice 2): true ⇒ a FRIENDLY body lies on
   *  this turret's shot from its muzzle (fx, fy) along unit (dx, dy) for
   *  `maxDist` (to the target), so it holds fire this tick: it keeps aiming,
   *  the lock stays and the reload is not spent. Absent ⇒ never blocked.
   *  With `weaponId` (mount `mountIdx`), a beam or slug also holds on a line
   *  blocked by any solid body for the tolerance (`BlockedLineHold`). */
  lineOfFireBlocked?: (
    droneId: string, targetId: string, fx: number, fy: number, dx: number, dy: number, maxDist: number, weaponId?: WeaponId, mountIdx?: number,
  ) => boolean;
  /** Structures hostile to the drones this tick (the AI's structure target
   *  set, built once per tick by the room). Capital turrets engage them too,
   *  each under its own turret lock (`tickCapitalMounts`). Absent ⇒ pilots
   *  only. */
  hostileStructures?: () => ReadonlyArray<{ readonly id: string; readonly x: number; readonly y: number; readonly radius: number }>;
  /** testMode `lockTimeCapS` (room option): no capital-turret lock on a
   *  structure takes longer than this many seconds while in reach (0 = the
   *  first tick). Absent / undefined = the lock rules unchanged. */
  lockTimeCapS?: () => number | undefined;
  /** testMode `chargeTicksCap` (room / join option): no capital-turret
   *  charge lasts longer than this many ticks (0 = the shot goes on the next
   *  tick it may). Undefined = each weapon's own `chargeTicks`. */
  chargeTicksCap?: () => number | undefined;
  /** testMode `traverseTicksCap` (room / join option): no capital turret
   *  takes longer than this many ticks to train across a full turn (0 = it
   *  snaps onto its bearing). Undefined = each mount's own `rotationSpeed`. */
  traverseTicksCap?: () => number | undefined;
  /** Visit every missile in flight (plan ordnance 1b): point-defence mounts'
   *  candidates (`CapitalTargetList`). Absent ⇒ no ordnance targets. */
  visitOrdnance?: (visit: MissileNearVisitor) => void;
  /** Spawn a round: a pilot hull's point defence fires on its own through it. Absent ⇒ none. */
  spawnServerProjectile?: SpawnRound;
  /** Sensors S3b (#19): the shooter's side sees contact `targetId` (`SensorSubsystem.trackableOn`;
   *  `turretSight.ts`): no GONE pick, hold or lock build. Absent ⇒ always. */
  trackable?: (shooterId: string, targetId: string) => boolean;
}


/** A mount that is not charging: the shared sentinel (`core/combat/mountCharge.ts`). */
export { NOT_CHARGING };

/**
 * THE per-mount charge store (plan step 6): for each AI ship, the server tick
 * each mount began charging, or `NOT_CHARGING`, indexed like the ship's slot
 * mounts (`resolveSlotMounts`). Capital turrets (`tickCapitalMounts`) and the
 * AI salvo path (`AiFireResolver`) both read and write it; the snapshot's
 * `drones[].chargingMask` / `chargeStartTick` read it. One Int32Array per
 * ship, made on its first charge and reused (#14); `forget` on removal (a
 * dead ship's charge never fires).
 */
export class MountCharges {
  readonly starts = new Map<string, Int32Array>();

  /** The ship's start array, made (all idle) on first use or a size change. */
  startsFor(droneId: string, n: number): Int32Array {
    let a = this.starts.get(droneId);
    if (!a || a.length !== n) { a = new Int32Array(n).fill(NOT_CHARGING); this.starts.set(droneId, a); }
    return a;
  }

  /** Bit i set ⇔ mount i is charging (or holding a completed charge).
   *  Mounts past bit 30 are not reported. */
  mask(droneId: string): number {
    const a = this.starts.get(droneId);
    if (a === undefined) return 0;
    let m = 0;
    for (let i = 0; i < a.length && i < 31; i++) if (a[i]! !== NOT_CHARGING) m |= 1 << i;
    return m;
  }

  /** The earliest start tick among the ship's charging mounts, or
   *  `NOT_CHARGING` when none charges. */
  startTick(droneId: string): number {
    const a = this.starts.get(droneId);
    if (a === undefined) return NOT_CHARGING;
    let t = NOT_CHARGING;
    for (let i = 0; i < a.length; i++) {
      const s = a[i]!;
      if (s !== NOT_CHARGING && (t === NOT_CHARGING || s < t)) t = s;
    }
    return t;
  }

  /**
   * Each charging mount's start as ticks after `base` (the earliest start,
   * `startTick`), one per set bit of `mask`, lowest bit first, into `out`
   * (length set). Returns false (and leaves `out` empty) when every
   * charging mount began on `base`: the snapshot then omits the offsets.
   * Clamped to u16. Alloc-free.
   */
  offsetsInto(droneId: string, base: number, out: number[]): boolean {
    out.length = 0;
    const a = this.starts.get(droneId);
    if (a === undefined) return false;
    let any = false;
    let k = 0;
    for (let i = 0; i < a.length && i < 31; i++) {
      const s = a[i]!;
      if (s === NOT_CHARGING) continue;
      let off = s - base;
      if (off < 0) off = 0;
      else if (off > 65_535) off = 65_535;
      if (off !== 0) any = true;
      out[k++] = off;
    }
    if (!any) out.length = 0;
    return any;
  }

  /** The ship left the world (death, eviction, shed): drop its charges. */
  forget(droneId: string): void {
    this.starts.delete(droneId);
  }

  /** The ship's key moved (an AI pilot took or gave back its controls): its
   *  charges go with it, so a charge in progress carries on. */
  moved(from: string, to: string): void {
    const a = this.starts.get(from);
    this.starts.delete(from);
    if (a !== undefined) this.starts.set(to, a);
    else this.starts.delete(to);
  }
}

const DT_SEC = 1 / 60;
/** The on-target rules live with the shared fire control (plan
 *  coastal-defences: capitals and defence structures use one set);
 *  re-exported for existing callers. */
export { TURRET_FIRE_TOLERANCE, TURRET_FIRE_MISS } from '../../core/combat/mountFireControl.js';
/** A capital turret searches for a new target this often (ticks), staggered. */
export const RETARGET_TICKS = 30;
/** ...and keeps aiming at a target it briefly can't engage for this long. */
export const TARGET_HOLD_TICKS = 60;

export class WeaponMountTicker {
  /** Per-mount slewed arc-local angles, keyed by playerId. */
  readonly playerMountAngles = new Map<string, Float32Array>();
  /** Per-drone equivalent. Allocated lazily — drones with all-static
   *  mounts (legacy fighter/scout/heavy) never get an entry. */
  readonly droneMountAngles = new Map<string, Float32Array>();
  /** Blocked-line hold timers per shooter key and mount (pilots, hulls, drones, structures; fire-control.md). */
  readonly lineHold = new BlockedLineHold();
  /** Sticky targetId per shooter (for pickTarget hysteresis). */
  readonly playerSlotTargets = new Map<string, string | null>();

  readonly droneSlotTargets = new Map<string, string | null>();
  /** Capital fire control: last fire tick per mount, keyed by drone id. */
  readonly droneMountReload = new Map<string, Int32Array>();
  /** Per-mount charge state beside the reload (plan step 6): the ONE charge
   *  store, shared with `AiFireResolver`. */
  readonly charges = new MountCharges();

  /** Pooled per-tick player candidates (rebuilt by tickDrone). Logical-length
   *  over physical slot (plan: quirky-rabbit, Phase 5): slots are reused and
   *  `targets.length = n` truncates, so no literal per candidate per tick. */
  private readonly droneMountTargetsScratch: MountTargetView[] = [];
  /** Ship kind of each droneMountTargetsScratch entry (same index). */
  private readonly droneTargetKinds: string[] = [];
  /** Capitals: tick each mount last could engage its target, keyed by drone id. */
  readonly droneMountLastOk = new Map<string, Int32Array>();
  /** Capitals: each mount's current target id, keyed by drone id. */
  readonly droneMountTargetIds = new Map<string, (string | null)[]>();
  /** Capitals: the tick each mount's kill follow-through ends (it aims at the
   *  kill point and fires through it while `tick <` this), keyed by drone
   *  id. Made once per drone, reused (#14). */
  readonly droneMountFollowUntil = new Map<string, Int32Array>();
  /** Capitals: each mount's follow-through KILL POINT (where the killing beam
   *  hit; x at 2i, y at 2i+1), keyed by drone id. Made once per drone (#14). */
  readonly droneMountFollowPoint = new Map<string, Float64Array>();
  /** `fireDroneMount`'s kill-point scratch (#14). */
  private readonly killAt = { x: 0, y: 0 };
  /** The hull pose a capital's mounts aim from this tick: every shot leaves from it (#14). */
  private readonly shotFrom = { x: 0, y: 0, angle: 0 };

  /** tickDrone's candidate count while the parked-hull visitor appends. */
  private targetCount = 0;
  /** Append one spectate-parked pilot hull to this tick's candidates. Bound
   *  once (#14). */
  private readonly addParkedTarget = (
    pid: string, x: number, y: number, vx: number, vy: number, kindId: string, angle: number, shieldUp: boolean,
  ): void => {
    const n = this.targetCount;
    WeaponMountTicker.writeTargetSlot(this.droneMountTargetsScratch, n, pid, x, y, vx, vy);
    WeaponMountTicker.writeTargetShape(this.droneMountTargetsScratch[n]!, kindId, angle, shieldUp, 0);
    this.droneTargetKinds[n] = kindId;
    this.targetCount = n + 1;
  };

  /** An AI pilot's aim point this tick (reused, #14). */
  private readonly _aimPoint = { x: 0, y: 0 };

  /** Fire control: reused lock-target pose (alloc-free, #14). */
  private readonly _fcTarget = { x: 0, y: 0, vx: 0, vy: 0 };

  /** Capitals' candidates this tick: pilots, hostile structures, missiles. */
  private readonly capList = new CapitalTargetList();
  /** Pilot hulls' point defence: missiles only (the same list, no pilots), the trigger, and the hull in the pass. */
  private readonly pdList = new CapitalTargetList();
  private readonly pdFire = new PilotPdFire((o, x, y, vx, vy, dm, r, mt, w) => this.deps.spawnServerProjectile?.(o, x, y, vx, vy, dm, r, mt, w));
  private pdShip: ShipState | null = null;
  /** Capitals: each turret's own lock on a STRUCTURE target, keyed by drone
   *  id (made once per drone, reused). */
  readonly droneMountLocks = new Map<string, LockEntry[]>();
  /** Sensors S3b: every completed capital-turret lock, for `SensorSubsystem.beat`. */
  forEachLocked(v: { lockedOn(lockerId: string, targetId: string): void }): void { visitTurretLocks(this.droneMountLocks, v); }
  /** Reused lock-time inputs (#14). */
  private readonly lockIn: LockInputs = {
    refSize: 1, tracking: 1, reach: 1, sensor: 1, pilotSpeed: 1, signature: 1, dx: 0, dy: 0, dvx: 0, dvy: 0,
  };

  /** Acquire-or-create a MountTargetView slot. Subsequent calls
   *  overwrite the SAME instance, eliminating per-tick literal allocs.
   *
   *  The MountTargetView contract (`src/core/ai/WeaponMountController.ts`)
   *  declares its fields `readonly` so consumers can't mutate the
   *  shared view between picks. We violate that at THIS write site
   *  ONLY — the cast to `MutableMountTargetView` is local; downstream
   *  readers (`pickTarget`) still see the readonly interface and can't
   *  mutate. The consumers also don't retain references past the
   *  tick (verified: `pickTarget` returns `target?.id` upstream of
   *  storage), so the reuse is invisible to them. */
  private static writeTargetSlot(
    arr: MountTargetView[],
    i: number,
    id: string,
    x: number,
    y: number,
    vx: number,
    vy: number,
    health?: number,
    maxHealth?: number,
  ): void {
    type MutableMountTargetView = { -readonly [K in keyof MountTargetView]: MountTargetView[K] };
    const slot = arr[i] as MutableMountTargetView | undefined;
    if (!slot) {
      arr[i] = { id, x, y, vx, vy, health, maxHealth };
      return;
    }
    slot.id = id;
    slot.x = x;
    slot.y = y;
    slot.vx = vx;
    slot.vy = vy;
    // Always assign (reused scratch) so a slot that previously held health
    // doesn't leak a stale value into a target that now has none.
    slot.health = health;
    slot.maxHealth = maxHealth;
  }

  /** Write a view's hit shape for the turrets' hull range gate
   *  (`mountInReach`): a ship's kind, heading and shield, or a circle
   *  `radius` (kindId null). Same local readonly cast as `writeTargetSlot`. */
  private static writeTargetShape(
    v: MountTargetView, kindId: string | null, angle: number, shieldUp: boolean, radius: number,
  ): void {
    const slot = v as { -readonly [K in keyof MountTargetView]: MountTargetView[K] };
    slot.kindId = kindId;
    slot.angle = angle;
    slot.shieldUp = shieldUp;
    slot.radius = radius;
  }

  constructor(private readonly deps: WeaponMountTickerDeps) {}

  /**
   * Compute every player's mount angles for this tick.
   *
   * Lock-to-fire is universal: each mount aims at ITS weapon group's lock
   * target (the first LOCKED one, else the one being acquired, so turrets
   * pre-slew), and a group with no target slews home. There is no player
   * auto-target any more. Same rule as the client's `fcTickMountAngles`
   * (#12/#15). No-op when no players are bound to slots.
   */
  tickPlayer(): void {
    const d = this.deps;
    if (d.playerToSlot.size === 0) return;
    for (const [playerId] of d.playerToSlot) {
      const ship = d.getActiveShip(playerId);
      if (!ship?.alive) continue;
      const pose = d.shipPoseCache.get(playerId);
      if (!pose) continue;
      this.tickHull(playerId, ship, pose);
    }
  }

  /**
   * Slew one hull's mounts toward their group locks (the body of
   * `tickPlayer`). `id` keys both `playerMountAngles` and the
   * `aimTargetFor` dep: a pilot's playerId, or (RTS slice 5) an AI-flown
   * lingering hull's shipInstanceId, so a wingman's turrets aim exactly as a
   * pilot's do. `holdBearing` (an AI-flown fleet hull, ship intent S1): a
   * gun with no target keeps its bearing instead of slewing home. Alloc-free.
   */
  tickHull(id: string, ship: ShipState, pose: { x: number; y: number; angle: number; vx?: number; vy?: number }, holdBearing = false): void {
    const d = this.deps;
    const t = this._fcTarget;
    // WS-B3 — the angle index space is the FULL per-instance list
    // `[...kind.mounts, ...activated]`.
    const mounts = d.resolveInstanceMounts(ship);
    if (mounts.length === 0) return;
    let angles = this.playerMountAngles.get(id);
    if (!angles || angles.length !== mounts.length) {
      angles = new Float32Array(mounts.length);
      this.playerMountAngles.set(id, angles);
    }
    const cosA = Math.cos(pose.angle);
    const sinA = Math.sin(pose.angle);
    for (let i = 0; i < mounts.length; i++) {
      const mount = mounts[i]!;
      if (isOrdnanceOnlyWeapon(mount.weaponId)) continue; // point defence aims on its own (below)
      if (!d.aimTargetFor || !d.aimTargetFor(id, mount.id, t)) {
        if (!holdBearing) angles[i] = rotateMountToward(angles[i]!, 0, mount, DT_SEC);
        continue;
      }
      const mx = pose.x + (mount.localX * cosA - mount.localY * sinA);
      const my = pose.y + (mount.localX * sinA + mount.localY * cosA);
      const bearing = Math.atan2(-(t.x - mx), t.y - my);
      angles[i] = rotateMountToward(angles[i]!, wrapPi(bearing - pose.angle - mount.baseAngle), mount, DT_SEC);
    }
    // Point defence is automatic on every hull: the capitals' PD-only pass, whatever the pilot locks.
    if (d.currentTick === undefined || d.spawnServerProjectile === undefined || !hasPointDefence(mounts)) return;
    const pd = this.pdList.build(d.currentTick(), NO_VIEWS, NO_KINDS, undefined, d.visitOrdnance);
    this.pdShip = ship;
    this.tickCapitalMounts(id, getShipKind(ship.kind), mounts, pose.vx ?? 0, pose.vy ?? 0, pose.x, pose.y, pose.angle, pd, NEVER_HOSTILE, true, this.pdList, this.playerMountAngles);
    this.pdShip = null;
  }

  /**
   * Compute every drone's mount angles for this tick.
   *
   * Mirrors `tickPlayer` but iterates the swarm registry: each drone
   * whose ship-kind has at least one rotating mount runs `pickTarget`
   * (with player ships as candidates, filtered through the drone's
   * `hostileTo` set via `aiController.getBehaviour`), then slews each
   * mount toward the picked bearing via `rotateMountToward`.
   *
   * Drones whose kind has no rotating mounts (legacy fighter/scout/
   * heavy — single 'forward' mount with zero arc) are skipped entirely;
   * their `droneMountAngles` entry is never allocated, saving compute
   * and snapshot bytes (the wire field is omitted for empty arrays).
   *
   * Hostility model: only players the drone has been damaged by are in
   * view. A drone with no hostile players slews its mounts back toward
   * 0 (forward).
   */
  tickDrone(): void {
    const d = this.deps;
    if (d.swarmRegistry.size() === 0) return;

    // Build the player candidate list once per tick (shared across all
    // drones). Logical-length over physical slot as above.
    const targets = this.droneMountTargetsScratch;
    let count = 0;
    // Liveness (#17): ENGAGEABLE pilot hulls (`isEngageablePilotHull`):
    // ACTIVE alive hulls here, then the spectate-parked LINGERING hulls below.
    for (const [pid] of d.playerToSlot) {
      const ship = d.getActiveShip(pid);
      if (!ship?.alive) continue;
      const pose = d.shipPoseCache.get(pid);
      if (!pose) continue;
      WeaponMountTicker.writeTargetSlot(targets, count, pid, pose.x, pose.y, pose.vx, pose.vy);
      WeaponMountTicker.writeTargetShape(targets[count]!, ship.kind, pose.angle, ship.shield > 0, 0);
      this.droneTargetKinds[count] = ship.kind;
      count++;
    }
    this.targetCount = count;
    d.visitParkedPilotHulls?.(this.addParkedTarget);
    count = this.targetCount;
    targets.length = count;

    for (const rec of d.swarmRegistry.all()) {
      if (rec.kind !== 1) continue; // asteroids: no turrets
      const kindId = rec.shipKind ?? DEFAULT_SHIP_KIND;
      const kind = getShipKind(kindId);
      const mounts = d.resolveSlotMounts(kind);
      // Skip drones whose mounts are all static — they have nothing to
      // slew. This is the common case, so the early bail is the hot
      // path.
      let hasRotatingMount = false;
      for (const m of mounts) {
        if (m.rotationSpeed > 0 && m.arcMax > m.arcMin) {
          hasRotatingMount = true;
          break;
        }
      }
      if (!hasRotatingMount) {
        // Defensive cleanup if a drone's kind ever loses its rotation
        // (catalogue change mid-life — currently impossible).
        if (this.droneMountAngles.has(rec.id)) this.droneMountAngles.delete(rec.id);
        if (this.droneSlotTargets.has(rec.id)) this.droneSlotTargets.delete(rec.id);
        continue;
      }

      const b = slotBase(rec.slot);
      const droneX = d.sabF32[b + SLOT_X_OFF]!;
      const droneY = d.sabF32[b + SLOT_Y_OFF]!;
      const droneAngle = d.sabF32[b + SLOT_ANGLE_OFF]!;

      // Hostility filter — same source of truth as HostileDroneBehaviour.
      // The behaviour instance lives inside `AiController`; query via
      // the controller's accessor.
      const behaviour = d.aiController.getBehaviour(rec.id);
      const isHostile = (playerId: string): boolean => {
        if (!behaviour) return false;
        const ho = (behaviour as unknown as { hostileTo?: Set<string> }).hostileTo;
        return ho ? ho.has(playerId) : false;
      };

      // Capitals: every turret picks its own target (review round 2026-11-07).
      const fc = d.fireDroneMount !== undefined && d.currentTick !== undefined;
      const capTargets = fc ? this.capList.build(d.currentTick!(), targets, this.droneTargetKinds, d.hostileStructures?.(), d.visitOrdnance) : targets;
      if (fc && hasTurretFireControl(kind)) {
        this.tickCapitalMounts(rec.id, kind, mounts, d.sabF32[b + SLOT_VX_OFF]!, d.sabF32[b + SLOT_VY_OFF]!, droneX, droneY, droneAngle, capTargets, isHostile);
        continue;
      }
      // A point-defence mount on a hull without turret fire control (the
      // missile frigate) fires on its own at missiles; the rest aim with the pilot.
      const pdOnly = fc && hasPointDefence(mounts);
      if (pdOnly) this.tickCapitalMounts(rec.id, kind, mounts, d.sabF32[b + SLOT_VX_OFF]!, d.sabF32[b + SLOT_VY_OFF]!, droneX, droneY, droneAngle, capTargets, isHostile, true);

      let angles = this.droneMountAngles.get(rec.id);
      if (!angles || angles.length !== mounts.length) {
        angles = new Float32Array(mounts.length);
        this.droneMountAngles.set(rec.id, angles);
      }

      // The AI pilot's own fight first (owner 2026-11-14: "The turrets also
      // aren't turning to shoot the direction they do"): its guns fire down
      // their barrels (AiFireResolver), so its turrets must train on the
      // lead point it is shooting at, whatever the target is (a pilot,
      // another faction's ship, a structure). Only hostile PILOTS were
      // candidates here, so in a ship-vs-ship fight the turrets sat at rest
      // while the pilot fired.
      const aim = this._aimPoint;
      const pilotAim = behaviour as { aimPoint?: (out: { x: number; y: number }) => boolean } | null | undefined;
      if (pilotAim?.aimPoint?.(aim) === true) {
        this.droneSlotTargets.set(rec.id, null);
        this.slewDroneMounts(angles, mounts, droneX, droneY, droneAngle, aim.x, aim.y, pdOnly);
        continue;
      }

      const prevTargetId = this.droneSlotTargets.get(rec.id) ?? null;
      const target = pickTarget(droneX, droneY, targets, prevTargetId, isHostile, {
        maxDistance: mountTargetReach(kind, mounts),
        reachToHull: true,
      });
      this.droneSlotTargets.set(rec.id, target?.id ?? null);

      if (target === null) {
        for (let i = 0; i < mounts.length; i++) {
          if (!pdOnly || !isOrdnanceOnlyWeapon(mounts[i]!.weaponId)) angles[i] = rotateMountToward(angles[i]!, 0, mounts[i]!, DT_SEC);
        }
        continue;
      }

      this.slewDroneMounts(angles, mounts, droneX, droneY, droneAngle, target.x, target.y, pdOnly);
    }
  }

  /** Slew every mount of a drone at (x, y, ang) toward world point (tx, ty)
   *  (`skipPd`: not its point-defence mounts, which aim on their own). */
  private slewDroneMounts(
    angles: Float32Array, mounts: ReadonlyArray<WeaponMount>, x: number, y: number, ang: number, tx: number, ty: number, skipPd = false,
  ): void {
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    for (let i = 0; i < mounts.length; i++) {
      const mount = mounts[i]!;
      if (skipPd && isOrdnanceOnlyWeapon(mount.weaponId)) continue;
      const mountWorldX = x + (mount.localX * cosA - mount.localY * sinA);
      const mountWorldY = y + (mount.localX * sinA + mount.localY * cosA);
      const worldBearing = Math.atan2(-(tx - mountWorldX), ty - mountWorldY);
      const mountLocalBearing = wrapPi(worldBearing - ang - mount.baseAngle);
      angles[i] = rotateMountToward(angles[i]!, mountLocalBearing, mount, DT_SEC);
    }
  }

  /** Can this capital mount engage target t right now? Hostile, in reach, in
   *  arc, a clear line of fire and slow enough across its sights to track. */
  private canEngage(
    kind: ShipKind, mount: WeaponMount, t: MountTargetView, mx: number, my: number, ang: number,
    reach: number, selfVx: number, selfVy: number, hostile: boolean,
  ): boolean {
    if (!hostile) return false;
    const dx = t.x - mx, dy = t.y - my;
    // Reach (mount to the target's hull), arc and tracking: the shared fire
    // control (structures use it too).
    if (!mountCanEngage(mount, ang, dx, dy, reach, t.vx - selfVx, t.vy - selfVy, t)) return false;
    return mountLineClear(kind, mount, wrapPi(Math.atan2(-dx, dy) - ang));
  }

  /**
   * Capital turret fire control (review round 2026-11-07). Every mount picks
   * its OWN target: the hostile its size prefers most (mains: capitals;
   * secondaries: sub-capitals and small capitals; AA: small craft), among
   * those within its gun's reach, inside its arc, on a line of fire that
   * leaves the hull outwards, and slow enough across its sights to track. It leads that target with its own shell speed, and fires
   * on its own reload when on target. Sticky: a mount keeps its target while
   * it stays valid. Alloc-free after the first tick per drone (#14).
   */
  private tickCapitalMounts(
    droneId: string, kind: ShipKind, mounts: ReadonlyArray<WeaponMount>, selfVx: number, selfVy: number,
    x: number, y: number, ang: number, targets: MountTargetView[], isHostile: (id: string) => boolean, pdOnly = false,
    list = this.capList, angleMap = this.droneMountAngles,
  ): void {
    const d = this.deps;
    const n = mounts.length;
    let angles = angleMap.get(droneId);
    if (!angles || angles.length !== n) { angles = new Float32Array(n); angleMap.set(droneId, angles); }
    let per = this.droneMountTargetIds.get(droneId);
    if (!per || per.length !== n) { per = new Array<string | null>(n).fill(null); this.droneMountTargetIds.set(droneId, per); }
    let reload = this.droneMountReload.get(droneId);
    if (!reload || reload.length !== n) { reload = new Int32Array(n).fill(-1_000_000); this.droneMountReload.set(droneId, reload); }
    let lastOk = this.droneMountLastOk.get(droneId);
    if (!lastOk || lastOk.length !== n) { lastOk = new Int32Array(n); this.droneMountLastOk.set(droneId, lastOk); }
    let locks = this.droneMountLocks.get(droneId);
    if (!locks || locks.length !== n) { locks = Array.from({ length: n }, () => newLock('', true)); this.droneMountLocks.set(droneId, locks); }
    let follow = this.droneMountFollowUntil.get(droneId);
    if (!follow || follow.length !== n) { follow = new Int32Array(n); this.droneMountFollowUntil.set(droneId, follow); }
    let followPt = this.droneMountFollowPoint.get(droneId);
    if (!followPt || followPt.length !== 2 * n) { followPt = new Float64Array(2 * n); this.droneMountFollowPoint.set(droneId, followPt); }
    const sensor = sensorFor(kind);
    const tick = d.currentTick!();
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const from = this.shotFrom; from.x = x; from.y = y; from.angle = ang;
    const cls = list.cls;
    const sig = list.sig;
    for (let i = 0; i < n; i++) {
      const mount = mounts[i]!;
      if (pdOnly && !isOrdnanceOnlyWeapon(mount.weaponId)) continue;
      const mx = x + (mount.localX * cosA - mount.localY * sinA);
      const my = y + (mount.localX * sinA + mount.localY * cosA);
      const reach = mountWeaponReach(mount);
      // Follow-through: its last shot killed, so it burns on through the kill point.
      if (tick < follow[i]!) {
        this.followThrough(droneId, kind, mount, i, angles, reload, tick, mx, my, ang, reach, followPt[2 * i]!, followPt[2 * i + 1]!);
        continue;
      }
      // STICKY (user, 2026-11-07: "don't constantly retarget"): a turret
      // re-checks only its own target each tick. If that target briefly can't
      // be engaged it keeps aiming at it for TARGET_HOLD_TICKS before letting
      // go. It searches every RETARGET_TICKS, staggered across mounts: with
      // no target for the best (priority, distance); holding one, only for a
      // STRICTLY preferred class (a battery that turned hostile after the
      // turret settled on a fighter: coastal-duel, owner 2026-11-14), so a
      // turret never hops between targets of its preferred class.
      let best = -1;
      let engageable = false;
      const prev = per[i];
      if (prev !== null) {
        for (let j = 0; j < targets.length; j++) if (targets[j]!.id === prev) { best = j; break; }
        // Sensors S3b: a held contact gone off the picture is let go, unless locked.
        if (best >= 0 && !turretKeeps(d.trackable, droneId, locks[i]!, targets[best]!.id, cls[best])) best = -1;
        if (best >= 0) engageable = this.canEngage(kind, mount, targets[best]!, mx, my, ang, reach, selfVx, selfVy, list.hostileTo(best, droneId, isHostile));
        if (engageable) lastOk[i] = tick;
        else if (best < 0 || tick - lastOk[i]! > TARGET_HOLD_TICKS) { best = -1; per[i] = null; }
      }
      const held = best;
      const heldPri = held >= 0 ? mountClassPriority(mount, cls[held]!) : Infinity;
      if (heldPri > 0 && (tick + i * 7) % RETARGET_TICKS === 0) {
        // Search: lowest (priority, distance) among targets it can engage;
        // a held target is beaten only by a better class (bestD2 = -1).
        let bestPri = heldPri, bestD2 = held >= 0 ? -1 : Infinity;
        for (let j = 0; j < targets.length; j++) {
          const t = targets[j]!;
          // Class first: the cheap reject before the engage checks.
          const pri = mountClassPriority(mount, cls[j]!);
          if (pri > bestPri || pri >= NEVER_PRIORITY) continue;
          const dx = t.x - mx, dy = t.y - my;
          const d2 = dx * dx + dy * dy;
          if (pri === bestPri && d2 >= bestD2) continue;
          if (!turretSees(d.trackable, droneId, t.id, cls[j])) continue; // sensors S3b: never a GONE contact
          if (!this.canEngage(kind, mount, t, mx, my, ang, reach, selfVx, selfVy, list.hostileTo(j, droneId, isHostile))) continue;
          // A structure this gun can't lock from here (out of reach, or past
          // `maxSeconds` for a sub-capital gun, by the shared ship lock rules)
          // is no target for it: lock to fire. A heavy gun locks a small
          // structure slowly, never impossibly (owner 2026-11-13).
          if (sig[j]! >= 0 && cls[j] !== ORDNANCE_TARGET_CLASS && !Number.isFinite(structureLockSecs(this.lockIn, mount, reach, sensor, sig[j]!, t, mx, my, selfVx, selfVy, d.lockTimeCapS?.()))) continue;
          bestPri = pri; bestD2 = d2; best = j;
        }
        if (best >= 0 && best !== held) { engageable = true; lastOk[i] = tick; }
      }
      const lock = locks[i]!;
      if (best < 0) {
        per[i] = null;
        if (lock.target !== '') resetLock(lock, '');
        angles[i] = rotateMountToward(angles[i]!, 0, mount, this.traverseDt(mount));
        // A 'locked-direction' charge fires when it completes, target or not;
        // a 'when-bearing' one holds until the gun bears on a target again.
        this.releaseLockedCharge(droneId, i, mount, tick, reload);
        continue;
      }
      const t = targets[best]!;
      per[i] = t.id;
      // A structure target: this turret builds its own lock on it while it
      // trains (the shared lock rules: its size profile, the hull's sensor).
      // A pilot target is gated below by the capital's NPC lock on them.
      let structLocked = false;
      if (sig[best]! >= 0) {
        if (lock.target !== t.id) resetLock(lock, t.id);
        if (lock.stage === 'locked') structLocked = true;
        else {
          const secs = cls[best] === ORDNANCE_TARGET_CLASS ? ORDNANCE_LOCK_SECS // a missile: a short fixed lock
            : structureLockSecs(this.lockIn, mount, reach, sensor, sig[best]!, t, mx, my, selfVx, selfVy, d.lockTimeCapS?.());
          const ev = stepLock(lock, DT_SEC, secs, secs * LOCK_TUNING.failsafeMul, LOCK_TUNING.lostGraceSeconds, LOCK_TUNING.decayMul, turretSees(d.trackable, droneId, t.id, cls[best])); // sensors S3b
          if (ev === 'dropped') resetLock(lock, t.id);
          structLocked = ev === 'locked';
        }
      } else if (lock.target !== '') resetLock(lock, '');
      // First-order intercept with this gun's shell speed (shells inherit the
      // hull's velocity, so lead on the RELATIVE velocity).
      const w = getWeapon(mount.weaponId);
      const dx = t.x - mx, dy = t.y - my;
      const dist = Math.hypot(dx, dy);
      const want = leadArcBearing(dx, dy, t.vx - selfVx, t.vy - selfVy, w.mode === 'hitscan' ? 0 : w.speed, ang, mount.baseAngle);
      angles[i] = rotateMountToward(angles[i]!, want, mount, this.traverseDt(mount));
      // Charge-up (plan step 6): the turret keeps tracking while it charges.
      // 'locked-direction' fires the moment the charge completes; a charging
      // 'when-bearing' gun waits out the charge, then fires through the
      // normal gates below (held while they fail).
      if (this.releaseLockedCharge(droneId, i, mount, tick, reload)) continue;
      const chargeT = w.chargeTicks ?? 0;
      const chargeStarts = chargeT > 0 ? this.charges.startsFor(droneId, n) : null;
      const charging = chargeStarts !== null && chargeStarts[i]! !== NOT_CHARGING;
      if (charging && !chargeDone(chargeStarts[i]!, tick, this.chargeTicksOf(chargeT))) continue;
      if (!engageable) continue; // held through a brief loss: aim, don't fire
      if (!charging && (tick - reload[i]! < w.cooldownTicks || !burstOpen(w, tick, i))) continue;
      // Fires the moment a barrel ray hits its shield or hull (`turretShotBears`).
      const lead = w.mode === 'hitscan' ? 0 : dist / w.speed;
      if (!turretShotBears(want, angles[i]!, dist, t, t.x + (t.vx - selfVx) * lead, t.y + (t.vy - selfVy) * lead,
        mx, my, ang + mount.baseAngle + angles[i]!, shipShotMuzzle(kind, mount, true), 2 * dist + 1_000)) continue;
      if (!mountLineClear(kind, mount, mount.baseAngle + angles[i]!)) continue;
      // Lock-to-fire: each turret needs a completed lock on ITS own target:
      // the capital's lock for a pilot (a lock on another pilot doesn't
      // license this one), the turret's own lock for a structure.
      if (sig[best]! >= 0 ? !structLocked : d.fireBlocked?.(droneId, t.id)) continue;
      // Line of fire: hold while a friendly (an escort, its own base) is on
      // this barrel's line to the target. Last, so it runs only for a shot
      // that would otherwise go (the cost is per fire candidate).
      // (A point-defence round passes through every hull, so it never holds.)
      if (d.lineOfFireBlocked !== undefined && !isOrdnanceOnlyWeapon(mount.weaponId)) {
        const a = ang + mount.baseAngle + angles[i]!;
        const ndx = -Math.sin(a), ndy = Math.cos(a);
        const muzzle = shipShotMuzzle(kind, mount, true);
        if (d.lineOfFireBlocked(droneId, t.id, mx + ndx * muzzle, my + ndy * muzzle, ndx, ndy, dist - muzzle, mount.weaponId, i)) continue;
      }
      // A charge weapon that is loaded, locked and bearing begins its charge
      // instead of firing (the turret keeps tracking).
      if (chargeStarts !== null && !charging) { chargeStarts[i] = tick; continue; }
      // Energy refused (a player capital's rule): keep the reload (and a
      // completed charge), retry next tick.
      const ps = this.pdShip; // a pilot hull's point defence (tickHull) fires through its own trigger
      const fired = ps !== null ? this.pdFire.fire(droneId, ps, kind, mount, angles[i]!, from, selfVx, selfVy) : d.fireDroneMount!(droneId, i, t.id, this.killAt, from);
      if (fired === false) continue;
      if (chargeStarts !== null) chargeStarts[i] = NOT_CHARGING;
      reload[i] = tick;
      // The shot killed: no slew to a new target; the mount follows through
      // (owner: "the beam should not turn after the kill"). The dead target
      // is dropped now, so the mount searches afresh when the window ends.
      const ft = w.followThroughTicks ?? 0;
      if (fired === 'killed' && ft > 0) {
        follow[i] = tick + ft;
        // Where the killing beam hit: the follow-through aims through it.
        followPt[2 * i] = this.killAt.x; followPt[2 * i + 1] = this.killAt.y;
        // Punch through as the target dies: the killing pulse ended at its
        // hull, so the first full-length pulse fires NEXT tick (the victim is
        // dead by then, so it can't be hit twice), then the normal cadence.
        // Waiting a reload showed the death ~9 frames before the cut.
        reload[i] = tick + 1 - w.cooldownTicks;
        per[i] = null;
        if (lock.target !== '') resetLock(lock, '');
      }
    }
  }

  /**
   * A hull's key moved (its owner took or let go of its controls: playerId
   * <-> shipInstanceId): its turret angles and sticky target go with it, so
   * the turrets carry on from where they point (seamless hand-over). Called
   * only from the room's one "ship key moved" seam.
   */
  shipKeyMoved(from: string, to: string): void {
    const angles = this.playerMountAngles.get(from);
    this.playerMountAngles.delete(from);
    if (angles !== undefined) this.playerMountAngles.set(to, angles);
    else this.playerMountAngles.delete(to);
    this.lineHold.moved(from, to);
    this.charges.moved(from, to); // before clearDrone: a charge carries on
    this.clearDrone(from); // point-defence turret state (re-acquires under the new key)
    if (this.playerSlotTargets.has(from)) {
      this.playerSlotTargets.set(to, this.playerSlotTargets.get(from)!);
      this.playerSlotTargets.delete(from);
    }
  }

  /**
   * One tick of a capital mount's kill follow-through
   * (`WeaponDefBase.followThroughTicks`): the same trigger pull continuing
   * through the dead target's kill point. Each tick the turret aims from its
   * live pivot at that fixed WORLD point (owner: "stay on the kill spot"; a
   * held bearing slid the beam sideways as the capital moved, a hull-relative
   * hold swung it with the hull), training through the one rotation
   * primitive (#12), so its arc and traverse rate bind as always. A pivot
   * within the muzzle length of the point holds the current angle. It fires
   * at its weapon's cadence with no target: an ordinary shot that hits the
   * first thing on its line, else runs its full range. The kill burned a gap
   * the beam's width through the victim (its `killCut` strip,
   * capital-destruction.md "Burned gap"), so down an unmoved line the beam
   * shines through the cut at full length; a piece that drifts back into the
   * line is treated like anything else. No lock or bearing gate (#19: those
   * license acquiring a target, and this shot aims at none, like a completed
   * 'locked-direction' charge); the hull's own deck (`mountLineClear`) and
   * the line-of-fire gate still hold it.
   */
  private followThrough(
    droneId: string, kind: ShipKind, mount: WeaponMount, i: number, angles: Float32Array, reload: Int32Array,
    tick: number, mx: number, my: number, ang: number, reach: number, killX: number, killY: number,
  ): void {
    const d = this.deps;
    const muzzle = shipShotMuzzle(kind, mount, true);
    const kx = killX - mx, ky = killY - my;
    if (kx * kx + ky * ky > muzzle * muzzle) {
      const want = wrapPi(Math.atan2(-kx, ky) - ang - mount.baseAngle);
      angles[i] = rotateMountToward(angles[i]!, want, mount, this.traverseDt(mount));
    }
    if (tick - reload[i]! < getWeapon(mount.weaponId).cooldownTicks) return;
    const local = mount.baseAngle + angles[i]!;
    if (!mountLineClear(kind, mount, local)) return;
    if (d.lineOfFireBlocked !== undefined) {
      const a = ang + local;
      const ndx = -Math.sin(a), ndy = Math.cos(a);
      if (d.lineOfFireBlocked(droneId, '', mx + ndx * muzzle, my + ndy * muzzle, ndx, ndy, reach - muzzle)) return;
    }
    if (d.fireDroneMount!(droneId, i, undefined, undefined, this.shotFrom) === false) return;
    reload[i] = tick;
  }

  /** A 'locked-direction' charge on capital mount i that has completed fires
   *  now, down the barrel, whatever it bears on (true = it fired, or is still
   *  charging: the caller does nothing more with this mount this tick). */
  private releaseLockedCharge(
    droneId: string, i: number, mount: WeaponMount, tick: number, reload: Int32Array,
  ): boolean {
    const starts = this.charges.starts.get(droneId);
    if (starts === undefined || starts[i]! === NOT_CHARGING) return false;
    const w = getWeapon(mount.weaponId);
    if (w.chargeRelease === 'when-bearing') return false;
    if (!chargeDone(starts[i]!, tick, this.chargeTicksOf(w.chargeTicks ?? 0))) return true;
    starts[i] = NOT_CHARGING;
    reload[i] = tick;
    this.deps.fireDroneMount!(droneId, i, undefined, undefined, this.shotFrom);
    return true;
  }

  /** A capital turret's charge length: the weapon's, under the testMode
   *  `chargeTicksCap` when set. */
  private chargeTicksOf(chargeTicks: number): number {
    return cappedChargeTicks(chargeTicks, this.deps.chargeTicksCap?.());
  }

  /** The time step a capital turret trains by this tick: `DT_SEC`, scaled up
   *  under the testMode `traverseTicksCap` so a full turn takes at most that
   *  many ticks (Infinity for 0: it snaps). Never slower than the mount's own. */
  private traverseDt(mount: WeaponMount): number {
    const cap = this.deps.traverseTicksCap?.();
    if (cap === undefined || mount.rotationSpeed <= 0) return DT_SEC;
    if (cap === 0) return Infinity;
    const capped = (2 * Math.PI) / (cap * mount.rotationSpeed);
    return capped > DT_SEC ? capped : DT_SEC;
  }

  /** Cleanup hook: drop all per-player state on leave/transit/death. */
  clearPlayer(playerId: string): void {
    this.playerMountAngles.delete(playerId);
    this.playerSlotTargets.delete(playerId);
    this.lineHold.forget(playerId);
    this.clearDrone(playerId); // point-defence turret state
    this.deps.onClearPlayer?.(playerId);
  }

  /** Cleanup hook: drop all per-drone state on eviction/destroy/shed. */
  clearDrone(droneId: string): void {
    this.droneMountLocks.delete(droneId);
    this.droneMountAngles.delete(droneId);
    this.droneSlotTargets.delete(droneId);
    this.droneMountReload.delete(droneId);
    this.charges.forget(droneId);
    this.droneMountTargetIds.delete(droneId);
    this.droneMountLastOk.delete(droneId);
    this.droneMountFollowUntil.delete(droneId);
    this.droneMountFollowPoint.delete(droneId);
    this.lineHold.forget(droneId);
  }
}

const NO_VIEWS: MountTargetView[] = [];
const NO_KINDS: string[] = [];
const NEVER_HOSTILE = (): boolean => false;

/** Restart lock `e` on `target` (empty = none), in place (#14). */
function resetLock(e: LockEntry, target: string): void {
  e.target = target;
  e.stage = 'acquiring';
  e.progress = 0;
  e.lostFor = 0;
}
