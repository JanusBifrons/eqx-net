/**
 * Structure grid state (structures plan, Phase 3). Mirrored from
 * `SnapshotMessage.structures[]`, keyed by the same entityId as `swarm` (which
 * holds the pose). Drives the connector web, the scaffolding fill + dim, and the
 * HUD power readout. Pure UI state — no spatial fields (those live in `swarm`).
 */
import type { RecipeId } from '../../../shared-types/recipes.js';

/** Mine Layer — one proximity mine (from room state `mines`). Static. */
export interface MineRenderState {
  x: number;
  y: number;
  /** Laid by the local player's base (drawn friendly). */
  own: boolean;
  /** Sync generation (sweep stamp; renderer ignores it). */
  gen: number;
}

export interface StructureRenderState {
  /** Phase-4 C3 — hull health fraction [0..1], decoded from the slice's 0-100
   *  `hpPct`. Lets the inspector render the hull bar instantly on selection
   *  (no `entity_stats` round-trip). Absent ⇒ unknown (panel falls back to the
   *  server stats packet). */
  hpPct?: number;
  /** Component net power ≥ 0 AND reachable to a Capital. */
  powered: boolean;
  /** Component net power (Σ output − Σ consumption over built members). */
  netPower: number;
  /** Connected neighbour entityIds — the web edges. */
  connTo: number[];
  /** 0d cable sockets, parallel to `connTo`: the socket index (into
   *  `structureSockets(kind)`) at THIS end of each link, -1 for none (a
   *  fence link, or a row without sockets). Decoded from the room-state
   *  `connSock`; absent until the first decode. */
  connSockSelf?: number[];
  /** As `connSockSelf`, the socket at the OTHER end of each link. */
  connSockOther?: number[];
  /** True once fully constructed (blueprints render dimmed until then). */
  built: boolean;
  /** Construction fraction [0..1] (1 when built) — drives the fill-bar. */
  buildPct: number;
  /** Estimated ms to completion at the steady rate while building (issue 1/2);
   *  `null` ⇒ stalled (no minerals) → freeze the bar + show a paused timer;
   *  `undefined` ⇒ built / not applicable. Drives the smooth linear build bar
   *  and the in-world ETA countdown. */
  etaMs?: number | null;
  /** Stalled because the owner's bank is dry: the minerals the build still
   *  owes (inspector "Paused — needs N more minerals"). Absent otherwise. */
  buildMineralsShort?: number;
  /** Stalled because no grid route reaches any Capital (inspector "Paused —
   *  not connected to a Capital"). Absent otherwise. */
  buildNotConnected?: true;
  /** Deconstruction fraction [0..1] while reclaiming (0 normally). */
  deconstructPct: number;
  /** True while the owner is reclaiming this structure (issue 6) — drives the
   *  inspector's Deconstruct↔Cancel button + the drain bar. */
  isDeconstructing?: boolean;
  /** Phase 4 — asteroid entityId a Miner is extracting from (draws the beam),
   *  or undefined. */
  miningTargetId?: number;
  /** Phase 5 — drone entityId a Turret is aiming at (draws the aim line), or
   *  undefined. */
  turretTargetId?: number;
  /** Coastal defences — the server's turret angles for a defence structure
   *  (arc-local radians, catalogue order), or undefined while they rest. The
   *  drawn barrels ease toward these (the server is the only writer, #12). */
  mountAngles?: number[];
  /** B2 — playerId a Turret is aiming at (an NPC turret engaging a hostile
   *  pilot), or undefined. Mutually exclusive with `turretTargetId`. */
  turretTargetPlayerId?: string;
  /** Batteries plan — current stored power (Battery only; undefined elsewhere). */
  storedPower?: number;
  /** Batteries plan — the Battery's stored-power capacity (readout denominator). */
  storedPowerMax?: number;
  /** Mine Layers — how many of the layer's mines are out in space (one lit
   *  rack lamp each); undefined ⇒ none. */
  minesOut?: number;
  /** Storage — how full the hold is, percent in steps of 10 (the vault's
   *  silos / the cargo bay's containers light up); undefined ⇒ empty. */
  fillPct?: number;
  /** Structure-shapes S10 gauges, 0..1 in steps of 1/GAUGE_STEPS; undefined ⇒
   *  empty / none. An ammo-using kind's magazine; a fuelled kind's burning
   *  unit (undefined when unfuelled); a shield emitter's stun left. */
  ammoFill?: number;
  fuelFill?: number;
  stunFill?: number;
  /** WS-9 (R2.12) — minerals stored at this structure (the Capital's bank). Drives
   *  the world-space capital resource readout. Undefined ⇒ not surfaced. */
  minerals?: number;
  /** Shield-fence plan — the paired pylon's entityId this Shield Pylon projects
   *  a wall span to (undefined when unpaired). Joined to `mirror.swarm` for the
   *  pair's pose to draw + predict the span. */
  shieldWallTo?: number;
  /** A shield emitter's walls are up (all powered, none stunned). Walls are
   *  derived from `connTo` between emitters, plus each gate's own spans. */
  wallActive?: boolean;
  /** Gates: open bits (GATE_OPEN_A = span 0, GATE_OPEN_B = span 1): the door
   *  heading open, derived from the door row (door slice 9). */
  gateOpen?: number;
  /** Solid doors (door slice 9): each door's motion segment (core
   *  `DoorSegment`; position `doorPosAt(seg, tick)`, fully open at
   *  DOOR_POS_MAX). Gate: `doorA` only; airlock: end A and end B. Allocated
   *  once per row, decoded in place. Absent for other kinds. */
  doorA?: { p0: number; t0: number; dir: 1 | -1; level: number };
  doorB?: { p0: number; t0: number; dir: 1 | -1; level: number };
  /** Gates: access setting (GATE_ACCESS_IDS index; undefined ⇒ default). */
  gateAccess?: number;
  /** F3 S1: a Shipyard set to Pack (finished hulls go to storage packed). */
  packOutput?: boolean;
  /** Production (P2b): the selected recipe byte (0/absent = default), the
   *  PROD_STATE, and the good a starved processor waits for (index + 1). */
  recipe?: number;
  prodState?: number;
  prodMissing?: number;
  /** Loop 3L — the loaded cycle's progress, 0..1 (undefined = none); a
   *  Research Lab's job progress (S10). */
  prodFrac?: number;
  /** Loop 3R — the slipway bay of a Shipyard's current build (undefined =
   *  bay 0, the bow) and how many builds are queued behind it (undefined = 0). */
  prodBay?: number;
  prodQueued?: number;
  /** P2d — an ammo-using turret has no munitions. */
  noAmmo?: boolean;
  /** D1 — a Reactor has no fuel (no power). */
  noFuel?: boolean;
  /** Active power — drawing full consumption (else the idle trickle). */
  drawFull?: boolean;
  /** The owner switched it Off (no draw, no work). */
  switchedOff?: boolean;
  /** The owner's power throttle in tenths (0..9); absent ⇒ 100%. */
  throttle?: number;
  /** C2 — someone is breaking into its cargo right now. */
  breach?: boolean;
  /** F2 — a built Territory Lock holding its sector for its owner's side
   *  (its beacon dish turns only then). */
  lockHolding?: boolean;
  /** Hologram pass-through: the body is still a blueprint ghost (the
   *  prediction world lets ships through; `isStructureBodySolid`). */
  ghostBody?: boolean;
  /** Build mirror: placed left-right flipped (x → −x in its local frame,
   *  before rotation; `structureLocalToWorld`). */
  mirror?: boolean;
  /** The slot blueprint (P2b): runs (BP_RUNS_ORIGINAL = original) + quality. */
  bpRuns?: number;
  bpQuality?: number;
  /** Structure-restyle 2e: the rig clip playing on this structure, from its
   *  room-state row (late-join safe). `startTick` is a server tick; the
   *  target is in the HOST frame (y-up, unscaled). Absent: the rig rests.
   *  3e: `holdTicks` / `cargo` time the cargo carried along a holding arm
   *  (`core/articulation/craneCargo.ts`); absent = none. */
  rigClip?: {
    clipId: string; startTick: number; targetX?: number; targetY?: number; holdTicks?: number; cargo?: number;
    /** Scrub (`PlayingClip.from` / `.rate`): door kinds play their door clip
     *  scrubbed from the door segment (`doorClipTime`); absent = a plain clip. */
    from?: number; rate?: number;
  };
  /** Freight dock D5 — the extra crane arms' clips: entry k is movement slot
   *  k + 1 (`rigArms` on the row), undefined = that arm rests. Decoded in
   *  place; never shorter than it was (a slot that went away reads undefined). */
  rigArms?: (StructureRenderState['rigClip'])[];
  /** Build count (job 2E): outputs left before it stops (0 = done);
   *  undefined ⇒ repeats forever. */
  prodCount?: number;
  /** Building panels B4 — the recipes queued after the head (`recipe`), in
   *  order; empty = none. Decoded in place (one array per row). */
  prodQueue?: readonly RecipeId[];
  /** Building panels B4 — the queue repeats (a finished head goes to the back). */
  prodQueueRepeat?: boolean;
  /** Building panels B7 — the recipe the slot blueprint is for (null = no
   *  blueprint, or one for nothing this kind runs). Undefined off processors. */
  bpProduct?: RecipeId | null;
  /** Building panels B7 — recipes with a blueprint in the network's storage
   *  (a queue swaps it in). Decoded in place (one array per row). */
  bpAvailable?: readonly RecipeId[];
  /** v4 T1 — a teleporter: present only for teleporter kinds. */
  teleport?: {
    phase: number;
    phaseMs: number;
    chargePct: number;
    /** Partner entityId; -1 none; -2 in another sector. */
    partner: number;
    rules: number;
    loadGood: number;
    loadQty: number;
    keepGood: number;
    keepQty: number;
    padWeight: number;
    /** T4 — toll, credits per 1000 charge (0 = free). */
    toll: number;
    /** R5 — locking on to this far sector (`tpLockOn`; 0 = not waiting). */
    lockOn: number;
  };
  /** Owning playerId. Drives the inspector's "is this mine?" check AND the
   *  same-owner filter on connection / placement-preview lines — a cross-owner
   *  structure is visible but never draws a connection line to the local grid. */
  owner?: string;
  /** The owner's resolved DISPLAY NAME (server-side). Shown in the inspector;
   *  absent ⇒ orphaned owner (server-logged) → the inspector shows "Unknown". */
  ownerName?: string;
  /** Phase 4 (Leveling & XP, WS-0) — structure level (≥ 1). Read path for the
   *  inspector's `LVL n` line + the Upgrade affordance (the build phase + the
   *  wire field are owned by WS-B4). Absent ⇒ level 1. Discrete scalar —
   *  purity-clean (Invariant #2). */
  level?: number;
}
