/**
 * Style C transport family, the HEX chamber's walls (structure shapes S7):
 * the one-hex teleporter and transit pad (`isHexPadKind`). Their collider is
 * `HEX_CHAMBER_PARTS` (teleportPadFloor.ts): four slanted walls, four door-side
 * stubs at the ±y doorways and six corner towers. This draws the walls and
 * stubs from those parts exactly (Pixi frame: y flipped) in the square
 * chamber's house look (`structureStyleC.transport.chamber.ts`, which draws the
 * floor, lights, emitter and towers for both shapes and calls in here).
 *
 * Geometry is never re-derived: wall polygons are the collider parts, the
 * floor is `hexFloorHalfWidth` of the pad radius; a slab stops at its
 * flanking towers' centre lines (`HEX_TOWER_CENTERS`) and a strip's reach one
 * tower side short of the towers flanking its wall (`HEX_TOWER_CENTERS`).
 */
import {
  SLAB_DARK, SLAB_LIGHT, SOOT, centroid, clipHalf, core, mixColor, ngon, poly, rivets, stripe, wornStripe,
  type Pt, type StyleCtx,
} from './structureStyleKit.js';
import { DOOR_LEAF_THICKNESS } from '../../../core/articulation/rigs/fences.js';
import {
  HEX_CHAMBER_FLOOR, HEX_CHAMBER_OUTER, HEX_CHAMBER_PARTS, HEX_TOWER_CENTERS, hexFloorHalfWidth,
} from '../../../shared-types/teleport.js';

/** One wall part of the hex chamber, Pixi frame. */
export interface HexWall {
  /** The collider part, cut at the flanking towers' centre lines. */
  readonly pts: readonly Pt[];
  /** A door-side stub (in a flat ±y side) rather than a slanted wall. */
  readonly stub: boolean;
  /** Unit outward normal (Pixi frame) and its angle. */
  readonly n: Pt;
  readonly ang: number;
  /** Half the wall's run along its face, clear of the flanking towers. */
  readonly reach: number;
}

/** The hex chamber's wall drawing geometry (cold, per tower side). */
export interface HexChamberWalls {
  readonly walls: readonly HexWall[];
  /** Status strips along the inner face of each slanted wall. */
  readonly strips: readonly Pt[][];
  /** The floor hexagon (inradius = pad radius), Pixi frame. */
  readonly floor: readonly Pt[];
}

/** The six outward side normals of the flat-top floor hex (30° + 60° steps). */
const SIDE_NORMALS: readonly Pt[] = [0, 1, 2, 3, 4, 5].map((j) => {
  const a = Math.PI / 6 + (j * Math.PI) / 3;
  return [Math.cos(a), Math.sin(a)] as const;
});

/** `pts` clipped to the flat-top hex of inradius `r` (centred). */
export function clipToHex(pts: readonly Pt[], r: number): Pt[] {
  let out: Pt[] = pts.slice();
  for (const [nx, ny] of SIDE_NORMALS) {
    if (out.length < 3) break;
    out = clipHalf(out, nx, ny, r);
  }
  return out;
}

/** The x span of polygon `pts` along the horizontal line at `y`. */
function spanAtY(pts: readonly Pt[], y: number): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
    if ((a[1] - y) * (b[1] - y) > 0 || a[1] === b[1]) continue;
    const x = a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]);
    lo = Math.min(lo, x); hi = Math.max(hi, x);
  }
  return [lo, hi];
}

let cached: HexChamberWalls | undefined;

/** The hex chamber's walls, stubs and wall strips (`k`: detail scale). */
export function hexChamberWalls(post: number, padRadius: number, k: number): HexChamberWalls {
  if (cached !== undefined) return cached;
  const towers = HEX_TOWER_CENTERS.map(([x, y]) => [x, -y] as const);
  const parts = HEX_CHAMBER_PARTS.slice(0, HEX_CHAMBER_PARTS.length - HEX_TOWER_CENTERS.length);
  const walls: HexWall[] = [];
  const strips: Pt[][] = [];
  for (const part of parts) {
    const raw = part.map((p) => [p.x, -p.y] as const).reverse();
    const stub = raw.every(([, y]) => Math.abs(y) >= HEX_CHAMBER_FLOOR - 1e-6);
    const [cx, cy] = centroid(raw);
    const l = Math.hypot(cx, cy);
    const n: Pt = stub ? [0, Math.sign(cy)] : [cx / l, cy / l];
    const t: Pt = [-n[1], n[0]];
    // The flanking towers stand out along n; stop one tower side short of them.
    let reach = Infinity;
    for (const [x, y] of towers) if (x * n[0] + y * n[1] > post) reach = Math.min(reach, Math.abs(x * t[0] + y * t[1]) - post);
    // The collider part runs on under the corner tower to the hull corner;
    // the slab stops at the tower's centre line, so the tower's outer face
    // (its cable socket) stands clear and is the drawn edge there.
    const pts = clipHalf(clipHalf(raw, t[0], t[1], reach + post), -t[0], -t[1], reach + post);
    walls.push({ pts, stub, n, ang: Math.atan2(n[1], n[0]), reach });
    if (stub) continue;
    const a = HEX_CHAMBER_FLOOR + 10 * k, b = HEX_CHAMBER_FLOOR + 16 * k;
    const at = (d: number, s: number): Pt => [n[0] * d + t[0] * s, n[1] * d + t[1] * s];
    strips.push([at(a, -reach), at(a, reach), at(b, reach), at(b, -reach)]);
  }
  // Flat-top: corner radius = the floor's half-width at its centre line.
  const floor = ngon(0, 0, hexFloorHalfWidth(padRadius, 0), 6);
  cached = { walls, strips, floor };
  return cached;
}

/** The plated floor deck of the hex: the square chamber's plate grid widened
 *  to the hex's corners and clipped to its floor (`tone`: a plate's colour). */
export function hexFloorPlates(c: StyleCtx, r: number, k: number, n: number, tone: () => number): void {
  const s = (2 * r) / n, extra = Math.ceil((hexFloorHalfWidth(r, 0) - r) / s);
  for (let i = -extra; i < n + extra; i++) {
    for (let j = 0; j < n; j++) {
      const x0 = -r + i * s + 2 * k, y0 = -r + j * s + 2 * k, w = s - 4 * k;
      const plate = clipToHex([[x0, y0], [x0 + w, y0], [x0 + w, y0 + w], [x0, y0 + w]], r - 2 * k);
      if (plate.length < 3) continue;
      let lo = Infinity, hi = -Infinity;
      for (const [x] of plate) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
      if (hi - lo < 8 * k) continue; // a sliver at the corner
      poly(c, plate, tone(), 'metal', 1.5, 1.5, { seams: 20 * k, seamAngle: (i + j) % 2 === 0 ? 0 : Math.PI / 2 });
    }
  }
}

/** The hex walls: dark armour on each collider part with a worn trim band
 *  and rivets; each door-side stub carries the pocket slot its leaf slides
 *  into, machined lips each side and a hazard edge on the doorway. */
export function hexWalls(c: StyleCtx, hw: HexChamberWalls, band: number, k: number): void {
  let salt = 61;
  for (const w of hw.walls) {
    const body = core(c, w.pts, SLAB_DARK, 22, w.ang);
    if (!w.stub) {
      wornStripe(c, body, w.ang, HEX_CHAMBER_OUTER - 14 * k, 8 * k, salt++);
      const t: Pt = [-w.n[1], w.n[0]], L = w.reach - 10 * k;
      const at = (s: number): Pt => [w.n[0] * band + t[0] * s, w.n[1] * band + t[1] * s];
      rivets(c, at(-L), at(L), 16 * k, 1.8 * k);
      continue;
    }
    const sy = w.n[1], dy = sy * band;
    wornStripe(c, body, Math.PI / 2, sy * (HEX_CHAMBER_OUTER - 10 * k), 7 * k, salt++);
    poly(c, stripe(body, Math.PI / 2, dy, DOOR_LEAF_THICKNESS + 3), SOOT, 'metal', -3, 1.5);
    for (const s of [-1, 1]) {
      const ly = dy + s * (DOOR_LEAF_THICKNESS / 2 + 3);
      poly(c, stripe(body, Math.PI / 2, ly, 3), mixColor(SLAB_LIGHT, 0xffffff, 0.25), 'metal', 2, 0.6);
    }
    const ry = sy * (HEX_CHAMBER_FLOOR + 6 * k), [x0, x1] = spanAtY(w.pts, ry);
    rivets(c, [x0 + 8 * k, ry], [x1 - 8 * k, ry], 14 * k, 1.6 * k);
  }
}

/** Livery sigil slots: the middles of two point-symmetric slanted walls. */
export function hexSigils(c: StyleCtx, hw: HexChamberWalls, band: number, post: number): void {
  for (const w of hw.walls) {
    if (w.stub || w.n[0] * w.n[1] >= 0) continue; // (+x, −y) and (−x, +y)
    c.sigils.push({ x: w.n[0] * band, y: w.n[1] * band, r: post * 0.3 });
  }
}
