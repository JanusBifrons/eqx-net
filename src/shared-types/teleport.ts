/**
 * Teleporters (plan soft-leaping-truffle v4, T1). Shared by server and client
 * (invariant #15): pad sizes, the charge a jump needs, the jump cycle's
 * phases and timings, and the owner's firing rules.
 *
 * A teleporter pairs with exactly one partner. A jump is a two-way SWAP: what
 * sits on each pad (ships, and each pad's own hold) trades places at the same
 * moment. Each end charges its own capacitor from the grid's spare power; only
 * the end that fires spends a charge, and the charge depends only on distance.
 */
import { z } from 'zod';
import { GOOD_IDS } from './goods.js';
import { ALIEN_GATE_SEAL_APOTHEM, ALIEN_GATE_SEAL_SPANS, alienGateSealSpan } from './alienGateSeal.js';
import {
  FLOWER_CHAMBER_DOOR_HALF, FLOWER_CHAMBER_FLOOR, FLOWER_CHAMBER_PARTS, FLOWER_CHAMBER_WALL, FLOWER_TOWER_CENTERS,
  FLOWER_TOWER_NORMALS, FLOWER_TOWER_SIDE, HEX_CHAMBER_DOOR_HALF, HEX_CHAMBER_FLOOR, HEX_CHAMBER_PARTS, HEX_TOWER_CENTERS,
  HEX_TOWER_SIDE, onFlowerFloor, onHexFloor, type PadFloor,
  FLOWER_DOOR_LINE, HEX_DOOR_LINE, chamberDoorSectionCentre, chamberDoorSectionLen,
} from './teleportPadFloor.js';

// The pad floors, the hex and plate chambers, the closing push and the arrival
// turn live in `teleportPadFloor.ts` (S7, the 600-line cap); re-exported here.
export {
  FLOWER_CHAMBER_DOOR_HALF, FLOWER_CHAMBER_FLOOR, FLOWER_CHAMBER_FLOOR_POLY, FLOWER_CHAMBER_KEEP, FLOWER_CHAMBER_OUTLINE,
  FLOWER_CHAMBER_PARTS, FLOWER_CHAMBER_WALL, FLOWER_TOWER_CENTERS, FLOWER_TOWER_NORMALS, FLOWER_TOWER_SIDE,
  flowerFloorHalfWidth, onFlowerFloor, FLOWER_DOOR_LINE,
  HEX_CHAMBER_DOOR_HALF, HEX_CHAMBER_FLOOR, HEX_CHAMBER_OUTER, HEX_CHAMBER_PARTS, HEX_TOWER_CENTERS, HEX_TOWER_RING,
  HEX_TOWER_SIDE, PAD_PUSH_ACCEL, endAtTowers, PAD_PUSH_MARGIN, hexFloorHalfWidth, onHexFloor, padArrivalOffsetInto, padPushDir,
  type PadFloor,
} from './teleportPadFloor.js';

export const TELEPORTER_KINDS = ['teleporter', 'teleporter_large', 'alien_gate', 'pocket_pad'] as const;
export type TeleporterKind = (typeof TELEPORTER_KINDS)[number];

export function isTeleporterKind(kind: string | null | undefined): kind is TeleporterKind {
  return kind === 'teleporter' || kind === 'teleporter_large' || kind === 'alien_gate' || kind === 'pocket_pad';
}

/** v4 A — the Ancients' border gate: a teleporter nobody owns or builds. */
export function isAlienGateKind(kind: string | null | undefined): kind is 'alien_gate' {
  return kind === 'alien_gate';
}

/**
 * A teleporter that costs nothing and belongs to no grid: the Ancients' gates
 * and the transit pads between pockets (W1b). No capacitor, always "powered",
 * ships only (no pad hold), can't be damaged. Only gates jump on a timetable.
 */
export function isFreeTeleporterKind(kind: string | null | undefined): kind is 'alien_gate' | 'pocket_pad' {
  return kind === 'alien_gate' || kind === 'pocket_pad';
}

export interface PadSpec {
  /** Size of the open floor: a ship whose centre is on it rides. A `square`
   *  floor's half side; a `hex` floor's inradius (the wall band's inner face);
   *  a `flower` floor's reach along the doorway axis (the door wall's inner
   *  face; the floor itself is `FLOWER_CHAMBER_FLOOR_POLY`). */
  readonly padRadius: number;
  /** The floor's shape (`teleportPadFloor.ts`): `onPad`, the push and the
   *  towers read it. */
  readonly floor: PadFloor;
  /** Half the doorway at each local ±y end (`padDoorwayHalf`). */
  readonly doorHalf: number;
  /** Weight the pad's own hold carries. */
  readonly padCapacity: number;
  /** Side of each corner post (the solid parts; ships enter between them),
   *  and the wall band (`padHalfExtent` = padRadius + post). The plate
   *  chamber's towers are bigger than its band (`padPostHalf`). The Ancients'
   *  gate has none; its value only pads `padHalfExtent`. */
  readonly post: number;
  /** Number of posts round the pad (0: the Ancients' gate, redesign A3). */
  readonly posts: number;
  /** Teleporter roles R1: where its partner may be (`pairReachRefusal`). */
  readonly reach: PadReach;
}

/**
 * Pad sizes. A small pad fits a squad of small ships plus one medium or large
 * hull squeezed in; a large pad is sized for capital ships to come.
 *
 * Structure shapes S7: the small pad is the one-hex CHAMBER (`floor: 'hex'`,
 * `teleportPadFloor.ts`): floor inradius 439, walls out to the 519 keep line
 * (`padHalfExtent` = padRadius + post), six corner towers, a 320 doorway in
 * each flat ±y side. The doorway is explicit (`doorHalf`), no longer half the
 * pad.
 *
 * Structure shapes P10: the large pad is the PLATE chamber (`floor:
 * 'flower'`): the same chamber with its walls on a whole deck plate's keep
 * line (1819 u out along the doorway axis), 8 towers at the petal tips and a
 * 430 doorway in each door petal's end.
 */
export const PAD_SPECS: Readonly<Record<TeleporterKind, PadSpec>> = Object.freeze({
  teleporter: { padRadius: HEX_CHAMBER_FLOOR, floor: 'hex', doorHalf: HEX_CHAMBER_DOOR_HALF, padCapacity: 400, post: HEX_TOWER_SIDE, posts: 6, reach: 'sector' },
  teleporter_large: { padRadius: FLOWER_CHAMBER_FLOOR, floor: 'flower', doorHalf: FLOWER_CHAMBER_DOOR_HALF, padCapacity: 4000, post: FLOWER_CHAMBER_WALL, posts: 8, reach: 'galaxy' },
  // v4 A — bigger than a small pad; no hold (alien gates carry ships only).
  // Redesign A3 — no posts: its inner ring seals it (`alienGateSeal.ts`); it
  // rides everyone inside that round seal (`isRoundPadKind`), not this floor.
  alien_gate: { padRadius: 640, floor: 'square', doorHalf: 320, padCapacity: 0, post: 100, posts: 0, reach: 'galaxy' },
  // W1b — the small pad's chamber; ships only.
  pocket_pad: { padRadius: HEX_CHAMBER_FLOOR, floor: 'hex', doorHalf: HEX_CHAMBER_DOOR_HALF, padCapacity: 0, post: HEX_TOWER_SIDE, posts: 6, reach: 'sector' },
});

// ── Reach (teleporter roles R1) ─────────────────────────────────────────────

/**
 * Where a pad's partner may be: 'sector' = only a pad in the SAME sector (the
 * small teleporter, the pocket pads); 'galaxy' = only a pad in ANOTHER sector
 * (the large teleporter, the Ancients' gate).
 */
export type PadReach = 'sector' | 'galaxy';

export function padReach(kind: TeleporterKind): PadReach {
  return PAD_SPECS[kind].reach;
}

/** Why a pair breaks the reach rule (the client may word it; R2). */
export type PairReachRefusal = 'sector_only' | 'galaxy_only' | 'reach_mismatch';

/** The default player-facing line for each refusal. */
export const PAIR_REACH_TEXT: Readonly<Record<PairReachRefusal, string>> = Object.freeze({
  sector_only: 'Small teleporters only link within this sector',
  galaxy_only: 'Large teleporters only link to another sector',
  reach_mismatch: 'Small and large teleporters cannot link to each other',
});

/**
 * THE reach rule, called by every pairing path: both pads have the same
 * reach, and `sameSector` matches it. Null = allowed; else why not, from
 * pad `a`'s side (the one being paired).
 */
export function pairReachRefusal(a: TeleporterKind, b: TeleporterKind, sameSector: boolean): PairReachRefusal | null {
  const ra = PAD_SPECS[a].reach;
  if (ra === 'sector' && !sameSector) return 'sector_only';
  if (ra === 'galaxy' && sameSector) return 'galaxy_only';
  return PAD_SPECS[b].reach === ra ? null : 'reach_mismatch';
}

export function pairReachOk(a: TeleporterKind, b: TeleporterKind, sameSector: boolean): boolean {
  return pairReachRefusal(a, b, sameSector) === null;
}

/** S7 — a pad kind whose floor is the one-hex chamber (`floor: 'hex'`). */
export function isHexPadKind(kind: string | null | undefined): kind is 'teleporter' | 'pocket_pad' {
  return isTeleporterKind(kind) && PAD_SPECS[kind].floor === 'hex';
}

/** A chamber whose solid parts are polygons, not boxes: the hex chamber and
 *  the plate chamber (P10, `floor: 'flower'`). They turn by
 *  `HEX_CHAMBER_TURN_STEP` and their parts are `padChamberParts`. */
export function isPolyPadKind(kind: string | null | undefined): kind is 'teleporter' | 'teleporter_large' | 'pocket_pad' {
  return isTeleporterKind(kind) && (PAD_SPECS[kind].floor === 'hex' || PAD_SPECS[kind].floor === 'flower');
}

/** A polygon chamber's solid parts (`HEX_CHAMBER_PARTS`,
 *  `FLOWER_CHAMBER_PARTS`; kind frame, convex, CCW, frozen), else null. THE
 *  one source for the B shape and the collider. */
export function padChamberParts(kind: string | null | undefined): ReadonlyArray<ReadonlyArray<Readonly<{ x: number; y: number }>>> | null {
  if (!isTeleporterKind(kind)) return null;
  const f = PAD_SPECS[kind].floor;
  return f === 'hex' ? HEX_CHAMBER_PARTS : f === 'flower' ? FLOWER_CHAMBER_PARTS : null;
}

/** A polygon chamber's door-section length (`chamberDoorSectionLen`). */
export function padDoorSectionLen(kind: TeleporterKind): number {
  return chamberDoorSectionLen(PAD_SPECS[kind].doorHalf);
}

/** Centre of telescoping section `i` of a polygon chamber's right leaf of the
 *  +y doorway, shut or open, kind frame (`chamberDoorSectionCentre`): on the
 *  wall band's centre line, open stacked beside the doorway (the plate
 *  chamber: in the flat-side corner, where the door wall meets the next). */
export function padDoorSectionCentre(kind: TeleporterKind, i: number, open: boolean): { x: number; y: number } {
  const line = PAD_SPECS[kind].floor === 'flower' ? FLOWER_DOOR_LINE : HEX_DOOR_LINE;
  return chamberDoorSectionCentre(PAD_SPECS[kind].doorHalf, line, i, open);
}

// ── Charge ──────────────────────────────────────────────────────────────────

/** A cross-sector hop counts as this many world units of distance. */
export const TELEPORT_HOP_DISTANCE_U = 20_000;
/** Every jump costs this much, however short. */
export const JUMP_BASE_CHARGE = 600;
/** Charge per world unit of distance. */
export const JUMP_CHARGE_PER_U = 0.15;

/**
 * The charge a jump needs. Only distance matters (user ruling 2026-11-02): in
 * one sector it is the straight-line distance between the pads; across
 * sectors each hop counts as `TELEPORT_HOP_DISTANCE_U`. A mid-size base's
 * spare power refills an in-sector jump in about a minute or two.
 */
export function jumpCharge(distanceU: number): number {
  return Math.round(JUMP_BASE_CHARGE + JUMP_CHARGE_PER_U * Math.max(0, distanceU));
}

/** The jump distance between two pads (`hops` = 0 in the same sector). */
export function jumpDistance(hops: number, ax: number, ay: number, bx: number, by: number): number {
  return hops > 0 ? hops * TELEPORT_HOP_DISTANCE_U : Math.hypot(bx - ax, by - ay);
}

// ── The jump cycle (like train doors closing) ───────────────────────────────

/**
 * 0 idle; 1 armed (everyone on either pad is warned); 2 closing (a slow shield
 * iris closes round the edge, gently pushing straddlers in or out); 3 sealed
 * (the barrier is solid, the pad charges up); then the swap; 4 open (the iris
 * opens again). Both pads run it together.
 */
export const TP_PHASE = Object.freeze({ IDLE: 0, ARMED: 1, CLOSING: 2, SEALED: 3, OPEN: 4 });
export type TpPhase = 0 | 1 | 2 | 3 | 4;

/** How long each phase lasts (ms), before any test speed-up. */
export const TP_PHASE_MS: Readonly<Record<1 | 2 | 3 | 4, number>> = Object.freeze({ 1: 5000, 2: 4000, 3: 3000, 4: 2000 });
/** Teleporter roles R5 — a jump between sectors charges (ARMED) at least this
 *  long, and on until the far sector is loaded and awake ("Locking on"). */
export const TP_GALAXY_MIN_CHARGE_MS = 5000;
/** R5 — a jump still locking on this long after arming is cancelled. */
export const TP_GALAXY_LOCK_CAP_MS = 60_000;

// ── Alien gates (v4 A) ──────────────────────────────────────────────────────

/** An alien gate jumps on its own once a minute. */
export const ALIEN_GATE_INTERVAL_MS = 60_000;
/** Its jump cycle runs at this fraction of a built teleporter's (~5 s). */
export const ALIEN_GATE_CYCLE_SCALE = 0.36;

/**
 * Where in the minute a twinned pair of gates jumps (ms), from the two sector
 * keys: the same for both ends (order doesn't matter), different between
 * pairs so the galaxy's gates don't all fire at once.
 */
export function alienGateOffsetMs(sectorA: string, sectorB: string): number {
  const key = sectorA < sectorB ? `${sectorA}|${sectorB}` : `${sectorB}|${sectorA}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % ALIEN_GATE_INTERVAL_MS;
}

/** The first timetabled jump (ms since epoch) after `nowMs`: every
 *  `intervalMs` (a test speed-up shortens it), at `offsetMs` into each. */
export function nextAlienGateJumpMs(nowMs: number, offsetMs: number, intervalMs: number = ALIEN_GATE_INTERVAL_MS): number {
  const off = offsetMs % intervalMs;
  const base = Math.floor((nowMs - off) / intervalMs) * intervalMs + off;
  return base > nowMs ? base : base + intervalMs;
}

/** The phase after `p` (the swap happens leaving SEALED). */
export function nextTpPhase(p: TpPhase): TpPhase {
  return p === TP_PHASE.OPEN ? TP_PHASE.IDLE : ((p + 1) as TpPhase);
}

// ── Firing rules ────────────────────────────────────────────────────────────

/** "Fire when the pad holds at least `qty`": of one good, or total weight. */
export const LoadedRuleSchema = z
  .object({ good: z.enum(GOOD_IDS).nullable(), qty: z.number().int().min(1).max(100_000) })
  .strict();

/**
 * The owner's firing rules; the first one met fires (Manual is always
 * available as a button). `keepLoaded` tops the pad hold up from base storage
 * every pulse.
 */
export const TeleportRulesSchema = z
  .object({
    whenCharged: z.boolean(),
    shipBoards: z.boolean(),
    loaded: LoadedRuleSchema.nullable(),
    keepLoaded: z.object({ good: z.enum(GOOD_IDS), qty: z.number().int().min(1).max(100_000) }).strict().nullable(),
  })
  .strict();
export type TeleportRules = z.infer<typeof TeleportRulesSchema>;

export const DEFAULT_TELEPORT_RULES: TeleportRules = Object.freeze({
  whenCharged: false,
  shipBoards: false,
  loaded: null,
  keepLoaded: null,
});

/** A ship must sit on the pad this long before "when a ship boards" fires. */
export const SHIP_BOARD_DWELL_MS = 3000;

/** The partner of a teleporter: its sector and structure uid. */
export interface TeleportPartner {
  sectorKey: string;
  uid: string;
}

// ── Room-state encoding (A2 rules: assign only on change) ────────────────────

/** `tpRules` bit flags. */
export const TP_RULE_CHARGED = 1;
export const TP_RULE_BOARDS = 2;
export const TP_RULE_LOADED = 4;
export const TP_RULE_KEEP = 8;

/** `tpPartner` when the partner is in another sector (T3). */
export const TP_PARTNER_REMOTE = -2;

// ── Messages (strict; owner-gated server-side) ──────────────────────────────

const entityId = z.number().int().nonnegative();

/** Pair two of the sender's teleporters in this sector. */
export const TeleportPairSchema = z
  .object({ type: z.literal('teleport_pair'), entityId, partnerEntityId: entityId })
  .strict();
export const TeleportUnpairSchema = z.object({ type: z.literal('teleport_unpair'), entityId }).strict();
/** Fire now (Manual). */
export const TeleportFireSchema = z.object({ type: z.literal('teleport_fire'), entityId }).strict();
export const SetTeleportRulesSchema = z
  .object({ type: z.literal('set_teleport_rules'), entityId, rules: TeleportRulesSchema })
  .strict();
/** Move goods from base storage onto the pad (or all of the pad back). */
export const TeleportPadLoadSchema = z
  .object({ type: z.literal('teleport_pad_load'), entityId, good: z.enum(GOOD_IDS), qty: z.number().int().min(1).max(100_000) })
  .strict();
export const TeleportPadUnloadSchema = z.object({ type: z.literal('teleport_pad_unload'), entityId }).strict();

// ── Pad geometry (the ONE source: collider, hits, drawing; #15) ─────────────

/** Half the footprint side: the pad plus its ring of posts. */
export function padHalfExtent(kind: TeleporterKind): number {
  const s = PAD_SPECS[kind];
  return s.padRadius + s.post;
}

/**
 * Teleporter redesign T1: the pad kinds whose pad is a walled CHAMBER. Corner
 * towers, solid walls, and a doorway at each local ±y end closed by a pair of
 * blast-door leaves (rig `tp-doors`); ships enter and leave only through the
 * doorways, along local y. The Ancients' gate has no posts (redesign A3): its
 * inner ring closes into a solid circle while SEALED (`alienGateSeal.ts`).
 */
export function isPadChamberKind(kind: string | null | undefined): kind is 'teleporter' | 'teleporter_large' | 'pocket_pad' {
  return kind === 'teleporter' || kind === 'teleporter_large' || kind === 'pocket_pad';
}

/**
 * Half-width of a chamber's doorway (local x; the doorways are the local ±y
 * ends): the pad's explicit `doorHalf`. 320 wide on the small pads (the
 * biggest non-capital hull, a cruiser, is 260 across with its shield) and 430
 * on the large pad (S7b: the plate chamber); no capital fits through either.
 * A ship-scale test checks every hull against it (invariant #18). The stub
 * beside a doorway is short (71 u on the hex chamber, 38 u at the floor on
 * the plate chamber), so each leaf is three telescoping sections that stack
 * in it (`padDoorSectionCentre`; on the plate chamber in the flat-side
 * corner, where the door wall turns into the next wall).
 */
export function padDoorwayHalf(kind: TeleporterKind): number {
  return PAD_SPECS[kind].doorHalf;
}

/** A unit outward normal (a post's socket face). */
type Normal = readonly [number, number];

interface PostLayout {
  readonly pts: ReadonlyArray<readonly [number, number]>;
  readonly normals: readonly Normal[];
}

/** The plate chamber's towers (`FLOWER_TOWER_CENTERS`), each facing out
 *  along its petal tip's bisector. */
const FLOWER_POSTS: PostLayout = Object.freeze({ pts: FLOWER_TOWER_CENTERS, normals: FLOWER_TOWER_NORMALS });

/** The Ancients' gate has no posts (redesign A3). */
const NO_POSTS: PostLayout = Object.freeze({ pts: Object.freeze([]), normals: Object.freeze([]) });

/** Square-chamber socket faces: bottom (−y), right (+x), top (+y), left (−x). */
const SIDE_NORMALS: readonly Normal[] = [[0, -1], [1, 0], [0, 1], [-1, 0]];

/** The hex chamber's towers (`HEX_TOWER_CENTERS`), each facing straight out. */
const HEX_POSTS: PostLayout = Object.freeze({
  pts: HEX_TOWER_CENTERS,
  normals: Object.freeze(HEX_TOWER_CENTERS.map(([x, y]) => { const l = Math.hypot(x, y); return Object.freeze([x / l, y / l] as const); })),
});

/** A chamber's towers. Square floor: the four corners, and any more spread
 *  evenly along the two side walls (local ±x), never on the doorway ends
 *  (±y); each corner tower faces the side its perimeter run starts on. Hex
 *  floor: the six corners (`HEX_TOWER_CENTERS`), each facing out radially. */
function chamberLayout(k: TeleporterKind, h: number): PostLayout {
  if (PAD_SPECS[k].floor === 'hex') return HEX_POSTS;
  if (PAD_SPECS[k].floor === 'flower') return FLOWER_POSTS;
  const perWall = Math.max(0, Math.round((PAD_SPECS[k].posts - 4) / 2));
  const step = (2 * h) / (perWall + 1);
  const pts: Array<readonly [number, number]> = [[-h, -h], [h, -h]];
  const sides: number[] = [0, 1];
  for (let i = 1; i <= perWall; i++) { pts.push([h, -h + i * step]); sides.push(1); }
  pts.push([h, h], [-h, h]);
  sides.push(2, 3);
  for (let i = 1; i <= perWall; i++) { pts.push([-h, h - i * step]); sides.push(3); }
  return { pts, normals: sides.map((s) => SIDE_NORMALS[s]!) };
}

const POST_LAYOUT: Readonly<Record<TeleporterKind, PostLayout>> = (() => {
  const out = {} as Record<TeleporterKind, PostLayout>;
  for (const k of TELEPORTER_KINDS) {
    const h = padHalfExtent(k) - PAD_SPECS[k].post / 2;
    // Perimeter order (each tower's neighbour is the next one).
    out[k] = isPadChamberKind(k) ? chamberLayout(k, h) : NO_POSTS;
  }
  return out;
})();

/** The unit outward normal each post's cable socket faces (parallel to
 *  `padPostCenters`): a square chamber's side normal, a hex chamber's radius. */
export function padPostNormals(kind: TeleporterKind): readonly Normal[] {
  return POST_LAYOUT[kind].normals;
}

/** Centres of a pad's posts (a chamber's towers), local frame, in perimeter
 *  order. */
export function padPostCenters(kind: TeleporterKind): ReadonlyArray<readonly [number, number]> {
  return POST_LAYOUT[kind].pts;
}

/** Half a post's side: its socket face's distance from its centre (the
 *  plate chamber's towers, `FLOWER_TOWER_SIDE`, are bigger than its band). */
export function padPostHalf(kind: TeleporterKind): number {
  return (PAD_SPECS[kind].floor === 'flower' ? FLOWER_TOWER_SIDE : PAD_SPECS[kind].post) / 2;
}

/** The pad is its floor inside the walls, in the pad's local frame: the
 *  square |dx|, |dy| ≤ padRadius, or the flat-top hex of inradius padRadius
 *  (`floor: 'hex'`). A chamber turned by `angle` (rad) turns its floor too.
 *  The Ancients' gate (redesign A3) rides everyone inside its seal: the disc
 *  of radius `ALIEN_GATE_SEAL_APOTHEM`, so `angle` does not matter. */
export function onPad(kind: TeleporterKind, cx: number, cy: number, x: number, y: number, angle = 0): boolean {
  let dx = x - cx, dy = y - cy;
  if (isRoundPadKind(kind)) return dx * dx + dy * dy <= ALIEN_GATE_SEAL_APOTHEM * ALIEN_GATE_SEAL_APOTHEM;
  const r = PAD_SPECS[kind].padRadius;
  if (angle !== 0 && isPadChamberKind(kind)) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const lx = dx * c + dy * s;
    dy = -dx * s + dy * c;
    dx = lx;
  }
  if (PAD_SPECS[kind].floor === 'hex') return onHexFloor(r, dx, dy);
  if (PAD_SPECS[kind].floor === 'flower') return onFlowerFloor(dx, dy);
  return Math.abs(dx) <= r && Math.abs(dy) <= r;
}

/** Redesign A3 — a pad whose ride area and seal are round (the Ancients'
 *  gate): the disc inside its sealed inner ring, not a square. */
export function isRoundPadKind(kind: string | null | undefined): kind is 'alien_gate' {
  return kind === 'alien_gate';
}

/** The closing push's `half` for a pad (`PadForceField.half`): the seal's
 *  apothem on a round pad, else the floor's padRadius (a square's half side,
 *  a hex's inradius; on a hex `padPushDir` takes the width at the ship). */
export function padPushHalf(kind: TeleporterKind): number {
  return isRoundPadKind(kind) ? ALIEN_GATE_SEAL_APOTHEM : PAD_SPECS[kind].padRadius;
}

/** How many iris spans a pad has. Only the Ancients' gate has an iris: its
 *  inner ring, sealed as `ALIEN_GATE_SEAL_SPANS` chords. A chamber pad is
 *  sealed by its blast doors (redesign T2). */
export function padIrisSpanCount(kind: TeleporterKind): number {
  return isRoundPadKind(kind) ? ALIEN_GATE_SEAL_SPANS : 0;
}

/** Iris span `i` (local frame), `0 ≤ i < padIrisSpanCount(kind)`: one chord of
 *  the Ancients' gate's seal round its inner ring (`alienGateSealSpan`); the
 *  spans close a loop. Solid only while SEALED. The ONE source for the
 *  server's iris walls and the client's derived walls (#15). */
export function padIrisSpanLocal(kind: TeleporterKind, i: number, out: { ax: number; ay: number; bx: number; by: number }): void {
  if (!isRoundPadKind(kind)) throw new Error(`padIrisSpanLocal: ${kind} has no iris`);
  alienGateSealSpan(i, out);
}

// ── T3 — pairing across sectors ─────────────────────────────────────────────

/** Ask for the sender's other teleporters, in every sector. */
export const TeleportCandidatesQuerySchema = z
  .object({ type: z.literal('teleport_candidates'), entityId })
  .strict();
/** Pair with one of the sender's teleporters anywhere (by sector + uid). */
export const TeleportPairRemoteSchema = z
  .object({
    type: z.literal('teleport_pair_remote'),
    entityId,
    sectorKey: z.string().min(1).max(64),
    uid: z.string().min(1).max(64),
  })
  .strict();
/** The reply: candidates by name ("Teleporter · Verdance"), never raw ids
 *  on screen (the uid only rides back in the pair request). */
export const TeleportCandidatesReplySchema = z.object({
  type: z.literal('teleport_candidates'),
  entityId,
  items: z.array(z.object({ sectorKey: z.string(), uid: z.string(), label: z.string() })).max(200),
});
export type TeleportCandidatesReply = z.infer<typeof TeleportCandidatesReplySchema>;

// ── T4 — tolls and pairing with another owner ───────────────────────────────

/** A teleporter's toll: credits per 1000 charge of the jump, and what happens
 *  to a rider who doesn't pay (they still ride). */
export const TeleportTollSchema = z
  .object({
    per1000: z.number().int().min(0).max(10_000),
    nonPayer: z.enum(['standing', 'hostile']),
  })
  .strict();
export type TeleportToll = z.infer<typeof TeleportTollSchema>;

/** The toll for one rider on a jump needing `required` charge. */
export function tollFor(required: number, per1000: number): number {
  return Math.max(0, Math.ceil((required * per1000) / 1000));
}

/** v4 H — an NPC transit teleporter's toll: credits per 1000 charge, and a
 *  non-payer only loses standing. */
export const NPC_LINK_TOLL: TeleportToll = Object.freeze({ per1000: 5, nonPayer: 'standing' });

/** A rider who rides without paying loses this much of the owner's standing
 *  (unless the owner makes non-payers hostile instead). */
export const TOLL_DODGE_STANDING = -5;

/** `tpRules` bit: non-payers become hostile (else they lose standing). */
export const TP_RULE_TOLL_HOSTILE = 16;

export const SetTeleportTollSchema = z
  .object({ type: z.literal('set_teleport_toll'), entityId, toll: TeleportTollSchema.nullable() })
  .strict();

/** Server → a rider on an armed pad: pay this toll? `padId` names the pad. */
export const TollPromptSchema = z.object({
  type: z.literal('teleport_toll'),
  padId: z.number().int().nonnegative(),
  credits: z.number().int().nonnegative(),
  /** The owner, by name. */
  ownerName: z.string(),
});
export type TollPrompt = z.infer<typeof TollPromptSchema>;

/** A rider's answer. Always / Never are remembered for that owner's faction. */
export const TollAnswerSchema = z
  .object({
    type: z.literal('teleport_toll_answer'),
    padId: z.number().int().nonnegative(),
    answer: z.enum(['pay', 'decline', 'always', 'never']),
  })
  .strict();
export type TollAnswer = z.infer<typeof TollAnswerSchema>['answer'];

/** Ask another owner to pair their teleporter (`entityId`, here) with one of
 *  yours (`sectorKey` + `uid`). They accept or decline. */
export const TeleportPairRequestSchema = z
  .object({
    type: z.literal('teleport_pair_request'),
    entityId,
    sectorKey: z.string().min(1).max(64),
    uid: z.string().min(1).max(64),
  })
  .strict();
/** Server → the other owner: a pairing request, by name. */
export const PairRequestPromptSchema = z.object({
  type: z.literal('teleport_pair_request'),
  requestId: z.string(),
  fromName: z.string(),
  /** "Their Teleporter · Verdance → your Teleporter · 1.3 km". */
  label: z.string(),
});
export type PairRequestPrompt = z.infer<typeof PairRequestPromptSchema>;
export const TeleportPairAnswerSchema = z
  .object({ type: z.literal('teleport_pair_answer'), requestId: z.string().min(1).max(64), accept: z.boolean() })
  .strict();
