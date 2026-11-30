import { z } from 'zod';
import { FIRE_HOLD_REASONS, type FireHoldReason } from '../fireHold.js';

/**
 * RTS command layer, slice 7 — the owner-only `fleet_status` stream.
 *
 * Server → ONE client, ~2 Hz: the status of every AI-flown ship that client's
 * player owns in this room (mode, stance, activity, order, shield...).
 *
 * WHY A MESSAGE AND NOT A SNAPSHOT FIELD (root invariant #16): the snapshot
 * goes to everyone in interest, while a wingman's mode / stance / orders are
 * PRIVATE to its owner. The stream is still state, not an event: every send
 * is the owner's FULL fleet list (the client applies it with `replace: true`),
 * repeated on a fixed cadence, so a late joiner, a reconnect or a lost frame
 * converges within one period. The only skipped sends are "still empty" ones.
 *
 * Compact wire: `s` is an array of fixed-order tuples (see `FleetStatusTuple`).
 * Enums go as indices into the tables below; append-only, never reorder.
 * The tables ARE the fleet command vocabulary: the server's fleet store, the
 * `set_mode` / `set_stance` schemas and the client UI all read them.
 */
export const FLEET_STATUS_MODES = ['patrol', 'defend', 'hunt', 'escort', 'retreat'] as const;
export const FLEET_STATUS_STANCES = ['aggressive', 'defensive', 'holdFire'] as const;
export const FLEET_STATUS_ACTIVITIES = [
  'idle', 'moving', 'patrolling', 'chasing', 'attacking', 'retreating', 'formingUp', 'guarding',
  'searching',
  // Navigation slice 9: no way fits to its goal, so it waits as close as it can get.
  'blocked',
] as const;
export const FLEET_STATUS_ORDERS = ['move', 'attack', 'stop',
  // Fleet salvage: cut / take in a wreck piece or scrap (appended).
  'salvage',
] as const;
/** Slot 6 (morale) is RETIRED; it still accepts the old index range so an
 *  older sender parses (fightOn / fallBack / flee). */
const RETIRED_MORALE_COUNT = 3;

/** A ship's standing job (what it does with no order in hand). */
export type FleetMode = (typeof FLEET_STATUS_MODES)[number];
/** When the ship may open fire. */
export type FleetStance = (typeof FLEET_STATUS_STANCES)[number];
/** What the ship is doing right now (the status panel's line). */
export type FleetActivity = (typeof FLEET_STATUS_ACTIVITIES)[number];
type FleetStatusOrder = (typeof FLEET_STATUS_ORDERS)[number];

/** The formation a group Move flies into (formations F2 / F4; owner-chosen
 *  set). Shared so the client's picker and the server's slot generator
 *  (`server/fleet/fleetSpreadMove.ts`) agree (#15). Wire values: append only. */
export const FLEET_FORMATION_SHAPES = ['wedge', 'lineAbreast', 'column', 'keepShape'] as const;
export type FleetFormationShape = (typeof FLEET_FORMATION_SHAPES)[number];
/** The shape a group Move uses when none is asked for (owner: Wedge). */
export const DEFAULT_FLEET_FORMATION_SHAPE: FleetFormationShape = 'wedge';

/** A one-off order layered on top of the mode: done once, then the mode
 *  resumes from where the ship is. */
export type FleetOrder =
  /** `speed`: Command speed, a fraction of the ship's top speed (absent = full).
   *  `shape`: the group's formation (absent = `DEFAULT_FLEET_FORMATION_SHAPE`). */
  | {
    readonly kind: 'move'; readonly x: number; readonly y: number;
    readonly speed?: number; readonly shape?: FleetFormationShape;
  }
  | { readonly kind: 'attack'; readonly targetId: string }
  | { readonly kind: 'stop' }
  /** Salvage a wreck piece / scrap (`swarm-<n>`); only ships with a mining tool take it. */
  | { readonly kind: 'salvage'; readonly targetId: string };

/** Patrol routes hold this many waypoints (fewer ⇒ defend; extra are dropped). */
export const FLEET_ROUTE_MIN = 2;
export const FLEET_ROUTE_MAX = 16;

const idx = (n: number) => z.number().int().min(0).max(n - 1);
const optIdx = (n: number) => z.number().int().min(-1).max(n - 1);
const optId = z.string().max(64).nullable();
const optNum = z.number().finite().nullable();

/** Most fleet-lock entries one ship carries (slot 14). */
export const FLEET_STATUS_MAX_LOCKS = 4;
/** Lock stage code of a completed lock (`LOCK_STAGE_CODE.locked`); 0 / 1 =
 *  still building (failsafe / acquiring). */
export const FLEET_LOCK_STAGE_LOCKED = 2;

/**
 * The pick id (the id the client's mirror and `resolveEntityPos` know) for a
 * fire-control lock key: `s:<entityId>` → `swarm-<entityId>`, `p:<id>` →
 * `<id>` (a pilot's ship by playerId, an AI-flown hull by shipInstanceId).
 * The inverse of the client's `lockKeyFor` (two-sided lock:
 * `src/client/fleet/fleetLockMarks.contract.test.ts`). Null for a key it
 * does not know.
 */
export function pickIdForLockKey(key: string): string | null {
  if (key.length < 3 || key.charCodeAt(1) !== 58 /* : */) return null;
  const c = key.charCodeAt(0);
  if (c === 115 /* s */) return `swarm-${key.slice(2)}`;
  if (c === 112 /* p */) return key.slice(2);
  return null;
}

/** One lock a fleet ship holds or is building: [target pick id, stage code]. */
const FleetLockTupleSchema = z.tuple([z.string().min(1).max(64), z.number().int().min(0).max(FLEET_LOCK_STAGE_LOCKED)]);

/** Most weapon groups one ship reports in slot 15. */
export const FLEET_STATUS_MAX_GROUPS = 8;

/** One weapon group's intent (slot 15): [groupId, lockSecsLeft|null,
 *  holdCode|null, readySecs|null]. Times are seconds LEFT at send time (game
 *  time); the client counts them down locally (`fleetGroupSecsNow`). */
const FleetGroupTupleSchema = z.tuple([
  z.string().min(1).max(32),
  z.number().finite().min(0).max(3600).nullable(),
  z.number().int().min(0).max(FIRE_HOLD_REASONS.length - 1).nullable(),
  z.number().finite().min(0).max(3600).nullable(),
]);

/** Ship intent S3: how long a gone Target's mark (slot 16) lasts: the
 *  server sends it this long after the Target vanished, the client fades the
 *  line out over it and draws a cross where it was last seen. Game seconds. */
export const FLEET_TARGET_LOST_FADE_SECS = 2;

/** Slot 16: [x, y, ageSecs] where the Target was last seen and how long ago it vanished. */
const FleetTargetLostSchema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite().min(0).max(FLEET_TARGET_LOST_FADE_SECS),
]);

/**
 * One ship. Order:
 *  0 id, 1 mode idx, 2 stance idx, 3 activity idx, 4 targetId|null,
 *  5 RETIRED (was hullPct; sent null), 6 RETIRED (was morale idx; sent -1),
 *  7 squadId|null, 8 order idx (-1 none), 9 orderX|null, 10 orderY|null
 *  (move order dest), 11 escortId|null, 12 route: flat [x0,y0,x1,y1,…]
 *  (patrol) | null, 13 shieldPct (0..100 int | null; appended 2026-11-14,
 *  optional so an older sender still parses; null = unknown, sent only to
 *  reach slot 14), 14 locks: [targetPickId, stageCode][] | null (appended
 *  2026-11-28: what the ship is locking / has locked, from its fire-control
 *  locks; Command view draws a line to each, `FleetOverlay`), 15 groups:
 *  [groupId, lockSecsLeft|null, holdCode|null, readySecs|null][] | null
 *  (ship intent S2b: per weapon group, seconds to its lock, why it holds fire
 *  as a `FIRE_HOLD_REASONS` index (null = not trying), seconds to reloaded),
 *  16 targetLost: [x, y, ageSecs] | null (ship intent S3: its Target is gone,
 *  dead or left, last seen at x, y, ageSecs ago; sent for
 *  `FLEET_TARGET_LOST_FADE_SECS` after, so the owner sees why the line ended).
 *
 * RTS Part A (owner decision): hull % comes from room-state
 * `ShipState.health` (synced for every ship, copied onto the mirror by
 * `syncMirror`), and morale is not reported. The tuple is append-only, so
 * slots 5 and 6 stay and are never filled: the decoder ignores them, and
 * they still accept an older sender's numbers. Shield % stays here for now
 * (no per-ship shield carrier exists for parked hulls).
 */
const FleetStatusTupleSchema = z.tuple([
  z.string().min(1).max(64),
  idx(FLEET_STATUS_MODES.length),
  idx(FLEET_STATUS_STANCES.length),
  idx(FLEET_STATUS_ACTIVITIES.length),
  optId,
  z.number().int().min(0).max(100).nullable(),
  optIdx(RETIRED_MORALE_COUNT),
  optId,
  optIdx(FLEET_STATUS_ORDERS.length),
  optNum,
  optNum,
  optId,
  z.array(z.number().finite()).max(32).nullable(),
  z.number().int().min(0).max(100).nullable().optional(),
  z.array(FleetLockTupleSchema).max(FLEET_STATUS_MAX_LOCKS).nullable().optional(),
  z.array(FleetGroupTupleSchema).max(FLEET_STATUS_MAX_GROUPS).nullable().optional(),
  FleetTargetLostSchema.nullable().optional(),
]);

export const FleetStatusMessageSchema = z
  .object({
    type: z.literal('fleet_status'),
    s: z.array(FleetStatusTupleSchema).max(256),
  })
  .strict();

export type FleetStatusTuple = z.infer<typeof FleetStatusTupleSchema>;
export type FleetStatusMessage = z.infer<typeof FleetStatusMessageSchema>;

/** A decoded fleet lock: what the ship locks and whether it is complete. */
export interface FleetLockWire {
  /** Pick id (playerId / shipInstanceId / `swarm-<n>`). */
  targetId: string;
  /** True once the lock completed; false while it is still building. */
  locked: boolean;
}

/** The lock groups shape the server's `LockSubsystem.wireFor` returns (structural). */
export interface FleetLockGroupsView {
  readonly length: number;
  readonly [i: number]: {
    /** Weapon group id (slot 15 keys on it; the lock slot ignores it). */
    readonly id?: string;
    readonly l: ReadonlyArray<{ readonly t: string; readonly s: number; readonly r?: 1 }>;
  };
}

/**
 * Slot 14 from a ship's fire-control lock groups: one entry per distinct
 * target (its best stage across groups), released (draining) locks skipped,
 * at most {@link FLEET_STATUS_MAX_LOCKS}; null when there are none. `wireId`
 * maps a pick id to the id the owner's client knows (the stream's
 * `wireShipId`). Status stream only (2 Hz UI timer): allocates.
 */
export function fleetLocksSlot(
  groups: FleetLockGroupsView | undefined,
  wireId: (id: string) => string = (id) => id,
): [string, number][] | null {
  if (groups === undefined) return null;
  let out: [string, number][] | null = null;
  for (let gi = 0; gi < groups.length; gi++) {
    const l = groups[gi]!.l;
    for (let i = 0; i < l.length; i++) {
      const k = l[i]!;
      if (k.r === 1 || k.t === '') continue;
      const pick = pickIdForLockKey(k.t);
      if (pick === null) continue;
      const id = wireId(pick);
      out ??= [];
      let found = false;
      for (const e of out) if (e[0] === id) { if (k.s > e[1]) e[1] = k.s; found = true; break; }
      if (!found && out.length < FLEET_STATUS_MAX_LOCKS) out.push([id, Math.max(0, Math.min(FLEET_LOCK_STAGE_LOCKED, k.s))]);
    }
  }
  return out;
}

/** Decoded row (the client's `FleetStatusUpdate` shape, minus nothing). */
export interface FleetStatusRowWire {
  id: string;
  mode: FleetMode;
  stance: FleetStance;
  activity: FleetActivity;
  targetId: string | null;
  /** Shield 0..100 (absent from an older sender). */
  shieldPct?: number;
  squadId?: string;
  orderKind?: FleetStatusOrder;
  orderX?: number;
  orderY?: number;
  escortId?: string;
  route?: [number, number][];
  /** Its fire-control locks (absent: none, or an older sender). */
  locks?: FleetLockWire[];
  /** Per weapon group: lock time left, fire-hold reason, reload left (absent: none, or an older sender). */
  groups?: FleetGroupWire[];
  /** Its Target is gone: where it was last seen and how long ago (game seconds, as SENT). */
  targetLost?: FleetTargetLostWire;
}

/** A decoded "target gone" mark (slot 16). */
export interface FleetTargetLostWire {
  x: number;
  y: number;
  ageSecs: number;
}

/** A decoded weapon group's intent (slot 15). Seconds are as SENT; count down with `fleetGroupSecsNow`. */
export interface FleetGroupWire {
  id: string;
  /** Seconds to the lock completing; 0 once locked; absent = no lock building. */
  lockSecs?: number;
  /** Why it holds fire (`FIRE_HOLD_REASONS`; 'firing' when it fires); absent = not trying. */
  hold?: FireHoldReason;
  /** Seconds to reloaded (with hold 'reloading'). */
  readySecs?: number;
}

/** A sent countdown `secs`, `elapsedSecs` (game time) after it arrived; never below 0. */
export function fleetGroupSecsNow(secs: number, elapsedSecs: number): number {
  return secs > elapsedSecs ? secs - elapsedSecs : 0;
}

/** Encode one decoded row (tests / reference; the server fills tuples in place). */
export function encodeFleetStatusRow(r: FleetStatusRowWire): FleetStatusTuple {
  let route: number[] | null = null;
  if (r.route !== undefined) {
    route = [];
    for (const [x, y] of r.route) route.push(x, y);
  }
  const t: FleetStatusTuple = [
    r.id,
    FLEET_STATUS_MODES.indexOf(r.mode),
    FLEET_STATUS_STANCES.indexOf(r.stance),
    FLEET_STATUS_ACTIVITIES.indexOf(r.activity),
    r.targetId,
    null, // retired: hull
    -1, // retired: morale
    r.squadId ?? null,
    r.orderKind === undefined ? -1 : FLEET_STATUS_ORDERS.indexOf(r.orderKind),
    r.orderX ?? null,
    r.orderY ?? null,
    r.escortId ?? null,
    route,
  ];
  const lost = r.targetLost;
  const more = r.locks !== undefined || r.groups !== undefined || lost !== undefined;
  if (r.shieldPct !== undefined || more) t.push(r.shieldPct ?? null);
  if (r.locks !== undefined) {
    const l: [string, number][] = [];
    for (const k of r.locks) l.push([k.targetId, k.locked ? FLEET_LOCK_STAGE_LOCKED : 1]);
    t.push(l);
  } else if (r.groups !== undefined || lost !== undefined) t.push(null);
  if (r.groups !== undefined) {
    const g: [string, number | null, number | null, number | null][] = [];
    for (const k of r.groups) {
      g.push([k.id, k.lockSecs ?? null, k.hold === undefined ? null : FIRE_HOLD_REASONS.indexOf(k.hold), k.readySecs ?? null]);
    }
    t.push(g);
  } else if (lost !== undefined) t.push(null);
  if (lost !== undefined) t.push([lost.x, lost.y, lost.ageSecs]);
  return t;
}

/** Decode one validated tuple. */
export function decodeFleetStatusRow(t: FleetStatusTuple): FleetStatusRowWire {
  // Slots 5 and 6 are retired (hull, morale): ignored.
  const [id, mode, stance, activity, targetId, , , squadId, order, ox, oy, escortId, route, shieldPct, locks, groups, lost] = t;
  const row: FleetStatusRowWire = {
    id,
    mode: FLEET_STATUS_MODES[mode]!,
    stance: FLEET_STATUS_STANCES[stance]!,
    activity: FLEET_STATUS_ACTIVITIES[activity]!,
    targetId,
  };
  if (shieldPct !== undefined && shieldPct !== null) row.shieldPct = shieldPct;
  if (squadId !== null) row.squadId = squadId;
  if (order >= 0) row.orderKind = FLEET_STATUS_ORDERS[order]!;
  if (ox !== null) row.orderX = ox;
  if (oy !== null) row.orderY = oy;
  if (escortId !== null) row.escortId = escortId;
  if (route !== null) {
    const pts: [number, number][] = [];
    for (let i = 0; i + 1 < route.length; i += 2) pts.push([route[i]!, route[i + 1]!]);
    row.route = pts;
  }
  if (locks !== undefined && locks !== null && locks.length > 0) {
    const out: FleetLockWire[] = [];
    for (const [targetId, stage] of locks) out.push({ targetId, locked: stage === FLEET_LOCK_STAGE_LOCKED });
    row.locks = out;
  }
  if (groups !== undefined && groups !== null && groups.length > 0) {
    const out: FleetGroupWire[] = [];
    for (const [gid, lockSecs, hold, readySecs] of groups) {
      const g: FleetGroupWire = { id: gid };
      if (lockSecs !== null) g.lockSecs = lockSecs;
      if (hold !== null) g.hold = FIRE_HOLD_REASONS[hold]!;
      if (readySecs !== null) g.readySecs = readySecs;
      out.push(g);
    }
    row.groups = out;
  }
  if (lost !== undefined && lost !== null) row.targetLost = { x: lost[0], y: lost[1], ageSecs: lost[2] };
  return row;
}
