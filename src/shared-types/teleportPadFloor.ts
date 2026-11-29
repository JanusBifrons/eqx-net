/**
 * Teleporter pad floors (structure shapes option B, S7): the floor shape of a
 * chamber pad, the one-hex chamber's walls and towers, the closing push and
 * the turn a rider takes from one pad's frame to its partner's. Shared by
 * server and client (#15); re-exported from `teleport.ts`, which owns the
 * per-kind `PAD_SPECS`. Pure, no imports, so `outline.ts` (the shape seam) and
 * `teleport.ts` can both read it without a cycle.
 *
 * The hex chamber (`floor: 'hex'`) is FLAT-TOP in the kind frame (game space,
 * Y-up): flat sides at local ±y (the two doorways, as on the square chamber),
 * vertices at ±x. Its walls stand on the keep line, the band between inradius
 * `HEX_CHAMBER_FLOOR` (the floor's edge) and `HEX_CHAMBER_OUTER` (the hull),
 * with a doorway `HEX_CHAMBER_DOOR_HALF` each way of the centre line in the two
 * flat ±y sides, and six chamfered towers with coils, one at each corner
 * (`diag/structure-shapes/src/span11.json`, there pointy-top: turned 90°).
 * A 30° turn lines it up with the pointy-top deck cells.
 */

/** A chamber pad's floor shape. `square`: |x|, |y| ≤ padRadius. `hex`: the
 *  flat-top hexagon of inradius padRadius. `flower`: the plate chamber's
 *  flower polygon (a later slice; nothing uses it yet). */
export type PadFloor = 'square' | 'hex' | 'flower';

/** Hex chamber floor inradius: the inner face of the wall band. */
export const HEX_CHAMBER_FLOOR = 439;
/** Hex chamber hull inradius: the outer face of the wall band (the keep line). */
export const HEX_CHAMBER_OUTER = 519;
/** Half the doorway in each flat ±y side (320 wide, as the square pads). */
export const HEX_CHAMBER_DOOR_HALF = 160;
/** Corner tower side (80, chamfered by `HEX_TOWER_CHAMFER`). */
export const HEX_TOWER_SIDE = 80;
/** Distance from the centre to each corner tower's centre. */
export const HEX_TOWER_RING = 542;
const HEX_TOWER_CHAMFER = 14;

const SQRT3 = Math.sqrt(3);

type Pt = Readonly<{ x: number; y: number }>;

/** Vertex `i` (CCW from +x) of the flat-top hex of inradius `r`. */
function hexVertex(r: number, i: number): { x: number; y: number } {
  const c = (2 * r) / SQRT3;
  // Written out exactly (no trig rounding): 0 (c, 0), 1 (c/2, r), 2 (−c/2, r), ...
  const k = ((i % 6) + 6) % 6;
  const x = k === 0 ? c : k === 3 ? -c : k === 1 || k === 5 ? c / 2 : -c / 2;
  const y = k === 0 || k === 3 ? 0 : k < 3 ? r : -r;
  return { x, y };
}

/** Is local (lx, ly) on the flat-top hex floor of inradius `r`? */
export function onHexFloor(r: number, lx: number, ly: number): boolean {
  const ax = Math.abs(lx), ay = Math.abs(ly);
  return ay <= r && (SQRT3 / 2) * ax + ay / 2 <= r;
}

/** Half-width (local x) of the flat-top hex of inradius `r` at height `ly`,
 *  `ly` clamped to the floor: r / √3 at the flat sides. */
export function hexFloorHalfWidth(r: number, ly: number): number {
  return ((r - Math.min(Math.abs(ly), r) / 2) * 2) / SQRT3;
}

/** The six corner tower centres, CCW from +x (perimeter order). */
export const HEX_TOWER_CENTERS: ReadonlyArray<readonly [number, number]> = Object.freeze(
  [0, 1, 2, 3, 4, 5].map((i) => {
    const a = (i * Math.PI) / 3;
    return Object.freeze([Math.round(HEX_TOWER_RING * Math.cos(a)), Math.round(HEX_TOWER_RING * Math.sin(a))] as const);
  }),
);

function freeze(poly: ReadonlyArray<{ x: number; y: number }>): ReadonlyArray<Pt> {
  return Object.freeze(poly.map((p) => Object.freeze({ x: p.x, y: p.y })));
}

/** A chamfered square tower at (cx, cy) as a CCW octagon. */
function towerPart(cx: number, cy: number): ReadonlyArray<Pt> {
  const h = HEX_TOWER_SIDE / 2, k = h - HEX_TOWER_CHAMFER;
  return freeze([
    { x: cx - k, y: cy - h }, { x: cx + k, y: cy - h }, { x: cx + h, y: cy - k }, { x: cx + h, y: cy + k },
    { x: cx + k, y: cy + h }, { x: cx - k, y: cy + h }, { x: cx - h, y: cy + k }, { x: cx - h, y: cy - k },
  ]);
}

/** How far a ray from a corner tower's centre along the unit (nx, ny)
 *  runs before it leaves the tower (its chamfered square, `towerPart`): the
 *  radial cable socket sits there, on the tower's outer hull. 40 straight out
 *  at the ±x towers; past the flat face at the slanted ones. */
export function hexTowerReach(nx: number, ny: number): number {
  const h = HEX_TOWER_SIDE / 2, ax = Math.abs(nx), ay = Math.abs(ny);
  const cut = (2 * h - HEX_TOWER_CHAMFER) / (ax + ay);
  return Math.min(ax > 0 ? h / ax : Infinity, ay > 0 ? h / ay : Infinity, cut);
}

/** Keep the side of `poly` where n · p ≤ d (Sutherland–Hodgman, one plane). */
function clipPlane(poly: ReadonlyArray<{ x: number; y: number }>, nx: number, ny: number, d: number): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const sa = nx * a.x + ny * a.y - d, sb = nx * b.x + ny * b.y - d;
    if (sa <= 0) out.push(a);
    if ((sa <= 0) !== (sb <= 0)) {
      const t = sa / (sa - sb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

/** A wall part ended at the corner towers: cut at each tower's radial outer
 *  face (ring + half the side). The hull hex's corners (599 u) lie past the
 *  towers (582 u), so an uncut wall would poke a thin tip out beyond its
 *  tower, over the tower's radial cable socket. The hex chamber's socket
 *  (and wreck) outline is the hull hex cut the same way. */
export function endAtTowers(poly: ReadonlyArray<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  let out = poly.slice();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    out = clipPlane(out, Math.cos(a), Math.sin(a), HEX_TOWER_RING + HEX_TOWER_SIDE / 2);
  }
  return out;
}

/** The hex chamber's solid parts, kind frame, every one convex and CCW: the
 *  four slanted walls, the four door-side stubs (doorway edge to the hex
 *  corner), each ended at the corner towers (`endAtTowers`), and the six
 *  towers. THE one source: the B shape table
 *  (`outline.ts`), the collider (`gateColliderParts`) and the hit parts all
 *  read it. Symmetric about both axes, so a build mirror changes nothing. */
export const HEX_CHAMBER_PARTS: ReadonlyArray<ReadonlyArray<Pt>> = (() => {
  const out: Array<ReadonlyArray<Pt>> = [];
  const ri = HEX_CHAMBER_FLOOR, ro = HEX_CHAMBER_OUTER, d = HEX_CHAMBER_DOOR_HALF;
  for (let i = 0; i < 6; i++) {
    const i0 = hexVertex(ri, i), i1 = hexVertex(ri, i + 1), o0 = hexVertex(ro, i), o1 = hexVertex(ro, i + 1);
    if (i === 1 || i === 4) {
      // A doorway side (+y for i = 1, −y for i = 4): a stub each side of the door.
      const s = i === 1 ? 1 : -1;
      // Corner side at +x (i0/o0 for the top, i1/o1 for the bottom), then −x.
      const [ix, ox] = i === 1 ? [i0.x, o0.x] : [i1.x, o1.x];
      const right = [{ x: d, y: s * ri }, { x: ix, y: s * ri }, { x: ox, y: s * ro }, { x: d, y: s * ro }];
      const left = right.map((p) => ({ x: -p.x, y: p.y }));
      for (const poly of [right, left]) out.push(freeze(ccw(endAtTowers(poly))));
    } else {
      out.push(freeze(ccw(endAtTowers([i0, o0, o1, i1]))));
    }
  }
  for (const [x, y] of HEX_TOWER_CENTERS) out.push(towerPart(x, y));
  return Object.freeze(out);
})();

// ── Telescoping blast doors (structure shapes D1) ───────────────────────────
//
// The owner's pick (board 0b · A, `diag/structure-shapes/src/door.part.js`):
// the stub beside a hex doorway is only 71 u (doorway edge 160 to the corner
// tower's inner face 231), too short for a 160 leaf. So each leaf is three
// nested SECTIONS. Shut, they run edge to edge across their half of the
// doorway, overlapping at the seams, staggered a little across the wall. Open,
// all three sit stacked three deep in the stub pocket, clear of the tower.
// Each section slides in a straight line from its shut place to its open one
// (the rig's slide joint), so the inner section travels farthest and the
// shut part of a moving door stays covered with no gap.
//
// Geometry below is for the RIGHT leaf (+x) of the +y doorway; the other
// three leaves are its mirror images in x and y. `y` here is the local y of
// the section's centre; "outward" is +y (space side of the +y doorway).

/** Nested sections per hex door leaf. */
export const HEX_DOOR_SECTIONS = 3;
/** One section's thickness across the wall (local y). Three stacked = 54,
 *  inside the 80 wall band. */
export const HEX_DOOR_SECTION_THICKNESS = 18;
/** One section's length: a third of the leaf plus 6 of seam overlap. */
export const HEX_DOOR_SECTION_LEN = HEX_CHAMBER_DOOR_HALF / HEX_DOOR_SECTIONS + 6;
/** Gap between the doorway edge and the open stack. */
export const HEX_DOOR_POCKET_GAP = 4;
/** Shut sections step this far across the wall, one to the next. */
const HEX_DOOR_SHUT_STAGGER = 4;
/** The wall band's centre line (local |y| of the doorway sides). */
export const HEX_DOOR_LINE = (HEX_CHAMBER_FLOOR + HEX_CHAMBER_OUTER) / 2;

/**
 * Centre of section `i` (0 = innermost, at the doorway centre line; the last
 * at the jamb) of the right leaf of the +y doorway, shut (`open` false) or
 * fully open, in the kind frame. Shut: the sections tile [0, door half] with
 * equal seam overlaps; open: all at the same x, stacked across the band.
 */
export function hexDoorSectionCentre(i: number, open: boolean): { x: number; y: number } {
  const n = HEX_DOOR_SECTIONS, len = HEX_DOOR_SECTION_LEN, mid = (n - 1) / 2;
  if (open) {
    return { x: HEX_CHAMBER_DOOR_HALF + HEX_DOOR_POCKET_GAP + len / 2, y: HEX_DOOR_LINE + (mid - i) * HEX_DOOR_SECTION_THICKNESS };
  }
  const step = (HEX_CHAMBER_DOOR_HALF - len) / (n - 1);
  return { x: i * step + len / 2, y: HEX_DOOR_LINE + (mid - i) * HEX_DOOR_SHUT_STAGGER };
}

function ccw<T extends { x: number; y: number }>(poly: T[]): T[] {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a < 0 ? poly.reverse() : poly;
}

// ── The doors push (T2; applied by the physics world on BOTH sides, #15) ─────

/** How hard the closing iris nudges a straddling ship (world units / s²). */
export const PAD_PUSH_ACCEL = 90;
/** A ship is straddling while its centre is within its radius plus this of
 *  the pad edge. */
export const PAD_PUSH_MARGIN = 20;

/**
 * Which way the closing iris pushes a ship at (x, y) on a pad centred at
 * (cx, cy) with half-size `half`: straight in if its centre is on the pad,
 * straight out if not, along the nearest edge's normal. Writes a unit vector
 * to `out` and returns true; false when the ship isn't straddling the edge.
 * Pure and allocation-free: the server worker and the client's prediction
 * call the same function.
 *
 * `doorAngle` (a chamber, `isPadChamberKind`; the pad's rotation, rad):
 * the walls are solid, so a ship can only straddle a doorway. The push runs
 * along the doorway axis (local y) only, never sideways into a wall, and
 * only for a ship whose centre is within the floor's width across that axis
 * (on a `hex` floor, `half` is the inradius and the width is taken at the
 * ship's local y). Absent: the open square pad.
 *
 * `round` (the Ancients' gate, `isRoundPadKind`; redesign A3): the edge is
 * the circle of radius `half` (its seal, `padPushHalf`), and the push runs
 * along the radius, in or out.
 */
export function padPushDir(
  cx: number, cy: number, half: number, x: number, y: number, shipRadius: number, out: { x: number; y: number },
  doorAngle?: number, round = false, hex = false,
): boolean {
  const dx = x - cx;
  const dy = y - cy;
  if (doorAngle !== undefined) return doorwayPushDir(dx, dy, half, shipRadius, doorAngle, out, hex);
  if (round) {
    const d = Math.sqrt(dx * dx + dy * dy);
    const depth = half - d; // > 0 inside
    if (Math.abs(depth) > shipRadius + PAD_PUSH_MARGIN || d < 1e-6) return false;
    const sign = depth >= 0 ? -1 : 1; // inside → toward the centre
    out.x = (dx / d) * sign;
    out.y = (dy / d) * sign;
    return true;
  }
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  const depth = half - Math.max(ax, ay); // > 0 on the pad
  if (Math.abs(depth) > shipRadius + PAD_PUSH_MARGIN) return false;
  const sign = depth >= 0 ? -1 : 1; // on the pad → toward the centre
  if (ax >= ay) { out.x = (dx >= 0 ? 1 : -1) * sign; out.y = 0; }
  else { out.x = 0; out.y = (dy >= 0 ? 1 : -1) * sign; }
  return true;
}

/** `padPushDir` for a chamber: along local ±y only (see there). */
function doorwayPushDir(
  dx: number, dy: number, half: number, shipRadius: number, angle: number, out: { x: number; y: number }, hex: boolean,
): boolean {
  const c = Math.cos(angle), s = Math.sin(angle);
  const lx = dx * c + dy * s;
  const ly = -dx * s + dy * c;
  if (Math.abs(lx) > (hex ? hexFloorHalfWidth(half, ly) : half)) return false; // beside the chamber, not in a doorway
  const depth = half - Math.abs(ly); // > 0 on the pad
  if (Math.abs(depth) > shipRadius + PAD_PUSH_MARGIN) return false;
  const d = (ly >= 0 ? 1 : -1) * (depth >= 0 ? -1 : 1); // on the pad → toward the centre
  // Local (0, d) turned to world.
  out.x = -s * d;
  out.y = c * d;
  return true;
}

// ── Arrival in the partner pad's frame (S7) ─────────────────────────────────

/** A rider's offset from the pad it left (world axes, `dx`, `dy`) as its
 *  offset from the pad it arrives at: the same place in the PAD's frame, so a
 *  ship that came in by pad A's +y doorway sits by pad B's +y doorway however
 *  B is turned. `fromAngle` / `toAngle`: the pads' turns (rad). Writes `out`;
 *  turn headings and velocities by `toAngle - fromAngle` the same way. */
export function padArrivalOffsetInto(
  fromAngle: number, toAngle: number, dx: number, dy: number, out: { x: number; y: number },
): { x: number; y: number } {
  const t = toAngle - fromAngle, c = Math.cos(t), s = Math.sin(t);
  out.x = dx * c - dy * s;
  out.y = dx * s + dy * c;
  return out;
}
