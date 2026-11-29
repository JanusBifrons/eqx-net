/**
 * Style C transport family, the POLYGON chambers' walls (structure shapes S7,
 * S7b): the one-hex teleporter and transit pad (`isHexPadKind`) and the Large
 * Teleporter's plate chamber (`floor: 'flower'`), one code path for both
 * (`isPolyPadKind`). Their collider is `padChamberParts` (teleportPadFloor.ts:
 * `HEX_CHAMBER_PARTS`, `FLOWER_CHAMBER_PARTS`): walls along the keep line,
 * door-side stubs at the ±y doorways and the towers last. This draws the walls
 * and stubs from those parts exactly (Pixi frame: y flipped) in the square
 * chamber's house look (`structureStyleC.transport.chamber.ts`, which draws
 * the floor, lights, emitter and towers for every chamber and calls in here).
 *
 * Geometry is never re-derived: wall polygons are the collider parts, tower
 * centres are `padPostCenters`, the floor is the hex of `hexFloorHalfWidth`
 * (or the plate chamber's `FLOWER_CHAMBER_FLOOR_POLY`); a slab stops at its
 * flanking towers' centre lines and a strip's reach one tower side short of
 * them. The plate chamber is concave, so a wall's flanking towers are the
 * ones on its own corners (within a tower side of the part), its outward
 * normal its longest face's, and a corner with no tower (beside a doorway)
 * ends its run at the part's own inner face.
 */
import {
  SLAB_DARK, SLAB_LIGHT, SOOT, clipHalf, core, mixColor, ngon, poly, polyEdgeDist, rivets, stripe, wornStripe,
  type Pt, type StyleCtx,
} from './structureStyleKit.js';
import { DOOR_LEAF_THICKNESS } from '../../../core/articulation/rigs/fences.js';
import {
  FLOWER_CHAMBER_FLOOR_POLY, PAD_SPECS, hexFloorHalfWidth, padChamberParts, padPostCenters, padPostHalf, type TeleporterKind,
} from '../../../shared-types/teleport.js';

/** One wall part of a polygon chamber, Pixi frame. */
export interface HexWall {
  /** The collider part, cut at the flanking towers' centre lines. */
  readonly pts: readonly Pt[];
  /** A door-side stub (in a flat ±y side) rather than a slanted wall. */
  readonly stub: boolean;
  /** Unit outward normal (Pixi frame) and its angle. */
  readonly n: Pt;
  readonly ang: number;
  /** The inner and outer faces' distances along `n` (the hex: floor
   *  inradius and keep line). */
  readonly din: number;
  readonly dout: number;
  /** The middle of the wall's clear run along its face (the tangent
   *  coordinate; 0 on the hex) and half that run, clear of the towers. */
  readonly mid: number;
  readonly reach: number;
}

/** A polygon chamber's wall drawing geometry (cold, per kind). */
export interface HexChamberWalls {
  readonly walls: readonly HexWall[];
  /** Status strips along the inner face of each slanted wall. */
  readonly strips: readonly Pt[][];
  /** The floor polygon (the hex of inradius = pad radius, or the plate
   *  chamber's), Pixi frame. */
  readonly floor: readonly Pt[];
  /** The floor's convex pieces (`convexPieces`) the plates clip to. */
  readonly pieces: ReadonlyArray<FloorPiece>;
}

/** A convex piece of the floor, each edge flagged: on the outline (`rim`,
 *  the plates stand in from it) or a cut between pieces. */
interface FloorPiece { readonly pts: readonly Pt[]; readonly rim: readonly boolean[] }

/** Signed area × 2. */
function area2(p: readonly Pt[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const [x0, y0] = p[i]!, [x1, y1] = p[(i + 1) % p.length]!; a += x0 * y1 - x1 * y0; }
  return a;
}

/** A floor split into convex pieces: a convex floor is itself; one whose
 *  reflex corners (the plate chamber's notches) bound a convex core is that
 *  core plus the convex run between each two reflex corners (a petal). */
export function convexPieces(floor: readonly Pt[]): FloorPiece[] {
  const n = floor.length, sgn = Math.sign(area2(floor));
  const reflex: number[] = [];
  for (let i = 0; i < n; i++) {
    const [ax, ay] = floor[(i + n - 1) % n]!, [bx, by] = floor[i]!, [cx, cy] = floor[(i + 1) % n]!;
    if (Math.sign((bx - ax) * (cy - by) - (by - ay) * (cx - bx)) === -sgn) reflex.push(i);
  }
  if (reflex.length === 0) return [{ pts: floor.slice(), rim: floor.map(() => true) }];
  const out: FloorPiece[] = [{ pts: reflex.map((i) => floor[i]!), rim: reflex.map(() => false) }];
  reflex.forEach((a, j) => {
    const b = reflex[(j + 1) % reflex.length]!, pts: Pt[] = [], rim: boolean[] = [];
    for (let i = a; ; i = (i + 1) % n) { pts.push(floor[i]!); rim.push(i !== b); if (i === b) break; }
    rim[rim.length - 1] = false; // the closing cut, b back to a
    out.push({ pts, rim });
  });
  return out;
}

/** `pts` clipped to a convex floor piece, `inset` in from its rim edges. */
function clipToPiece(pts: readonly Pt[], piece: FloorPiece, inset: number): Pt[] {
  const p = piece.pts, sgn = Math.sign(area2(p));
  let out: Pt[] = pts.slice();
  for (let e = 0; e < p.length && out.length >= 3; e++) {
    const [ax, ay] = p[e]!, [bx, by] = p[(e + 1) % p.length]!, l = Math.hypot(bx - ax, by - ay);
    const nx = (sgn * (by - ay)) / l, ny = (-sgn * (bx - ax)) / l; // outward
    out = clipHalf(out, nx, ny, nx * ax + ny * ay - (piece.rim[e] ? inset : 0));
  }
  return out;
}

/** `pts` clipped to the flat-top hex of inradius `r` (centred). */
export function clipToHex(pts: readonly Pt[], r: number): Pt[] {
  return clipToPiece(pts, { pts: ngon(0, 0, hexFloorHalfWidth(r, 0), 6), rim: [true, true, true, true, true, true] }, 0);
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

/** The outward unit normal of `pts`' longest edge (Pixi frame): on a wall
 *  part, its outer face (the keep line). */
function longestFaceNormal(pts: readonly Pt[]): Pt {
  let best = 0, n: Pt = [0, 1];
  const sgn = Math.sign(area2(pts));
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i]!, [bx, by] = pts[(i + 1) % pts.length]!, l = Math.hypot(bx - ax, by - ay);
    if (l <= best) continue;
    best = l;
    n = [(sgn * (by - ay)) / l, (-sgn * (bx - ax)) / l];
  }
  return n;
}

const cache = new Map<TeleporterKind, HexChamberWalls>();

/** A polygon chamber's walls, stubs, wall strips and floor (`k`: detail
 *  scale), from its collider parts (`padChamberParts`, towers last). */
export function hexChamberWalls(kind: TeleporterKind, k: number): HexChamberWalls {
  const hit = cache.get(kind);
  if (hit !== undefined) return hit;
  const r = PAD_SPECS[kind].padRadius, side = 2 * padPostHalf(kind);
  const all = padChamberParts(kind) ?? [];
  const centres = padPostCenters(kind);
  const towers = centres.map(([x, y]) => [x, -y] as const);
  const parts = all.slice(0, all.length - centres.length);
  const walls: HexWall[] = [];
  const strips: Pt[][] = [];
  for (const part of parts) {
    const raw = part.map((p) => [p.x, -p.y] as const).reverse();
    const stub = raw.every(([, y]) => Math.abs(y) >= r - 1e-6);
    const n: Pt = stub ? [0, Math.sign(raw[0]![1])] : longestFaceNormal(raw);
    const t: Pt = [-n[1], n[0]];
    const ds = raw.map(([x, y]) => x * n[0] + y * n[1]), din = Math.min(...ds), dout = Math.max(...ds);
    // The inner face's run along t; each flanking tower (on this part's own
    // corners) ends the clear run one tower side short of its centre line.
    const ts = raw.filter((_, i) => ds[i]! < din + 0.5).map(([x, y]) => x * t[0] + y * t[1]);
    const f0 = Math.min(...ts), f1 = Math.max(...ts), fm = (f0 + f1) / 2;
    let lo = f0, hi = f1, cutLo = -Infinity, cutHi = Infinity;
    for (const [x, y] of towers) {
      if (polyEdgeDist(raw, x, y) < -side) continue; // a far tower
      const tt = x * t[0] + y * t[1];
      if (tt > fm) { hi = Math.min(hi, tt - side); cutHi = Math.min(cutHi, tt); }
      else { lo = Math.max(lo, tt + side); cutLo = Math.max(cutLo, tt); }
    }
    const mid = (lo + hi) / 2, reach = (hi - lo) / 2;
    // The collider part runs on under the tower to its outer face; the slab
    // stops at the tower's centre line, so the tower's outer face (its cable
    // socket) stands clear and is the drawn edge there.
    let pts: Pt[] = raw.slice();
    if (cutHi < Infinity) pts = clipHalf(pts, t[0], t[1], cutHi);
    if (cutLo > -Infinity) pts = clipHalf(pts, -t[0], -t[1], -cutLo);
    walls.push({ pts, stub, n, ang: Math.atan2(n[1], n[0]), din, dout, mid, reach });
    if (stub) continue;
    const a = din + 10 * k, b = din + 16 * k;
    const at = (d: number, s: number): Pt => [n[0] * d + t[0] * (mid + s), n[1] * d + t[1] * (mid + s)];
    strips.push([at(a, -reach), at(a, reach), at(b, reach), at(b, -reach)]);
  }
  const floor = PAD_SPECS[kind].floor === 'flower'
    ? FLOWER_CHAMBER_FLOOR_POLY.map((p) => [p.x, -p.y] as const)
    : ngon(0, 0, hexFloorHalfWidth(r, 0), 6); // flat-top: corner radius = the half-width at its centre line
  const g: HexChamberWalls = { walls, strips, floor, pieces: convexPieces(floor) };
  cache.set(kind, g);
  return g;
}

/** The plated floor deck: the square chamber's plate grid (pitch `s` from
 *  -r, as the square floor) widened to the floor's bounds and clipped to its
 *  convex pieces (`tone`: a plate's colour). */
export function hexFloorPlates(c: StyleCtx, hw: HexChamberWalls, r: number, k: number, n: number, tone: () => number): void {
  const s = (2 * r) / n;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of hw.floor) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const i0 = Math.floor((x0 + r) / s - 1e-9), i1 = Math.ceil((x1 + r) / s - 1e-9);
  const j0 = Math.floor((y0 + r) / s + 1e-9), j1 = Math.ceil((y1 + r) / s - 1e-9);
  for (let i = i0; i < i1; i++) {
    for (let j = j0; j < j1; j++) {
      const px = -r + i * s + 2 * k, py = -r + j * s + 2 * k, w = s - 4 * k;
      for (const piece of hw.pieces) {
        const plate = clipToPiece([[px, py], [px + w, py], [px + w, py + w], [px, py + w]], piece, 2 * k);
        if (plate.length < 3) continue;
        let lo = Infinity, hi = -Infinity, ylo = Infinity, yhi = -Infinity;
        for (const [x, y] of plate) { lo = Math.min(lo, x); hi = Math.max(hi, x); ylo = Math.min(ylo, y); yhi = Math.max(yhi, y); }
        if (hi - lo < 8 * k || yhi - ylo < 8 * k) continue; // a sliver at a corner
        poly(c, plate, tone(), 'metal', 1.5, 1.5, { seams: 20 * k, seamAngle: (i + j) % 2 === 0 ? 0 : Math.PI / 2 });
      }
    }
  }
}

/** The walls: dark armour on each collider part with a worn trim band and
 *  rivets; each door-side stub carries the pocket slot its leaf slides
 *  into, machined lips each side and a hazard edge on the doorway
 *  (`band`: the door line). */
export function hexWalls(c: StyleCtx, hw: HexChamberWalls, band: number, k: number): void {
  let salt = 61;
  for (const w of hw.walls) {
    const body = core(c, w.pts, SLAB_DARK, 22, w.ang);
    if (!w.stub) {
      wornStripe(c, body, w.ang, w.dout - 14 * k, 8 * k, salt++);
      const t: Pt = [-w.n[1], w.n[0]], L = w.reach - 10 * k, m = (w.din + w.dout) / 2;
      const at = (s: number): Pt => [w.n[0] * m + t[0] * (w.mid + s), w.n[1] * m + t[1] * (w.mid + s)];
      rivets(c, at(-L), at(L), 16 * k, 1.8 * k);
      continue;
    }
    const sy = w.n[1], dy = sy * band;
    wornStripe(c, body, Math.PI / 2, sy * (w.dout - 10 * k), 7 * k, salt++);
    poly(c, stripe(body, Math.PI / 2, dy, DOOR_LEAF_THICKNESS + 3), SOOT, 'metal', -3, 1.5);
    for (const s of [-1, 1]) {
      const ly = dy + s * (DOOR_LEAF_THICKNESS / 2 + 3);
      poly(c, stripe(body, Math.PI / 2, ly, 3), mixColor(SLAB_LIGHT, 0xffffff, 0.25), 'metal', 2, 0.6);
    }
    const ry = sy * (w.din + 6 * k), [x0, x1] = spanAtY(w.pts, ry);
    rivets(c, [x0 + 8 * k, ry], [x1 - 8 * k, ry], 14 * k, 1.6 * k);
  }
}

/** Livery sigil slots: two point-symmetric slanted walls, the one whose
 *  normal is nearest each of −30° and 150° (Pixi frame; ties: the outer). */
export function hexSigils(c: StyleCtx, hw: HexChamberWalls, post: number): void {
  for (const target of [-Math.PI / 6, (5 * Math.PI) / 6]) {
    let best: HexWall | undefined, bestD = Infinity;
    for (const w of hw.walls) {
      if (w.stub) continue;
      const d = Math.abs(Math.atan2(Math.sin(w.ang - target), Math.cos(w.ang - target)));
      if (d < bestD - 1e-6 || (Math.abs(d - bestD) <= 1e-6 && best !== undefined && w.dout > best.dout)) { best = w; bestD = d; }
    }
    if (best === undefined) continue;
    const m = (best.din + best.dout) / 2, t: Pt = [-best.n[1], best.n[0]];
    c.sigils.push({ x: best.n[0] * m + t[0] * best.mid, y: best.n[1] * m + t[1] * best.mid, r: post * 0.3 });
  }
}
