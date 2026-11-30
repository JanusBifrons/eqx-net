/**
 * Gate geometry — zone-pure (plan soft-leaping-truffle v2, phase V gates).
 *
 * Two gate kinds, both ONE structure:
 *   - Shield Gate (`shield_gate`, 416×72): two 120-wide towers with a shield span between
 *     them. Ships pass through the gap when the span is open.
 *   - Shield Airlock (`shield_airlock`, 392×260): a chamber. Solid side walls,
 *     a post at each corner, and a shield span across each end (A = local +y,
 *     B = local −y). Ships travel along local y; it opens one end or the other,
 *     never both.
 *
 * Everything here is in the structure's GAME-local frame (y up, before the
 * body's rotation). Server and client both read it, so the colliders, the
 * span walls, the approach zones and the drawing all agree (invariant #15).
 */
import type { StructureKindId } from '../../shared-types/structureKinds.js';
import {
  AIRLOCK_END_Y as AL_END_Y,
  AIRLOCK_OPENING,
  AIRLOCK_POST_D,
  AIRLOCK_POST_W,
  AIRLOCK_POSTS,
  AIRLOCK_POST_X as AL_POST_X,
  AIRLOCK_W,
  GATE_DEPTH,
  GATE_OPENING,
  GATE_POST_W,
  GATE_POSTS,
  GATE_W,
} from '../../shared-types/structureKinds/gatePosts.js';
import { PAD_SPECS, TELEPORTER_KINDS, isPadChamberKind, isPolyPadKind, isTeleporterKind, padChamberParts, padPostCenters } from '../../shared-types/teleport.js';
import { padChamberWalls } from './padChamber.js';
import { structureLocalToWorld } from '../../shared-types/structureKinds/geometry.js';
import { structureParts } from '../../shared-types/structureKinds/outline.js';
import { SHIPYARD_SLIP_HALF_W } from '../articulation/rigs/heavyIndustry.js';
import { getShipKind, isShipKindId } from '../../shared-types/shipKinds.js';
import { tuningFor } from '../../shared-types/shipScale/lookup.js';

export type GateType = 'gate' | 'airlock';

// Post sizes, widths and post centres live in shared-types (one copy for the
// gate geometry here and the cable sockets).
export { GATE_POST_W, GATE_DEPTH, AIRLOCK_POST_W, AIRLOCK_POST_D } from '../../shared-types/structureKinds/gatePosts.js';
/** Airlock side-wall thickness. */
export const AIRLOCK_WALL = 40;
/** Collider thickness of a thin static gate-wall cuboid (the teleporter iris uses it). */
export const GATE_SPAN_THICKNESS = 22;
/** How far in front of / behind a gate (local y) an admitted ship opens it.
 *  Deep enough that the open state reaches a client before its ship meets the
 *  span: ~300 u covers a fast ship over a 200 ms round trip plus the 100 ms
 *  gate tick. */
export const GATE_APPROACH_DEPTH = 300;
/** A gate closes this long after its approach zone empties. */
export const GATE_CLOSE_HOLD_MS = 1200;
/** An airlock closes the entry end this long after the ship is fully inside. */
export const AIRLOCK_CYCLE_HOLD_MS = 350;

/** Solid gate doors (plan door-power): seconds a door takes to travel fully
 *  open or shut at full power. */
export const DOOR_TRAVEL_S = 3;
/** The same travel in game ticks (fixed 60 Hz step, as the crane rig counts). */
export const DOOR_TRAVEL_TICKS = DOOR_TRAVEL_S * 60;
/** Power levels a moving door runs at: 0 (frozen) .. 15 (full speed). */
export const DOOR_POWER_LEVELS = 15;
/** Door position is an integer 0 (shut) .. DOOR_POS_MAX (open). At level L it
 *  moves L units per tick, so full power crosses it in exactly DOOR_TRAVEL_TICKS. */
export const DOOR_POS_MAX = DOOR_TRAVEL_TICKS * DOOR_POWER_LEVELS;
/** A moving door re-segments for a power-level change at most this often, so a
 *  grid hovering on a level boundary cannot make it stutter. A new target
 *  (open / shut) re-segments at once. */
export const DOOR_RESEGMENT_MIN_MS = 500;

/** The clear gap a ship flies through (between the posts): gate / airlock.
 *  The ship-scale fit table checks every playable hull against these. */
export const GATE_GAP = GATE_OPENING;
export const AIRLOCK_GAP = AIRLOCK_OPENING;

/** A box in the structure's local frame. */
export interface LocalBox {
  readonly cx: number;
  readonly cy: number;
  readonly hw: number;
  readonly hh: number;
}

/** Which gate type a structure kind is (null ⇒ not a gate). */
export function gateTypeOf(kind: string | null | undefined): GateType | null {
  if (kind === 'shield_gate') return 'gate';
  if (kind === 'shield_airlock') return 'airlock';
  return null;
}

/** Shield emitters: kinds whose connections to each other form shield walls. */
export function isShieldEmitterKind(kind: string | null | undefined): boolean {
  return kind === 'shield_pylon' || gateTypeOf(kind) !== null;
}

const GATE_BOXES: readonly LocalBox[] = Object.freeze([
  { cx: -(GATE_W / 2 - GATE_POST_W / 2), cy: 0, hw: GATE_POST_W / 2, hh: GATE_DEPTH / 2 },
  { cx: GATE_W / 2 - GATE_POST_W / 2, cy: 0, hw: GATE_POST_W / 2, hh: GATE_DEPTH / 2 },
]);

const AIRLOCK_BOXES: readonly LocalBox[] = Object.freeze([
  { cx: -AL_POST_X, cy: AL_END_Y, hw: AIRLOCK_POST_W / 2, hh: AIRLOCK_POST_D / 2 },
  { cx: AL_POST_X, cy: AL_END_Y, hw: AIRLOCK_POST_W / 2, hh: AIRLOCK_POST_D / 2 },
  { cx: -AL_POST_X, cy: -AL_END_Y, hw: AIRLOCK_POST_W / 2, hh: AIRLOCK_POST_D / 2 },
  { cx: AL_POST_X, cy: -AL_END_Y, hw: AIRLOCK_POST_W / 2, hh: AIRLOCK_POST_D / 2 },
  // Side walls, flush with the outer edge, between the end posts.
  { cx: -(AIRLOCK_W / 2 - AIRLOCK_WALL / 2), cy: 0, hw: AIRLOCK_WALL / 2, hh: AL_END_Y },
  { cx: AIRLOCK_W / 2 - AIRLOCK_WALL / 2, cy: 0, hw: AIRLOCK_WALL / 2, hh: AL_END_Y },
]);

/** Teleporter pads: the posts (towers) are solid; a chamber
 *  (`isPadChamberKind`, `padChamberWalls`) also has solid walls, all but the
 *  two doorways. The Ancients' gate has no posts (redesign A3): an EMPTY list,
 *  so nothing at it is solid (its body has no collider, `createObstacleBody`)
 *  until its inner ring seals as iris walls (`padIrisSpanLocal`). The hex and
 *  plate chambers (`isPolyPadKind`, S7 / P10) are not boxes: their parts are
 *  polygons (`padChamberParts`, `gateColliderParts`). */
const PAD_BOXES: Readonly<Record<string, readonly LocalBox[]>> = Object.freeze(
  Object.fromEntries(
    TELEPORTER_KINDS.filter((k) => !isPolyPadKind(k)).map((k) => {
      const towers = padPostCenters(k).map(([cx, cy]) => ({ cx, cy, hw: PAD_SPECS[k].post / 2, hh: PAD_SPECS[k].post / 2 }));
      return [k, Object.freeze(isPadChamberKind(k) ? [...towers, ...padChamberWalls(k)] : towers)];
    }),
  ),
);

/** Shipyard (loop 3M, structure shapes S5): its solid parts are its option-B
 *  `structureParts` (one source, `outline.ts`): the stern headhouse, the two
 *  sides and the hex's two corner wedges. The slipway down the middle
 *  (|y| < SHIPYARD_SLIP_HALF_W, stern end of the slip to the bow edge) is open,
 *  like a teleporter pad, so a finished hull printed on the keel flies out of
 *  the bow mouth (+x) without touching the frame. The collider and hits use
 *  the exact polygons (`gateColliderParts`); these boxes are each part's
 *  bbox (exact for the frame, a bound for a wedge) for the axis-box readers
 *  only (`gateWorldAxisBoxes`). */
const SHIPYARD_PARTS = structureParts('shipyard');
const SHIPYARD_BOXES: readonly LocalBox[] = Object.freeze(SHIPYARD_PARTS.map((part) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const v of part) { x0 = Math.min(x0, v.x); y0 = Math.min(y0, v.y); x1 = Math.max(x1, v.x); y1 = Math.max(y1, v.y); }
  return Object.freeze({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hw: (x1 - x0) / 2, hh: (y1 - y0) / 2 });
}));

/** Does a `hullKind` hull, shield bubble and all (#18: its tuning's
 *  `shieldPad`), fit down the Shipyard's open slipway? The sub-caps do; a
 *  capital the yard builds (the Barge) is far wider than the whole frame. */
export function shipyardSlipFits(hullKind: string): boolean {
  return isShipKindId(hullKind) && getShipKind(hullKind).radius + tuningFor(hullKind).shieldPad < SHIPYARD_SLIP_HALF_W;
}

/** The solid collider parts of a gate (its posts and walls), a box-built
 *  teleporter pad (its posts) or the Shipyard (all but its slipway), as local
 *  boxes. null ⇒ not box-built: the structure is its footprint box, or a
 *  polygon chamber pad, whose parts are polygons (`gateColliderParts`). */
export function gateColliderBoxes(kind: string | null | undefined): readonly LocalBox[] | null {
  const t = gateTypeOf(kind);
  if (t === 'gate') return GATE_BOXES;
  if (t === 'airlock') return AIRLOCK_BOXES;
  if (kind === 'shipyard') return SHIPYARD_BOXES;
  return isTeleporterKind(kind) ? (PAD_BOXES[kind] ?? null) : null;
}

/** Half-width of the passable gap between the posts. */
export function gateGapHalf(type: GateType): number {
  return type === 'gate' ? GATE_W / 2 - GATE_POST_W : AIRLOCK_W / 2 - AIRLOCK_POST_W;
}

/** Local y of an airlock end span (A at +, B at −). */
export const AIRLOCK_END_Y = AL_END_Y;

/** A world-space point (caller-owned output, alloc-free). */
export interface MutPoint { x: number; y: number }

/** Local → world for a structure at (x, y) rotated by `angle` (radians). */
export function localToWorld(x: number, y: number, angle: number, lx: number, ly: number, out: MutPoint): MutPoint {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  out.x = x + lx * c - ly * s;
  out.y = y + lx * s + ly * c;
  return out;
}

/** World → local for a structure at (x, y) rotated by `angle` (radians). */
export function worldToLocal(x: number, y: number, angle: number, px: number, py: number, out: MutPoint): MutPoint {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dx = px - x;
  const dy = py - y;
  out.x = dx * c + dy * s;
  out.y = -dx * s + dy * c;
  return out;
}

/**
 * Where a shield wall attaches to this emitter, given the wall's far end at
 * (towardX, towardY): a pylon's centre, or the gate post nearest the far end.
 * Both sides compute fence-to-gate walls with this, so the server collider,
 * the client prediction wall and the drawn span meet at the same post.
 * `mirror` (build mirror): the posts go through `structureLocalToWorld`.
 */
export function emitterAnchor(
  kind: string | null | undefined,
  x: number, y: number, angle: number,
  towardX: number, towardY: number,
  out: MutPoint,
  mirror?: boolean,
): MutPoint {
  const t = gateTypeOf(kind);
  if (t === null) { out.x = x; out.y = y; return out; }
  const posts = t === 'gate' ? GATE_POSTS : AIRLOCK_POSTS;
  let bestX = x, bestY = y, best = Infinity;
  const c = Math.cos(angle), s = Math.sin(angle);
  for (const [lx, ly] of posts) {
    structureLocalToWorld(lx, ly, x, y, c, s, mirror, out);
    const d = (out.x - towardX) * (out.x - towardX) + (out.y - towardY) * (out.y - towardY);
    if (d < best) { best = d; bestX = out.x; bestY = out.y; }
  }
  out.x = bestX;
  out.y = bestY;
  return out;
}

/**
 * Axis boxes of a gate's solid parts, as flat `[offsetX, offsetY, halfW,
 * halfH, ...]` relative to the structure centre. A box-built kind: `angle`
 * is snapped to the nearest quarter turn (the boxes are exact there, never a
 * bound). A polygon chamber (`isPolyPadKind`: the hex chamber, S7, and the
 * plate chamber, P10; turns in 60° steps from 30°): each polygon part's
 * world bound at the true `angle`, a slanted wall cut
 * into strips first so its bound does not cover the floor beside it (ships
 * still land on the floor). For axis-box readers only (the landing
 * clear-point search, `SectorObstacles`, built once per turn, it allocates);
 * weapon hits and line of sight use the turned polygons
 * (`gateColliderParts`). null ⇒ not a gate. `mirror` flips each box
 * centre's local x first (build mirror, as `structureLocalToWorld`).
 */
export function gateWorldAxisBoxes(kind: string | null | undefined, angle: number, mirror?: boolean): Float32Array | null {
  const poly = padChamberParts(kind);
  if (poly !== null) return polyWorldAxisBoxes(poly, angle);
  const boxes = gateColliderBoxes(kind);
  if (!boxes) return null;
  const q = ((Math.round(angle / (Math.PI / 2)) % 4) + 4) % 4;
  const c = q === 0 ? 1 : q === 2 ? -1 : 0, s = q === 1 ? 1 : q === 3 ? -1 : 0;
  const out = new Float32Array(boxes.length * 4);
  const f = mirror === true ? -1 : 1;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    out[i * 4] = f * b.cx * c - b.cy * s;
    out[i * 4 + 1] = f * b.cx * s + b.cy * c;
    out[i * 4 + 2] = s === 0 ? b.hw : b.hh;
    out[i * 4 + 3] = s === 0 ? b.hh : b.hw;
  }
  return out;
}

/** `gateWorldAxisBoxes` for a polygon chamber: every part's turned bound
 *  (symmetric about both axes, so the mirror changes nothing). */
function polyWorldAxisBoxes(parts: readonly Part[], angle: number): Float32Array {
  const qt = angle / (Math.PI / 2), q = Math.round(qt);
  const exact = Math.abs(qt - q) < 1e-9, qm = ((q % 4) + 4) % 4;
  const c = exact ? (qm === 0 ? 1 : qm === 2 ? -1 : 0) : Math.cos(angle);
  const s = exact ? (qm === 1 ? 1 : qm === 3 ? -1 : 0) : Math.sin(angle);
  const out: number[] = [];
  for (const part of parts) {
    for (const piece of boundPieces(part, c, s)) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const v of piece) {
        const wx = v.x * c - v.y * s, wy = v.x * s + v.y * c;
        if (wx < x0) x0 = wx;
        if (wx > x1) x1 = wx;
        if (wy < y0) y0 = wy;
        if (wy > y1) y1 = wy;
      }
      out.push((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2);
    }
  }
  return Float32Array.from(out);
}

/** Most strips a slanted quad is cut into for its axis bound. */
const BOUND_STRIPS_MAX = 8;

/** A part as pieces whose world bounding boxes hug it: the part itself, or a
 *  quad whose turned bound is far bigger than it cut into strips along its
 *  long edges p0→p3 and p1→p2 (a hex chamber wall). */
function boundPieces(p: Part, c: number, s: number): ReadonlyArray<Part> {
  if (p.length !== 4) return [p];
  let area = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < 4; i++) {
    const a = p[i]!, b = p[(i + 1) % 4]!;
    area += (a.x * b.y - b.x * a.y) / 2;
    const wx = a.x * c - a.y * s, wy = a.x * s + a.y * c;
    x0 = Math.min(x0, wx); x1 = Math.max(x1, wx); y0 = Math.min(y0, wy); y1 = Math.max(y1, wy);
  }
  const n = Math.min(BOUND_STRIPS_MAX, Math.ceil((2 * (x1 - x0) * (y1 - y0)) / Math.max(1e-9, Math.abs(area))));
  if (n <= 2) return [p];
  const [p0, p1, p2, p3] = p as readonly [Part[number], Part[number], Part[number], Part[number]];
  // Strip along the LONGER pair of opposite edges.
  const long03 = Math.hypot(p3.x - p0.x, p3.y - p0.y) + Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const long01 = Math.hypot(p1.x - p0.x, p1.y - p0.y) + Math.hypot(p2.x - p3.x, p2.y - p3.y);
  const [a0, a1, b0, b1] = long03 >= long01 ? [p0, p3, p1, p2] : [p0, p1, p3, p2];
  const lerp = (u: Part[number], v: Part[number], t: number) => ({ x: u.x + (v.x - u.x) * t, y: u.y + (v.y - u.y) * t });
  const out: Part[] = [];
  for (let k = 0; k < n; k++) {
    const t0 = k / n, t1 = (k + 1) / n;
    out.push([lerp(a0, a1, t0), lerp(b0, b1, t0), lerp(b0, b1, t1), lerp(a0, a1, t1)]);
  }
  return out;
}

/** A centred box as a CCW polygon around (cx, cy) (kind frame). */
export function boxPolygon(cx: number, cy: number, hw: number, hh: number): Array<{ x: number; y: number }> {
  return [
    { x: cx - hw, y: cy - hh },
    { x: cx + hw, y: cy - hh },
    { x: cx + hw, y: cy + hh },
    { x: cx - hw, y: cy + hh },
  ];
}

type Part = ReadonlyArray<Readonly<{ x: number; y: number }>>;
/** Frozen collider polygons per kind: [plain, mirrored], built on first use. */
const PART_CACHE = new Map<string, readonly [readonly Part[], readonly Part[]]>();

/**
 * The solid collider parts of a gate, pad or the Shipyard (`gateColliderBoxes`)
 * as CCW POLYGONS in the kind frame, frozen and shared (never mutate). Every
 * part is a rectangle bar the Shipyard's wedges and a polygon chamber's
 * (`padChamberParts`); the physics body, weapon hits and line of sight
 * all read these. `mirror` flips local x (build mirror; the Shipyard's parts
 * are lopsided), the winding kept CCW. null ⇒ the structure is its footprint.
 */
export function gateColliderParts(kind: string | null | undefined, mirror?: boolean): readonly Part[] | null {
  // S7 / P10: a polygon chamber's parts, symmetric about both axes, so a
  // mirror changes nothing. The same source as its B shape (`outline.ts`).
  const poly = padChamberParts(kind);
  if (poly !== null) return poly;
  const boxes = gateColliderBoxes(kind);
  if (!boxes) return null;
  let e = PART_CACHE.get(kind!);
  if (e === undefined) {
    // The Shipyard's parts are polygons (its wedges); a mirror flips x and so
    // reverses the order to keep CCW. Every other kind's parts are its boxes.
    const build = (f: number): readonly Part[] => kind === 'shipyard'
      ? Object.freeze(SHIPYARD_PARTS.map((p) => { const q = p.map((v) => Object.freeze({ x: f * v.x, y: v.y })); return Object.freeze(f < 0 ? q.reverse() : q); }))
      : Object.freeze(boxes.map((b) => Object.freeze(boxPolygon(f * b.cx, b.cy, b.hw, b.hh).map((v) => Object.freeze(v)))));
    e = [build(1), build(-1)];
    PART_CACHE.set(kind!, e);
  }
  return mirror === true ? e[1] : e[0];
}

/** The gate collider parts as fresh, mutable polygons (local frame), for the
 *  physics body and nav: copies of `gateColliderParts`. */
export function gateColliderPolygons(kind: string | null | undefined, mirror?: boolean): Array<Array<{ x: number; y: number }>> | null {
  const parts = gateColliderParts(kind, mirror);
  return parts === null ? null : parts.map((p) => p.map((v) => ({ x: v.x, y: v.y })));
}

/** Type-only guard so callers can pass a catalogue id. */
export function isGateKind(kind: StructureKindId | string | null | undefined): boolean {
  return gateTypeOf(kind) !== null;
}
