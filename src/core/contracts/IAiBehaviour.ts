/**
 * AI behaviour contract — pure logic, zero zone awareness.
 *
 * `tick()` is called once per server tick per swarm entity. It receives a
 * read-only world view (player positions injected by the server) and returns
 * an intent: an impulse / torque to apply this step, plus an optional fire
 * request that the server resolves through the existing weapon path.
 *
 * Behaviours never construct Rapier objects, never read globals, and never
 * import server or client code — they are deterministic functions of their
 * arguments. Authority over physics and projectiles stays with the server.
 */
import type { NavHull } from '../../shared-types/shipScale/navTuning.js';

export interface AiPlayerView {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  /** Facing (rad; forward (-sin, cos)). Optional: absent = unknown. The
   *  dogfight layer reads it to tell a parked target aimed at the drone from
   *  one that is not (`TacticalContext.targetBowCos`). Server-populated. */
  readonly angle?: number;
  /** Current hull health + its max, for health-weighted target selection
   *  (drones focus the wounded). Optional — when absent the picker falls back
   *  to pure nearest. Server-populated; the client never builds drone views
   *  (drones are snapshot-interpolated, no client brain). */
  readonly health?: number;
  readonly maxHealth?: number;
  /** Living World P1a-2 — set for a displaced LINGERING hull (whose `id` is its
   *  shipInstanceId): the owning player's id, so a drone hostile to that player
   *  (its `hostileTo` holds playerIds) treats the parked hull as hostile too. */
  readonly ownerId?: string;
  /** Living World P2 — the player holds a TRUCE with the on-sight sides
   *  (robot reputation ≥ ROBOT_TRUCE_AT): robots no longer engage them on sight.
   *  Retaliation (`hostileTo`) still applies. Server-populated only. */
  truce?: boolean;
  /** Hull shape (kind, shield; heading is `angle`) so the brain ranges to
   *  the HULL, as the fire gate does, and sizes a fixed gun's trigger cone by
   *  it (`shipAimRadius`). Absent ⇒ ranged from the centre, aimed at the
   *  default kind's bubble. */
  readonly kindId?: string | null;
  readonly shieldUp?: boolean;
}

/**
 * A static structure the AI may treat as a target (wave-system Phase 2). Same
 * shape family as `AiPlayerView` minus velocity (structures don't move), plus a
 * `priority` so the picker can favour a Capital over a Solar without the brain
 * hard-coding structure kinds (Open/Closed). Server-populated only.
 */
export interface AiStructureView {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** Hull health + max for health-weighted selection (optional, like players). */
  readonly health?: number;
  readonly maxHealth?: number;
  /** Class-priority weight (higher = attack first). Fed to
   *  `WeaponMountController.pickTarget` via `priorityBias`. */
  readonly priority: number;
  /** The structure's owner string (an owned brain never targets its own). */
  readonly owner?: string;
  /** Listed only because it is hostile to the OWNER of some AI-flown hull
   *  (an enemy base), not a drone-raid target: ownerless brains skip it. */
  readonly ownerFoeOnly?: boolean;
}

/**
 * Another swarm COMBATANT (kind-1 entity) the AI may treat as a target —
 * allegiances P0 (plan peppy-jumping-pinwheel). Drones vs robots (vs traders)
 * fight each other on sight per the shared stance table; this is how one swarm
 * brain sees the others. Server-populated only (the client runs no drone brain).
 */
export interface AiSwarmView {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  /** Facing (rad; forward (-sin, cos)). Optional: absent = unknown. */
  readonly angle?: number;
  /** The entity's NPC allegiance (derived from its ship kind). */
  readonly allegiance: string;
  readonly health?: number;
  readonly maxHealth?: number;
  /** Hull shape, as on `AiPlayerView`. */
  readonly kindId?: string | null;
  readonly shieldUp?: boolean;
}

/**
 * Read-only snapshot the AI controller hands to each behaviour. Behaviours
 * may not retain references past the call — the server may reuse the array.
 */
export interface AiWorldView {
  /** Live, alive players. Empty when none are present. */
  readonly players: ReadonlyArray<AiPlayerView>;
  /**
   * Hostile structures this drone may target (wave-system Phase 2), plus the
   * structures hostile to an AI-flown hull's owner (`ownerFoeOnly`). Empty/absent
   * for ambient drones and for any sector with no faction "under wave". The
   * server builds this list ONCE per tick (faction-filtered) and reuses it;
   * behaviours read it in their COMBAT branch.
   *
   * **SERVER-ONLY — no wire bump.** Unlike the chapter-2 Input Symmetry Rule,
   * the client runs NO drone brain (drones are pure snapshot-interpolated; the
   * client `HostileDroneBehaviour` is a hostility ledger that is never
   * `tick()`'d — see `src/core/CLAUDE.md` "AI lockstep — SUPERSEDED FOR
   * DRONES"). So a behaviour-visible field consumed only inside `tick()` needs
   * no `SWARM_WIRE_VERSION` bump and creates no lockstep surface. Drone targeting
   * of structures is resolved entirely server-side.
   */
  readonly structures?: ReadonlyArray<AiStructureView>;
  /**
   * Swarm combatants of OTHER allegiances present in this sector (allegiances
   * P0). Built ONCE per tick by the server, and ONLY when ≥ 2 allegiances are
   * present — a drones-only sector leaves it absent (byte-identical to pre-P0,
   * zero cost). Each behaviour filters it through the shared stance table.
   * SERVER-ONLY, no wire surface (same rationale as `structures`).
   */
  readonly swarms?: ReadonlyArray<AiSwarmView>;
  /** Current server tick. Behaviours use this for cooldowns. */
  readonly tick: number;
  readonly dtSec: number;
  /**
   * Resolve ANOTHER swarm entity's LIVE pose into a caller-owned buffer
   * (returns false if it's gone). The leader-led flocking behaviour uses this
   * to read its leader's + squad-neighbours' current poses every tick — the
   * thing the fixed-wedge-slot scheme couldn't do (it only had a 1.5 s stale
   * point). **SERVER-ONLY, no wire surface** (same rationale as `structures`
   * above — the client runs no drone brain). MUST write into the passed `out`,
   * never a shared scratch the caller's `self` aliases. Absent ⇒ no flocking
   * data (the behaviour falls back to patrol). */
  resolveEntityInto?(id: string, out: AiEntityPoseOut): boolean;
  /** Per-tick "who is near me" index over combat drones (all allegiances) and
   *  engageable pilot hulls, rebuilt once per tick by the server. SERVER-ONLY,
   *  no wire surface (same rationale as `structures`). Absent ⇒ no index. */
  readonly neighbours?: IAiNeighbourQuery;
  /** Per-tick index over this tick's wreck pieces (terrain, not ships: only
   *  position, velocity and `radiusAt` are meaningful). Hull avoidance steers
   *  round them as round a ship. SERVER-ONLY, no wire surface. Absent or
   *  empty ⇒ no debris avoidance. */
  readonly debris?: IAiNeighbourQuery;
  /** The controller's work counters (absent ⇒ nothing counts). */
  readonly stats?: AiTickStats;
  /** Per-entity current aim points (fire-lane awareness, AI slice 5b): a
   *  brain writes its own, reads a wingman's. Owned by `AiController`.
   *  Absent ⇒ no lane awareness. */
  readonly aims?: IAiAimBoard;
  /** Who each side's brains currently target (spread targets, 2026-11-14): a
   *  brain claims its body target, the others read the count. Owned by
   *  `AiController`. Absent ⇒ no spreading (every target scores unclaimed). */
  readonly claims?: IAiTargetClaims;
  /** True while this entity's weapon is winding up a charge (the resolver
   *  owns the charge; `AiFireResolver.isCharging`). A charge shot leaves down
   *  the barrel when the wind-up ends, so the pilot holds its line on the
   *  target until then. SERVER-ONLY, no wire surface (the snapshot's
   *  `drones[].charging` is the client's copy). Absent ⇒ never charging. */
  isCharging?(entityId: string): boolean;
  /** Is entity `entityId` hostile to player `playerId` (stance or ledger,
   *  the room's one NPC→player hostility answer)? A player-owned ship engages
   *  what is hostile to its OWNER (RTS Part B slice 6). SERVER-ONLY, no wire
   *  surface. Absent ⇒ never. */
  hostileToPlayer?(entityId: string, playerId: string): boolean;
  /** Sensors S7a (#19): does `observerId`'s side SEE contact `targetId` now
   *  (the room's `SensorSubsystem.aiSees`; FADING does not count)? The target
   *  pick, its out-of-range fallback included, never picks an unseen one.
   *  SERVER-ONLY, no wire surface. Absent (switch off) ⇒ always. */
  sees?(observerId: string, targetId: string): boolean;
  /** Sensors S7d: while `observerId`'s side sees `targetId` FADING, the spot
   *  it was last SEEN at (the client ghost's, never the live pose) into `out`
   *  (`SensorSubsystem.aiLastKnown`); false otherwise. The brain may chase
   *  that spot (`modes/pursueMode.ts`). SERVER-ONLY, no wire surface.
   *  Absent (switch off) ⇒ no chase. S7f: `orGone` also answers GONE (an
   *  attack order's one sweep), while the target is still in the sector. */
  lastKnown?(observerId: string, targetId: string, out: { x: number; y: number }, orGone?: boolean): boolean;
  /** Sensors S7f: `observerId`'s side's FADING ships with their last-seen
   *  spots (`SensorSubsystem.aiFadingContacts`; once per side per beat,
   *  pooled: read it at once). Hunt pilots search them. SERVER-ONLY.
   *  Absent (switch off) ⇒ no search where last seen. */
  fadingContacts?(observerId: string): AiFadingList | undefined;
  /** Sensors S7e: each pack leader's last threat-watch roll, which its
   *  followers take instead of rolling their own (`pilot/threatWatch.ts`).
   *  Owned by `AiController`. Absent ⇒ followers do not inherit. */
  readonly squadMorale?: IAiSquadMorale;
  /** Routes round rock (navigation slice 7): the waypoint to fly to now on
   *  the way to a goal. SERVER-ONLY, no wire surface (the client runs no
   *  drone brain). Absent (no field in the sector) ⇒ fly straight. */
  readonly nav?: IAiNavRoutes;
}

/** Each ship's route to its current goal (`server/nav/NavRoutes`). Asking
 *  with a new goal starts a plan on the nav worker; until it answers, and when
 *  the straight line is clear, there is no waypoint (fly straight).
 *  Alloc-free per call: results in `wpX` / `wpY` / `ahead`. */
export interface IAiNavRoutes {
  /** True ⇒ fly to (`wpX`, `wpY`); `ahead` is how far the ship can run
   *  before it must have braked (to the waypoint, plus the next leg as far as
   *  it carries on the same way). `hull` and `arrive` are the hull's
   *  own numbers (`shipTuning`, #18). */
  /** `keep`: a moving goal (a squad follower's ship ahead, slice 10): fly the
   *  old route until the new plan answers, instead of dropping it.
   *  `heading` (ship angle) and `turnRadius` (slice 11, capitals): plan with
   *  the way the ship points, no U-turn where it has no room to turn.
   *  `hull` (`navHull(kind)`): its clearance, the comfort room the route
   *  keeps where any way fits it, and the beam a long hull's straight runs
   *  need (its full length only where it turns). */
  waypoint(entityId: string, x: number, y: number, tx: number, ty: number, hull: NavHull, arrive: number, keep?: boolean,
    heading?: number, turnRadius?: number): boolean;
  readonly wpX: number;
  readonly wpY: number;
  readonly ahead: number;
  /** Speed cap (u/s) while the nose comes round a corner just passed (from
   *  the corner's angle and `hull.turnRate`); Infinity otherwise. */
  readonly turnSpeed: number;
}

/** Body-target claims per NPC side (spread targets). One claim per brain;
 *  `count` is how many brains of `side` hold `targetId` right now. Alloc-free
 *  on the hot path (a target id seen for the first time adds one map entry). */
export interface IAiTargetClaims {
  /** Set (or clear, with `null`) this brain's claim. */
  claim(entityId: string, side: string, targetId: string | null): void;
  count(side: string, targetId: string): number;
}

/** Sensors S7f: a side's FADING ships this beat (`view.fadingContacts`). */
export interface AiFadingList {
  /** The sensor beat it was built on (a brain re-reads it once a beat). */
  readonly beat: number;
  readonly items: ReadonlyArray<AiFadingContact>;
}

/** One FADING ship: picture id, last-seen spot (exact, the ghost's), seconds
 *  since, its allegiance ('players' for a pilot hull) and owner (pilot
 *  hulls; null for an NPC). What its side knows, never its live pose. */
export interface AiFadingContact {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly ageSec: number;
  readonly allegiance: string;
  readonly ownerId: string | null;
}

/** A leader's last threat-watch roll (sensors S7e), keyed by entity id.
 *  Alloc-free after a leader's first post: `read` fills the `read*` fields
 *  and returns false when `id` never posted. */
export interface IAiSquadMorale {
  post(id: string, outcome: number, tick: number, dirX: number, dirY: number): void;
  read(id: string): boolean;
  readonly readOutcome: number;
  readonly readTick: number;
  readonly readDirX: number;
  readonly readDirY: number;
}

/** Each brain's current aim point, keyed by entity id (AI slice 5b).
 *  Alloc-free: `read` fills `readX/readY` and returns false when `id` has
 *  not aimed lately. */
export interface IAiAimBoard {
  write(id: string, x: number, y: number, tick: number): void;
  read(id: string, tick: number): boolean;
  readonly readX: number;
  readonly readY: number;
}

/**
 * Narrow nearest-neighbour query over this tick's combatants (AI steering
 * plan, slice 2a). Entries are dense indices `0..count-1`, valid for the
 * current tick only. Allocation-free: results go into a caller-owned buffer.
 */
export interface IAiNeighbourQuery {
  /** Entries in this tick's index. */
  readonly count: number;
  /**
   * Fill `outIdx[0..n)` with the (at most `maxK`, and at most `outIdx.length`)
   * entries whose centre lies within `r` of (x, y), nearest first (ties by
   * lower index). `excludeId` skips that entry (pass the caller's own id).
   * `bySurface`: rank and range by the distance to each entry's hull circle
   * (centre distance − radius), so a capital whose side is close beats a
   * crowd of small hulls whose centres are nearer (hull avoidance). Returns n.
   */
  queryNeighbours(x: number, y: number, r: number, maxK: number, outIdx: Int32Array, excludeId?: string, bySurface?: boolean): number;
  idAt(i: number): string;
  xAt(i: number): number;
  yAt(i: number): number;
  vxAt(i: number): number;
  vyAt(i: number): number;
  radiusAt(i: number): number;
  /** NPC allegiance id, or `'players'` for a pilot hull. */
  sideAt(i: number): string;
  isPilotAt(i: number): boolean;
  /** A capital-role NPC (`aiRole === 'capital'`): what a damaged ship falls
   *  back on (AI slice 6b). Always false for a pilot hull. */
  isCapitalAt(i: number): boolean;
}

/** A flock follower's formation slot in its leader's travel frame
 *  (`IAiBehaviour.setFlockFollow`, formations F2b): `along` + = ahead of
 *  the leader, `across` + = left of it. */
export interface FlockSlotOffset {
  along: number;
  across: number;
  /** The group's travel heading (ship angle convention, `facingOf`): a
   *  temporary squad's FIXED slot frame (F3), so the slots are laid along
   *  the Move whatever the leader's nose or drift does (a battleship turning
   *  and creeping round its turn swung a velocity frame to and fro). Absent
   *  = the leader's velocity, or its facing while near-stopped. */
  heading?: number | undefined;
  /** Keep this far (u) from the LEADER's centre: its hull radius + the
   *  follower's + a margin (`FLOCK_LEADER_CLEAR_SEP_FRAC`). A follower whose
   *  straight line to the slot crosses it flies round. Absent = 0. */
  leaderClear?: number | undefined;
}

/** Mutable pose buffer for `AiWorldView.resolveEntityInto` (caller-owned, so
 *  resolving a neighbour never clobbers the brain's own `self`). */
export interface AiEntityPoseOut {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angvel: number;
}

/** The AI's own pose for this tick. */
export interface AiEntity {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly angle: number;
  readonly angvel: number;
  /** Current hull health (server-filled; absent ⇒ unknown, read as full). */
  readonly health?: number;
}

/** Per-room AI work counters a behaviour may bump (print-only, server). */
export interface AiTickStats {
  /** Decision-layer re-scores (running total). */
  decisions: number;
  /** Threat-watch beats run by pilots with no target (sensors S7e; running
   *  total). Absent ⇒ not counted. */
  threatWatches?: number;
}

/**
 * The intent a behaviour produces each tick. Linear impulse is applied to
 * the rigid body in the worker. Angular control is one of:
 *  - `torque` — applied via `applyTorqueImpulse` (legacy P-controller path,
 *    fights `1.5 × angvel` damping).
 *  - `setAngvel` — applied via `body.setAngvel(value, true)` (matches the
 *    player input path, snap-set with no damping fight). Behaviours that
 *    want player-equivalent agility set this and leave `torque = 0`.
 *
 * If both are set, the worker applies `setAngvel` first then adds the
 * torque impulse on top — but in practice you should pick one.
 *
 * `fire`, when present, asks the server to fire a hitscan in `(dirX, dirY)`
 * direction on this entity's behalf. The server resolves it through the
 * existing `handleFire` lag-comp path with an `ai-` prefixed shot id.
 */
export interface AiIntent {
  fx: number;
  fy: number;
  torque: number;
  /** Optional snap-set angular velocity (rad/s). When present, the worker
   *  calls `body.setAngvel(setAngvel, true)` instead of/before adding any
   *  torque impulse. Mirrors the player's `setAngvel(target * maxAngvel)`
   *  input path so a drone can match a player's turn rate without fighting
   *  damping. */
  setAngvel?: number;
  /** Pilot layer (AI flies with player controls): this tick's control keys,
   *  packed as {@link AiInputBits}. When set (even to 0 = no key held), it
   *  REPLACES `fx` / `fy` / `torque` / `setAngvel`: the worker runs
   *  `applyShipInput(body, kind, keys)` on the slot, the SAME function a
   *  pilot's keys go through (thrust, lateral grip, maxSpeed clamp, capital
   *  torque turning). `AiController` batches these into ONE `AI_INPUTS`
   *  worker message per tick. Absent ⇒ the impulse path, unchanged. */
  input?: AiInputBits;
  /** `targetId`: the entity the shot is aimed at (the fire gate checks the
   *  shooter holds a lock on it when it is a pilot). */
  fire?: { dirX: number; dirY: number; targetId: string; cone?: number };
  /** Morale `Flee` (AI slice 6b): the ship asks to warp out to (x, y), far
   *  along its escape heading. Server-only: `AiController` queues it and the
   *  room sends the bot on an NPC warp (`BOT_WARP`), the same spool → run →
   *  drop a pilot's warp uses. Set on one tick only. */
  warpOut?: { x: number; y: number };
}

/**
 * A ship's control keys packed into one byte (pilot layer). The bit layout is
 * fixed by the `AI_INPUT_*` constants; the worker decodes with
 * {@link decodeAiInputBits}. Server-only (main thread → physics worker in a
 * `Uint8Array`), never on the network wire.
 */
export type AiInputBits = number;
export const AI_INPUT_THRUST = 1;
export const AI_INPUT_REVERSE = 2;
export const AI_INPUT_TURN_LEFT = 4;
export const AI_INPUT_TURN_RIGHT = 8;
export const AI_INPUT_BOOST = 16;

/** Pack control keys into {@link AiInputBits}. */
export function packAiInputBits(
  thrust: boolean,
  reverse: boolean,
  turnLeft: boolean,
  turnRight: boolean,
  boost: boolean,
): AiInputBits {
  return (thrust ? AI_INPUT_THRUST : 0)
    | (reverse ? AI_INPUT_REVERSE : 0)
    | (turnLeft ? AI_INPUT_TURN_LEFT : 0)
    | (turnRight ? AI_INPUT_TURN_RIGHT : 0)
    | (boost ? AI_INPUT_BOOST : 0);
}

/** Unpack {@link AiInputBits} into a caller-owned key record (no allocation). */
export function decodeAiInputBits(
  bits: AiInputBits,
  out: { thrust: boolean; reverse?: boolean; turnLeft: boolean; turnRight: boolean; boost?: boolean },
): void {
  out.thrust = (bits & AI_INPUT_THRUST) !== 0;
  out.reverse = (bits & AI_INPUT_REVERSE) !== 0;
  out.turnLeft = (bits & AI_INPUT_TURN_LEFT) !== 0;
  out.turnRight = (bits & AI_INPUT_TURN_RIGHT) !== 0;
  out.boost = (bits & AI_INPUT_BOOST) !== 0;
}

/** What an AI-flown ship is doing, in the fleet status activity words
 *  (`IAiBehaviour.getActivity`; a subset of the wingman activity table). */
export type AiShipActivity = 'idle' | 'moving' | 'patrolling' | 'chasing' | 'attacking' | 'retreating' | 'guarding' | 'searching';

export interface IAiBehaviour {
  tick(self: AiEntity, view: AiWorldView): AiIntent;
  /**
   * Optional event-driven mutation hooks. Both must be event-symmetric:
   * the same call is made on the server (from `applyDamage`/`onLeave`)
   * and on the client (from the `damage` event handler / ship-departure
   * sweep) so per-instance state stays in lockstep without a wire-format
   * bump. Same pattern as the existing `lastFireTick` field.
   */
  markHostile?(shooterId: string, atTick: number): void;
  purgeHostility?(playerId: string): void;
  /** Hull damage this entity took (morale, AI slice 6b; shield hits are not
   *  fed). Server-only: the room's
   *  damage path calls it through `AiController.noteDamage` with the
   *  entity's own max hull (an elite's is 4× its kind's). Plain-field write,
   *  alloc-free. */
  noteDamage?(amount: number, atTick: number, maxHull?: number): void;
  /** The squad's capital died (a morale trigger, AI slice 6b). */
  noteCapitalLost?(): void;
  /**
   * Optional read-only query: is the behaviour currently hostile to the
   * given player? Used by render-side surfaces (e.g. the halo radar) that
   * want to colour entities differently based on their threat state.
   * Pure / side-effect-free; safe to call every frame.
   */
  isHostileToPlayer?(playerId: string, truce?: boolean): boolean;
  /** Optional read-only query: the id of the body this pilot is fighting now
   *  (its sticky pick), or null. Server-only reader: an RTS owned hull's
   *  locks follow it (`SectorRoom.tickWingmanTargets`). */
  getTargetId?(): string | null;
  /**
   * Optional SERVER-ONLY ship energy pool (owner rule 2026-11-13: an AI pilot's ship
   * runs a player's ship rules). One pool per AI-flown ship, shared by boost and
   * weapons. `trySpendEnergy(cost)` spends `cost` when the pool can afford it
   * (`canAfford` / `spendEnergy`, `combat/Energy.ts`) and returns true, else
   * spends nothing and returns false. The fire resolvers call it per slot
   * trigger with `resolveSlotEnergyCost`, as `PlayerFireResolver` does for a
   * player. `getEnergyFrac()` is the pool as 0..1 (for the brain's tactics).
   * Absent ⇒ free fire (non-ship behaviours, unit harnesses).
   */
  trySpendEnergy?(cost: number): boolean;
  getEnergyFrac?(): number;
  /**
   * Optional in-sector MOVE target (roaming-formation system, Phase 5).
   * SERVER-ONLY: the `LivingWorldDirector` assigns each squad member a
   * formation-slot world point each control tick; while IDLE (neutral/roaming)
   * the drone flies to it via an arrive behaviour (slows to a stop), instead of
   * the default origin orbit. The client never ticks the drone brain, so this
   * creates no lockstep surface and needs no wire bump. `clearMoveTarget`
   * reverts to the orbit.
   */
  setMoveTarget?(x: number, y: number): void;
  clearMoveTarget?(): void;
  /**
   * Optional GUARD POST (owner decision 2026-11-11): the area a director sent
   * this NPC to defend. A broadside capital with a post fights from it and
   * never leaves its guard radius to hold its gun stand-off or chase a target
   * out of reach; with none it keeps the stand-off. SERVER-ONLY (no client
   * brain ⇒ no lockstep surface / wire bump).
   * `anchorId`: the post FOLLOWS that ship's live pose (an escort's zone
   * round the ship it escorts); (x, y) is the fallback until it resolves.
   */
  setGuardPost?(x: number, y: number, radius: number, anchorId?: string | null): void;
  clearGuardPost?(): void;
  /** Another AI ship left the controller (died / despawned); called by
   *  `AiController.unregister` on every remaining brain. Server-only. */
  noteEntityGone?(entityId: string): void;
  /** RTS attitude (SERVER-ONLY): off ⇒ engage only what is on the
   *  retaliation ledger (Defensive); on (the default) ⇒ also what is hostile
   *  on sight (Aggressive). */
  setEngageOnSight?(on: boolean): void;
  /** RTS hold fire (SERVER-ONLY): on ⇒ pick no target at all (no on-sight,
   *  no retaliation, no trigger); the ship keeps flying its job. Attackers
   *  are still recorded, so lifting it answers a recent one. */
  setHoldFire?(on: boolean): void;
  /** RTS attack order (SERVER-ONLY): `id` gets priority inside the usual
   *  target pick and goes on the retaliation ledger while ordered, free of
   *  the guard leash; null lifts it (the ship goes back to its job). */
  setOrderedTarget?(id: string | null, atTick: number): void;
  getOrderedTarget?(): string | null;
  /** RTS kept lock (SERVER-ONLY): the target the hull's live weapon lock
   *  holds; while it is a hostile candidate (and no order) it wins the pick. */
  setKeptLockTarget?(id: string | null): void;
  /** RTS Hunt (SERVER-ONLY): no guard leash; with nothing to fight the ship
   *  searches the sector, then engages what it finds. A guard post ends it. */
  setHunt?(on: boolean): void;
  /** RTS Move / Retreat (SERVER-ONLY, slice 9): fly to (x, y) without
   *  turning to fight (fire only at what is already in the sights), then
   *  guard the point. A guard post, a hunt or a stop ends it. `speed`: the
   *  Command speed, a fraction of the top speed (default 1 = full; 0 holds). */
  setTravel?(x: number, y: number, speed?: number): void;
  /** RTS Patrol (SERVER-ONLY, slice 11): one leg of the fleet route, from
   *  (fromX, fromY) to (x, y): a travel that fights per the attitude within
   *  the guard radius of the leg. Activity `patrolling`. */
  setPatrolLeg?(fromX: number, fromY: number, x: number, y: number): void;
  /** On a patrol leg (not yet arrived)? */
  isPatrolling?(): boolean;
  /** 0 none, 1 on the way, 2 arrived (until the next job). */
  getTravelState?(): 0 | 1 | 2;
  /** The guard post's centre (null with no post). SERVER-ONLY. */
  getGuardPostX?(): number | null;
  getGuardPostY?(): number | null;
  /** RTS Stop (SERVER-ONLY, slice 9): brake to a halt along the course from
   *  the given pose and guard the spot it stops on. */
  stopAt?(x: number, y: number, vx: number, vy: number): void;
  /** What the ship is doing, for the owner's fleet panel (SERVER-ONLY,
   *  slice 9): one of the fleet status activities. */
  getActivity?(): AiShipActivity;
  /**
   * Leader-led flocking (non-combat herding): assign this drone the squad
   * LEADER's course. Like `setMoveTarget` but flags it a flock leader so the
   * brain THROTTLES its cruise — the leader travels slower than its full-cruise
   * followers so the herd tightens around it (replaces the old follower-boost;
   * the user's "make the leader wait"). The director points the course at the
   * leader's own pose to make it hold while the flock gathers. SERVER-ONLY (no
   * client brain ⇒ no lockstep surface / wire bump).
   */
  setFlockLeaderCourse?(x: number, y: number): void;
  /**
   * Leader-led flocking (non-combat herding). The `LivingWorldDirector` marks
   * one squad member the LEADER (given a course via `setMoveTarget`) and calls
   * this on every OTHER member with the leader's id + the squad's member ids.
   * While IDLE the follower flocks (cohesion/alignment/separation) to the
   * leader's LIVE pose (resolved each tick via `AiWorldView.resolveEntityInto`)
   * instead of chasing a stale wedge slot. SERVER-ONLY (no client brain ⇒ no
   * lockstep surface / wire bump). `setMoveTarget` clears the follower role
   * (you're a leader/independent mover); `clearMoveTarget` reverts to orbit.
   * `slot` (formations F2b): the follower's formation slot in the leader's
   * travel frame (`along` + = ahead, `across` + = left); it then holds that
   * slot beside the MOVING leader at the leader's velocity instead of the
   * cohesion blob. Copied. Absent = the cohesion pack, unchanged. */
  setFlockFollow?(leaderId: string, memberIds: readonly string[], slot?: Readonly<FlockSlotOffset>): void;
  /** The flock leader this ship follows (null: it leads or flies alone).
   *  SERVER-ONLY; RTS squads read it back (tests, diagnostics). */
  getFlockLeaderId?(): string | null;
  /**
   * Line-of-fire feedback (friendly fire): the room's `LineOfFireGate` held
   * this NPC's shot because a friendly body at (blockerX, blockerY) was on
   * the line to its target. Plain-field writes only (#14; called on the fire
   * path, possibly once per barrel per tick). SERVER-ONLY (no client brain ⇒
   * no lockstep surface / wire bump).
   */
  noteBlocked?(tick: number, blockerX: number, blockerY: number): void;
}

/** Returns the nearest player to (x, y), or null when no players are present. */
export function nearestPlayer(view: AiWorldView, x: number, y: number): AiPlayerView | null {
  let best: AiPlayerView | null = null;
  let bestD2 = Infinity;
  for (const p of view.players) {
    const dx = p.x - x;
    const dy = p.y - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = p;
    }
  }
  return best;
}
