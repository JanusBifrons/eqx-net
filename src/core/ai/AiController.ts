import type {
  IAiNavRoutes,
  IAiBehaviour,
  AiEntity,
  AiEntityPoseOut,
  AiPlayerView,
  AiStructureView,
  AiSwarmView,
  AiWorldView,
  AiFadingList,
  AiInputBits,
  IAiNeighbourQuery,
  AiTickStats,
} from '../contracts/IAiBehaviour.js';
import { AimBoard } from './tactics/fireLanes.js';
import { TargetClaimBoard } from './tactics/targetClaims.js';
import { SquadMoraleBoard } from './pilot/threatWatch.js';
import { AI_INPUT_BOOST } from '../contracts/IAiBehaviour.js';

/**
 * Per-tick fire request emitted by a behaviour. The controller buffers these
 * and exposes them via `drainFireRequests()` so `SectorRoom.update()` can
 * route them through the existing `handleFire()` lag-comp path. This keeps
 * AI authority single-sourced — drones don't get their own projectile path,
 * they use the same one player shots flow through, with an `ai-${id}` shot id.
 */
export interface AiFireRequest {
  shooterId: string;
  dirX: number;
  dirY: number;
  /** The entity the shot is aimed at (the AI target). */
  targetId: string;
  /** Server tick at which the AI declared the shot. */
  tick: number;
  /** The cone (rad) the target's hull covers from the shooter (pilot skill):
   *  a barrel fires only if its line falls inside it. Absent ⇒ no extra limit. */
  cone?: number;
}

export interface AiIntentSink {
  /** Posts an AI_INTENT command to the physics worker for the given slot.
   *  `setAngvel`, when provided, snap-sets the body's angular velocity
   *  (matches the player's input path) — overriding the torque-based
   *  control. The sink is responsible for routing this through whatever
   *  physics layer it owns (server: worker postMessage; client:
   *  `predWorld.setShipAngvel`). */
  postIntent(slot: number, fx: number, fy: number, torque: number, setAngvel?: number): void;
  /** Pilot layer: queue this tick's control keys for a slot (an intent with
   *  `input` set). The sink BATCHES them (server: `AiInputBatch`) and sends
   *  the whole tick at {@link flushInputs}; never one post per call. Optional:
   *  a sink without it drops input intents (no brain emits them in that zone).
   *  `hullId` is set for a player-owned hull ({@link AiRegisterOptions.hull}):
   *  the sink's ONE hull branch posts those keys as the hull's pilot INPUT. */
  postInput?(slot: number, bits: AiInputBits, hullId?: string): void;
  /** A player-owned hull's brain holds its trigger this tick at `targetId`
   *  (its `intent.fire`). The sink's ONE hull fire branch pulls the hull's
   *  own trigger through the PLAYER fire pipeline, so the hull fires only
   *  when its AI pilot would (aim, range, wind-up room). Optional: a sink
   *  without it drops a hull's fire. */
  postHullFire?(hullId: string, targetId: string): void;
  /** Send every input queued since the last flush as ONE worker message
   *  (`AI_INPUTS`). Called once at the end of `AiController.tick` when at least
   *  one input was queued. */
  flushInputs?(): void;
}

interface AiRegistration {
  slot: number;
  behaviour: IAiBehaviour;
  /** This tick's control keys held boost (the snapshot shows the flame, #16). */
  boost: boolean;
  /** A player-owned hull (RTS): its keys go out as pilot INPUT and its fire
   *  goes to `postHullFire` (the player pipeline), never the AI fire path. */
  hull: boolean;
}

/** Registration options. All absent ⇒ a swarm AI ship. */
export interface AiRegisterOptions {
  /** The entity is a player-owned hull (RTS owned ship), keyed by its
   *  shipInstanceId: its control keys reach the sink with `hullId` set, and
   *  its `intent.fire` goes to the sink's `postHullFire`, never queued for
   *  `handleAiFire` / `AiFireResolver`. */
  readonly hull?: boolean;
}

/**
 * Owns the registered swarm AI entities, ticks them all once per server tick,
 * routes their impulse intents to the physics worker, and surfaces fire
 * requests for the room to drain. Pure server-side glue — no Rapier handles
 * here, no networking. The behaviours themselves stay zone-blind in `src/core`.
 *
 * Thread model: this runs on the main thread alongside `SectorRoom.update()`.
 * Reasoning is recorded in the Phase 5 plan ("AI runs on the main thread") and
 * the deviation is documented in [src/server/CLAUDE.md].
 */
export class AiController {
  private readonly entities = new Map<string, AiRegistration>();
  /** Work counters behaviours bump through `view.stats` (running totals,
   *  print-only: the scene counters read `decisions`). */
  readonly stats: AiTickStats = { decisions: 0, threatWatches: 0 };
  /** Each brain's current aim point (fire-lane awareness, AI slice 5b): one
   *  slot per registered entity, handed to brains as `view.aims`. */
  readonly aims = new AimBoard();
  /** Each brain's body target per side (spread targets, 2026-11-14), handed
   *  to brains as `view.claims`. */
  readonly claims = new TargetClaimBoard();
  /** Each pack leader's last threat-watch roll (sensors S7e), handed to
   *  brains as `view.squadMorale`: followers take it instead of rolling. */
  readonly squadMorale = new SquadMoraleBoard();
  private readonly fireQueue: AiFireRequest[] = [];
  /** Morale warp-out requests this tick (AI slice 6b): parallel arrays,
   *  reused (rare; amortised growth only). */
  private readonly warpOutIds: string[] = [];
  private readonly warpOutXs: number[] = [];
  private readonly warpOutYs: number[] = [];
  private warpOutCount = 0;
  /**
   * Hostility marked for an entity that is not yet registered, buffered so it
   * is APPLIED when the entity registers. Without this a `markHostile` /
   * `bot_aggro` that races ahead of registration is silently lost — the
   * `startHostile`-at-join case (the drone is flagged hostile the same instant
   * the player joins, before the client's first swarm packet registers it) and
   * any future "aggro arrives before the entity is in interest" case. Maps
   * `entityId → (shooterId → latest tick)`. Event-driven (discrete), never the
   * per-tick hot path. Server-side this is inert (drones register at spawn, so
   * `markHostile` always finds them) — keeping the live loop byte-identical.
   */
  private readonly pendingHostile = new Map<string, Map<string, number>>();

  /** Charge wind-up query handed to brains as `view.isCharging` (the server
   *  sets it to its fire resolver's). Absent ⇒ no brain is ever charging. */
  isCharging: ((entityId: string) => boolean) | undefined = undefined;
  /** NPC→player hostility handed to brains as `view.hostileToPlayer` (owned
   *  ships engage what is hostile to their owner). The server sets it to its
   *  truce-aware query; the default asks the registered brains. Bound once. */
  hostileToPlayer: (entityId: string, playerId: string) => boolean = (e, p) => this.isEntityHostileToPlayer(e, p);
  /** Routes round rock handed to brains as `view.nav` (the room's
   *  `NavRoutes` when its sector has a cut field). SERVER-ONLY. */
  nav: IAiNavRoutes | undefined = undefined;
  /** Sensors S3b/S7a: handed to brains as `view.sees` (the room's side picture,
   *  SEEN only, when its sensors switch is on). Absent ⇒ every target is seen. */
  sees: ((observerId: string, targetId: string) => boolean) | undefined = undefined;
  /** Sensors S7d: handed to brains as `view.lastKnown` (a FADING contact's
   *  last-seen spot). Absent (switch off) ⇒ no chase. */
  lastKnown: ((observerId: string, targetId: string, out: { x: number; y: number }, orGone?: boolean) => boolean) | undefined = undefined;
  /** Sensors S7f: handed to brains as `view.fadingContacts` (the side's
   *  FADING ships, for Hunt). Absent (switch off) ⇒ no search where last seen. */
  fadingContacts: ((observerId: string) => AiFadingList | undefined) | undefined = undefined;

  constructor(private readonly sink: AiIntentSink) {}

  register(entityId: string, slot: number, behaviour: IAiBehaviour, opts?: AiRegisterOptions): void {
    this.entities.set(entityId, { slot, behaviour, boost: false, hull: opts?.hull === true });
    this.aims.add(entityId);
    // Apply any hostility that arrived before this entity registered.
    const pending = this.pendingHostile.get(entityId);
    if (pending) {
      for (const [shooterId, atTick] of pending) behaviour.markHostile?.(shooterId, atTick);
      this.pendingHostile.delete(entityId);
    }
  }

  unregister(entityId: string): void {
    this.entities.delete(entityId);
    this.aims.remove(entityId);
    this.claims.remove(entityId);
    this.claims.forgetTarget(entityId);
    this.squadMorale.remove(entityId);
    this.pendingHostile.delete(entityId);
    // A guard post anchored to this ship is cleared (escorts of a dead ship).
    // Per removal, not per tick.
    for (const reg of this.entities.values()) reg.behaviour.noteEntityGone?.(entityId);
  }

  has(entityId: string): boolean {
    return this.entities.has(entityId);
  }

  size(): number {
    return this.entities.size;
  }

  /** The slot of an AI ship whose control keys held boost this tick, else -1.
   *  The room still applies its own gates (a disabled ship holds no keys). */
  boostingSlot(entityId: string): number {
    const reg = this.entities.get(entityId);
    return reg !== undefined && reg.boost ? reg.slot : -1;
  }

  /** Phase 4c (2026-05-11) — read access to the registered behaviour for
   *  a given entity. Used by the server's per-tick drone turret AI so it
   *  can query the drone's hostility set via the shared
   *  `HostileDroneBehaviour` instance, keeping the body AI's "who is
   *  hostile" view and the turret AI's "who do I aim at" view in lockstep
   *  on the same per-instance state. Returns `null` for unregistered ids. */
  getBehaviour(entityId: string): IAiBehaviour | null {
    return this.entities.get(entityId)?.behaviour ?? null;
  }

  /**
   * Forward a hostility-marking event to the registered behaviour, if it
   * exposes the optional `markHostile` hook. Server calls this from
   * `applyDamage` when a drone is hit; the client mirrors it from its
   * `damage` event handler. Both sides receive identical events, so the
   * per-instance hostility state stays in lockstep without a wire-format
   * bump (same shape as the existing `lastFireTick` divergence window).
   */
  markHostile(entityId: string, shooterId: string, atTick: number): void {
    if (!shooterId) return;
    const reg = this.entities.get(entityId);
    if (reg) {
      reg.behaviour.markHostile?.(shooterId, atTick);
      return;
    }
    // Not registered yet — buffer so register() can apply it (see
    // `pendingHostile`). Keep the latest tick if marked twice pre-register.
    let pending = this.pendingHostile.get(entityId);
    if (!pending) {
      pending = new Map<string, number>();
      this.pendingHostile.set(entityId, pending);
    }
    const prev = pending.get(shooterId);
    if (prev === undefined || atTick > prev) pending.set(shooterId, atTick);
  }

  /** Damage an entity took (morale, AI slice 6b). Server-only; a no-op for an
   *  unregistered id or a behaviour without the hook. Alloc-free. */
  noteDamage(entityId: string, amount: number, atTick: number, maxHull?: number): void {
    this.entities.get(entityId)?.behaviour.noteDamage?.(amount, atTick, maxHull);
  }

  /** The squad's capital died: a morale trigger for this entity. */
  noteCapitalLost(entityId: string): void {
    this.entities.get(entityId)?.behaviour.noteCapitalLost?.();
  }

  /**
   * Hand this tick's morale warp-out requests (`AiIntent.warpOut`) to `cb`
   * and clear them. The caller passes a long-lived bound method (no closure
   * per tick).
   */
  drainWarpOuts(cb: (entityId: string, x: number, y: number) => void): void {
    const n = this.warpOutCount;
    if (n === 0) return;
    this.warpOutCount = 0;
    for (let i = 0; i < n; i++) cb(this.warpOutIds[i]!, this.warpOutXs[i]!, this.warpOutYs[i]!);
  }

  /**
   * Line-of-fire feedback: tell `entityId`'s brain a friendly body at
   * (blockerX, blockerY) held its shot this tick. No-op for unregistered ids
   * or behaviours without the optional hook. Alloc-free (#14).
   */
  noteBlocked(entityId: string, tick: number, blockerX: number, blockerY: number): void {
    this.entities.get(entityId)?.behaviour.noteBlocked?.(tick, blockerX, blockerY);
  }

  /**
   * Purge `playerId` from every registered behaviour's hostility set.
   * Called when a player leaves the sector (transit out, disconnect) — the
   * threat is gone from this sector's perspective. O(N) over registered
   * drones; cheap at the few-dozen scale we run.
   */
  purgeHostility(playerId: string): void {
    if (!playerId) return;
    for (const reg of this.entities.values()) {
      reg.behaviour.purgeHostility?.(playerId);
    }
    // Also drop any buffered (pre-register) hostility for this player.
    for (const pending of this.pendingHostile.values()) pending.delete(playerId);
    this.claims.forgetTarget(playerId);
  }

  /**
   * Plan: crispy-kazoo, Commit 6 — full teardown for the dispose audit.
   * Drops every registered entity (the AI controller is owned by
   * ColyseusGameClient on the client; a fresh GameSurface mount
   * reconstructs it). Idempotent.
   */
  clear(): void {
    this.entities.clear();
    this.aims.clear();
    this.claims.clear();
    this.squadMorale.clear();
    this.pendingHostile.clear();
  }

  /**
   * Render-side query: is the given entity's behaviour currently treating
   * `playerId` as a hostile target? Returns false if the entity isn't
   * registered or its behaviour doesn't implement the optional query (e.g.
   * asteroid drift behaviour, which has no notion of hostility). Pure /
   * side-effect-free; safe to call every frame.
   */
  isEntityHostileToPlayer(entityId: string, playerId: string, truce = false): boolean {
    if (!playerId) return false;
    const reg = this.entities.get(entityId);
    return reg?.behaviour.isHostileToPlayer?.(playerId, truce) ?? false;
  }

  /**
   * Tick EVERY registered AI once (the per-frame live loop). `entitySnapshot(id)`
   * must return the live pose (read from SAB by the caller earlier in the tick);
   * behaviours never touch the worker themselves. `players` is the up-to-date
   * list of alive player poses for nearest-target queries.
   *
   * Intents are posted to the worker immediately; fire requests buffer for the
   * caller to drain via `drainFireRequests()` after physics steps. Iteration
   * order over `this.entities` is registration order — the tie-break
   * determinism the WeaponMountController contract depends on. Unchanged since
   * before Option A: the live loop is byte-identical to pre-2026-05-17.
   */
  tick(
    tick: number,
    dtSec: number,
    players: ReadonlyArray<AiPlayerView>,
    entitySnapshot: (id: string) => AiEntity | null,
    /** Wave-system Phase 2 — hostile structures the drone AI may target this
     *  tick (server-only; the caller builds it faction-filtered + reused).
     *  Omitted ⇒ `view.structures` is undefined ⇒ byte-identical to pre-Phase-2
     *  (players-only targeting). */
    structures?: ReadonlyArray<AiStructureView>,
    /** Leader-led flocking (non-combat herding) — resolves ANY swarm entity's
     *  live pose into a caller-owned buffer so a follower can read its leader's
     *  + neighbours' poses each tick. SERVER-ONLY (no client brain). Omitted ⇒
     *  followers fall back to orbit. */
    resolveEntityInto?: (id: string, out: AiEntityPoseOut) => boolean,
    /** Allegiances P0 — other-allegiance swarm combatants (server-only; built
     *  once per tick, absent in a single-allegiance sector ⇒ byte-identical). */
    swarms?: ReadonlyArray<AiSwarmView>,
    /** AI steering 2a — this tick's neighbour index (server-only; absent ⇒
     *  `view.neighbours` undefined, byte-identical). */
    neighbours?: IAiNeighbourQuery,
    /** This tick's wreck-piece index (server-only; absent ⇒ `view.debris`
     *  undefined: no debris avoidance). */
    debris?: IAiNeighbourQuery,
  ): void {
    if (this.entities.size === 0) return;
    // NOTE: this `{ players, tick, dtSec }` literal is the ONE remaining
    // per-tick alloc in the AI path (60/sec). The bigger fish — the
    // per-drone `swarmEntitySnapshot` literal (900/sec) + the per-tick
    // `AiIntent` in `HostileDroneBehaviour` (900/sec) — are pooled.
    // Pooling this one would require making `AiWorldView.players`
    // mutable, which changes the public type signature and ripples to
    // every behaviour. The 60/sec rate is negligible vs the rest of
    // the engine; leave as-is. See `swarmEntitySnapshot` doc for the
    // full GC-pressure story.
    const view: AiWorldView = { players, structures, swarms, tick, dtSec, resolveEntityInto, neighbours, debris, stats: this.stats, aims: this.aims, claims: this.claims, isCharging: this.isCharging, hostileToPlayer: this.hostileToPlayer, nav: this.nav, sees: this.sees, lastKnown: this.lastKnown, fadingContacts: this.fadingContacts, squadMorale: this.squadMorale };
    this.inputsQueued = 0;
    for (const [id, reg] of this.entities) {
      this.runEntity(id, reg, view, tick, entitySnapshot);
    }
    // Pilot layer: every input-bit intent of this tick goes out as ONE message.
    if (this.inputsQueued > 0) this.sink.flushInputs?.();
  }

  /** Input-bit intents queued to the sink during the current `tick`. */
  private inputsQueued = 0;

  /** Snapshot → behaviour.tick → post intent / queue fire for one entity.
   *  Used by {@link tick} (all registered entities, the server's
   *  authoritative per-tick loop). */
  private runEntity(
    id: string,
    reg: AiRegistration,
    view: AiWorldView,
    tick: number,
    entitySnapshot: (id: string) => AiEntity | null,
  ): void {
    reg.boost = false;
    const self = entitySnapshot(id);
    if (!self) return;
    const intent = reg.behaviour.tick(self, view);

    if (intent.input !== undefined) {
      // Pilot layer: control keys replace the impulse for this tick.
      if (this.sink.postInput) {
        this.sink.postInput(reg.slot, intent.input, reg.hull ? id : undefined);
        this.inputsQueued++;
        reg.boost = (intent.input & AI_INPUT_BOOST) !== 0;
      }
    } else if (
      intent.fx !== 0 ||
      intent.fy !== 0 ||
      intent.torque !== 0 ||
      intent.setAngvel !== undefined
    ) {
      this.sink.postIntent(reg.slot, intent.fx, intent.fy, intent.torque, intent.setAngvel);
    }

    if (intent.warpOut !== undefined) {
      const k = this.warpOutCount++;
      this.warpOutIds[k] = id;
      this.warpOutXs[k] = intent.warpOut.x;
      this.warpOutYs[k] = intent.warpOut.y;
    }

    // A player-owned hull fires through the player pipeline, never here: its
    // brain's held trigger is the hull's trigger.
    if (intent.fire && reg.hull) {
      this.sink.postHullFire?.(id, intent.fire.targetId);
    } else if (intent.fire) {
      this.fireQueue.push({
        shooterId: id,
        dirX: intent.fire.dirX,
        dirY: intent.fire.dirY,
        targetId: intent.fire.targetId,
        cone: intent.fire.cone,
        tick,
      });
    }
  }

  /**
   * Returns and clears the fire requests accumulated this tick. Caller should
   * route each through the same `handleFire()` path used by player shots.
   * Returns the live array to avoid allocations; caller must not retain it.
   */
  drainFireRequests(): AiFireRequest[] {
    if (this.fireQueue.length === 0) return EMPTY;
    const out = this.fireQueue.slice();
    this.fireQueue.length = 0;
    return out;
  }
}

const EMPTY: AiFireRequest[] = [];
