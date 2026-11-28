/**
 * Style C transport family, part 3: the POLYGON teleporter chambers: the
 * one-hex chamber (structure shapes option B, round 10 B, the owner's pick;
 * S7 made it live for `teleporter` and `pocket_pad`) and, drawn by the same
 * code from its own parts (S7b), the Large Teleporter's plate chamber
 * (`FLOWER_CHAMBER_PARTS`, `flowerChamberGeom`). The square chamber's look, shaped to
 * the hex: a plated hex floor deck, four slanted armoured walls along the
 * keep line, a doorway stub each side of the two doorways (flat ±y sides,
 * each carrying the pocket slot its blast-door leaf slides into), a
 * chamfered tower with a violet charge coil at all six corners, and the
 * floor light ring, chevrons and strips.
 *
 * Geometry is never re-derived here: the walls, stubs and towers are
 * `HEX_CHAMBER_PARTS` (the collider and the hit parts read the same list),
 * the floor is the hex of inradius `padRadius`, the door line is the leaf
 * rig's centre line (wall band). Also home to the pieces both chamber
 * shapes share (the light geometry and floor tones), so the square chamber
 * file imports from here and never the other way.
 */
import {
  DECK, HAZARD, LAMP_AMBER, SIGN_GLASS, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, STENCIL, chamferBox, chevron, clipHalf,
  core, glow, lamp, mixColor, ngon, poly, polyBounds, rivets, rng, stripe, wornStripe, type Pt, type StyleCtx,
} from './structureStyleKit.js';
import { DOOR_LEAF_THICKNESS } from '../../../core/articulation/rigs/fences.js';
import {
  FLOWER_CHAMBER_FLOOR_POLY, FLOWER_CHAMBER_PARTS, FLOWER_TOWER_CENTERS, FLOWER_TOWER_NORMALS, FLOWER_TOWER_SIDE, HEX_CHAMBER_PARTS,
  HEX_TOWER_CENTERS, HEX_TOWER_SIDE,
} from '../../../shared-types/teleport.js';

// ── Shared by both chamber shapes ───────────────────────────────────────────

/** Charge-coil violet (the teleporter panel's charge bar colour). */
export const COIL_VIOLET = 0x9b7bff;
/** A coil's unlit track (dim violet glass). */
export const COIL_DIM = mixColor(COIL_VIOLET, SIGN_GLASS, 0.72);
/** Coil track segments per tower. */
export const COIL_SEGS = 24;
/** Floor light ring segments. */
const RING_SEGS = 36;
/** Deck strip depth and gap from the door line (the gatehouse's). */
const STRIP_D = 5;
const STRIP_GAP = DOOR_LEAF_THICKNESS / 2 + 7;
/** Chevron rows: distance in from the pad edge (× padRadius). */
const CHEVRON_ROWS = [0.06, 0.18, 0.3] as const;
/** How far a tower's raised block stands back from its plinth edge (at tower
 *  side 80): the cable socket plugs into that plinth lip. */
export const TOWER_LIP = 6;

/** Floor plate tones (a shade over the soot deck so ships read on it). */
export const FLOOR = mixColor(SLAB_DARK, DECK, 0.35);
export const FLOOR_PAINT = mixColor(STENCIL, DECK, 0.55);

export const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** An annulus segment from angle a0 to a1 (Pixi frame, clockwise from -y). */
function arcSeg(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): Pt[] {
  return [
    [cx + Math.cos(a0) * r1, cy + Math.sin(a0) * r1], [cx + Math.cos(a1) * r1, cy + Math.sin(a1) * r1],
    [cx + Math.cos(a1) * r0, cy + Math.sin(a1) * r0], [cx + Math.cos(a0) * r0, cy + Math.sin(a0) * r0],
  ];
}

/** A ring of `n` segments (small gaps between), starting at -y, clockwise. */
export function ringSegs(cx: number, cy: number, r0: number, r1: number, n: number, gap: number): Pt[][] {
  const out: Pt[][] = [];
  for (let i = 0; i < n; i++) {
    const a0 = -Math.PI / 2 + (i / n) * Math.PI * 2;
    out.push(arcSeg(cx, cy, r0, r1, a0 + gap, a0 + (Math.PI * 2) / n - gap));
  }
  return out;
}

/** What every chamber shape gives the bake and the live-light overlay
 *  (Pixi frame, y down). */
export interface ChamberLights {
  readonly r: number; readonly post: number; readonly h: number; readonly band: number; readonly door: number;
  /** Detail scale: 1 on the small pads (tower side 80). */
  readonly k: number;
  /** Tower side (the post on the small pads; the plate chamber's towers are
   *  bigger than its wall band). */
  readonly towerSide: number;
  readonly towers: readonly Pt[];
  /** Each tower's outward unit normal, Pixi frame (its cable socket face). */
  readonly towerNormals: readonly Pt[];
  readonly ring: readonly Pt[][];
  readonly chevrons: readonly Pt[][];
  readonly doorStrips: readonly Pt[][];
  readonly wallStrips: readonly Pt[][];
  readonly coils: readonly Pt[][][];
  readonly lens: readonly Pt[];
  readonly halo: readonly Pt[];
}

/** The light geometry of a chamber (cold: built once per kind). */
export function chamberLights(
  r: number, post: number, h: number, door: number, towers: readonly Pt[], wallStrips: readonly Pt[][],
  towerSide = post, towerNormals: readonly Pt[] = towers.map(([x, y]) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l] as const; }),
): ChamberLights {
  const band = h - post / 2, k = post / 80;
  const chevrons: Pt[][] = [];
  const doorStrips: Pt[][] = [];
  for (const sy of [-1, 1] as const) {
    // Pointing inward: at the Pixi -y end, down (+y), and vice versa.
    for (const f of CHEVRON_ROWS) chevrons.push(chevron(0, sy * r * (1 - f), door * 0.75, r * 0.1, r * 0.035, sy > 0 ? -1 : 1));
    const x0 = -door + 6 * k, x1 = door - 6 * k, dy = sy * band;
    doorStrips.push(rect(x0, dy - STRIP_GAP - STRIP_D, x1, dy - STRIP_GAP), rect(x0, dy + STRIP_GAP, x1, dy + STRIP_GAP + STRIP_D));
  }
  return {
    r, post, h, band, door, k, towerSide, towers, towerNormals, chevrons, doorStrips, wallStrips,
    ring: ringSegs(0, 0, r * 0.58, r * 0.62, RING_SEGS, 0.02),
    coils: towers.map(([x, y]) => ringSegs(x, y, towerSide * 0.22, towerSide * 0.32, COIL_SEGS, 0.03)),
    lens: ngon(0, 0, r * 0.09, 24), halo: ngon(0, 0, r * 0.3, 32),
  };
}

// ── The hex chamber's geometry ──────────────────────────────────────────────

/** A slanted wall: its raised armour (`pts`, standing back TOWER_LIP from
 *  the corner towers' outer faces), its low plinth (`plinth`, the part),
 *  outward normal (angle and unit vector), half its inner face's length, the
 *  inner face's mid point (cx, cy) and the inner and outer faces' distances
 *  along the normal (`din`, `dout`; the hex: r and ro). */
interface HexWall {
  readonly pts: Pt[]; readonly plinth: Pt[]; readonly ang: number; readonly nx: number; readonly ny: number; readonly half: number;
  readonly cx: number; readonly cy: number; readonly din: number; readonly dout: number;
}
/** A doorway stub: its raised armour and plinth (as a wall's), the doorway
 *  side (Pixi ±1) and the x span of its inner face (on the floor edge). */
interface HexStub { readonly pts: Pt[]; readonly plinth: Pt[]; readonly sy: number; readonly ix0: number; readonly ix1: number }

export interface HexChamberGeom extends ChamberLights {
  readonly ro: number;
  readonly floor: readonly Pt[];
  readonly plates: readonly Pt[][];
  readonly walls: readonly HexWall[];
  readonly stubs: readonly HexStub[];
  /** The towers' footprints (the parts' chamfered octagons). */
  readonly towerParts: readonly Pt[][];
}

const SQRT3 = Math.sqrt(3);

/** A game-space (Y-up) part in the Pixi frame. */
const flip = (part: ReadonlyArray<{ readonly x: number; readonly y: number }>): Pt[] => part.map((p) => [p.x, -p.y] as const);

/** Clip `pts` to the flat-top hex of inradius `r` (its six face normals). */
function clipToHex(pts: Pt[], r: number): Pt[] {
  let out = pts;
  for (let j = 0; j < 6 && out.length >= 3; j++) {
    const a = Math.PI / 6 + (j * Math.PI) / 3;
    out = clipHalf(out, Math.cos(a), Math.sin(a), r);
  }
  return out;
}

/** The plated floor: a grid of chamfered plates, clipped to the hex. */
function floorPlates(r: number, k: number): Pt[][] {
  const n = Math.max(4, Math.round((2 * r) / 160)), s = (2 * r) / n, cols = Math.ceil((4 * r) / SQRT3 / s);
  const out: Pt[][] = [];
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < n; j++) {
      const p = clipToHex(chamferBox(-(cols * s) / 2 + i * s + 2 * k, -r + j * s + 2 * k, s - 4 * k, s - 4 * k, 6 * k), r - 2 * k);
      if (p.length < 3) continue;
      const b = polyBounds(p);
      if (b.w > 12 * k && b.h > 12 * k) out.push(p);
    }
  }
  return out;
}

/** `pts` cut `back` in from every corner tower's radial outer face. The
 *  wall parts already end at those faces (`HEX_CHAMBER_PARTS`); the raised
 *  armour stands TOWER_LIP back from them, like the towers' own, so the
 *  radial cable socket plugs into a low lip and never sits under armour. */
function endAtTowers(pts: Pt[], towers: readonly Pt[], normals: readonly Pt[], half: number, back: number): Pt[] {
  let out = pts;
  towers.forEach(([x, y], i) => {
    // Only the towers on this wall's own corners: the plate chamber is
    // concave, so a far tower's plane would cut it.
    if (!pts.some(([px, py]) => Math.hypot(px - x, py - y) < 3 * half)) return;
    const [nx, ny] = normals[i]!;
    out = clipHalf(out, nx, ny, nx * x + ny * y + half - back);
  });
  return out;
}

/** The hex chamber of `r` (floor inradius), `ro` (hull inradius), `post`,
 *  `door` (cold: built once per kind). */
export function hexChamberGeom(r: number, ro: number, post: number, door: number): HexChamberGeom {
  const k = post / 80;
  return polyChamberGeom(r, ro, post, door, HEX_CHAMBER_PARTS, HEX_TOWER_CENTERS, null, HEX_TOWER_SIDE, ngon(0, 0, (2 * r) / SQRT3, 6), floorPlates(r, k));
}

/** The Large Teleporter's plate chamber (S7b), drawn as the hex chamber from
 *  its own parts, towers and floor (cold: built once per kind). */
export function flowerChamberGeom(r: number, ro: number, post: number, door: number): HexChamberGeom {
  const floor = flip(FLOWER_CHAMBER_FLOOR_POLY);
  return polyChamberGeom(
    r, ro, post, door, FLOWER_CHAMBER_PARTS, FLOWER_TOWER_CENTERS, FLOWER_TOWER_NORMALS, FLOWER_TOWER_SIDE, floor, polyFloorPlates(floor, r, post / 80),
  );
}

/** Signed area × 2 (Pixi frame). */
function area2(p: readonly Pt[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const [x0, y0] = p[i]!, [x1, y1] = p[(i + 1) % p.length]!; a += x0 * y1 - x1 * y0; }
  return a;
}

/** A floor whose reflex corners (the plate chamber's notches) bound a convex
 *  core: the core (the reflex corners) and the convex run between each two
 *  (a petal). Each piece's edges flagged: on the outline (inset) or a cut. */
function convexPieces(floor: readonly Pt[]): Array<{ pts: Pt[]; rim: boolean[] }> {
  const n = floor.length, sgn = Math.sign(area2(floor));
  const reflex: number[] = [];
  for (let i = 0; i < n; i++) {
    const [ax, ay] = floor[(i + n - 1) % n]!, [bx, by] = floor[i]!, [cx, cy] = floor[(i + 1) % n]!;
    if (Math.sign((bx - ax) * (cy - by) - (by - ay) * (cx - bx)) === -sgn) reflex.push(i);
  }
  if (reflex.length === 0) return [{ pts: floor.slice(), rim: floor.map(() => true) }];
  const out = [{ pts: reflex.map((i) => floor[i]!), rim: reflex.map(() => false) }];
  reflex.forEach((a, j) => {
    const b = reflex[(j + 1) % reflex.length]!, pts: Pt[] = [], rim: boolean[] = [];
    for (let i = a; ; i = (i + 1) % n) { pts.push(floor[i]!); rim.push(i !== b); if (i === b) break; }
    rim[rim.length - 1] = false; // the closing cut, b back to a
    out.push({ pts, rim });
  });
  return out;
}

/** The plated floor of any polygon floor: `floorPlates`' grid, clipped to
 *  each convex piece (`convexPieces`), inset from the outline only. */
function polyFloorPlates(floor: readonly Pt[], r: number, k: number): Pt[][] {
  const n = Math.max(4, Math.round((2 * r) / 160)), s = (2 * r) / n, b = polyBounds(floor);
  const cols = Math.ceil(b.w / s), rows = Math.ceil(b.h / s), out: Pt[][] = [];
  const pieces = convexPieces(floor), sgn = Math.sign(area2(floor));
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const plate = chamferBox(-(cols * s) / 2 + i * s + 2 * k, -(rows * s) / 2 + j * s + 2 * k, s - 4 * k, s - 4 * k, 6 * k);
      for (const { pts, rim } of pieces) {
        let p = plate;
        for (let e = 0; e < pts.length && p.length >= 3; e++) {
          const [ax, ay] = pts[e]!, [bx, by] = pts[(e + 1) % pts.length]!, l = Math.hypot(bx - ax, by - ay);
          const nx = (sgn * (by - ay)) / l, ny = (-sgn * (bx - ax)) / l; // outward
          p = clipHalf(p, nx, ny, nx * ax + ny * ay - (rim[e] ? 2 * k : 0));
        }
        if (p.length < 3) continue;
        const pb = polyBounds(p);
        if (pb.w > 12 * k && pb.h > 12 * k) out.push(p);
      }
    }
  }
  return out;
}

/** A polygon chamber's drawing geometry from its parts (towers last), tower
 *  centres and normals (game frame; null = radial), tower side, floor and
 *  floor plates (Pixi frame). */
function polyChamberGeom(
  r: number, ro: number, post: number, door: number, parts: ReadonlyArray<ReadonlyArray<{ readonly x: number; readonly y: number }>>,
  centres: ReadonlyArray<readonly [number, number]>, normals: ReadonlyArray<readonly [number, number]> | null, towerSide: number,
  floor: Pt[], plates: Pt[][],
): HexChamberGeom {
  const k = post / 80, nT = centres.length, lip = TOWER_LIP * k;
  const towers = centres.map(([x, y]) => [x, -y] as const);
  const towerNormals = normals === null
    ? towers.map(([x, y]) => { const l = Math.hypot(x, y); return [x / l, y / l] as const; })
    : normals.map(([x, y]) => [x, -y] as const);
  const cut = (pts: Pt[]): { pts: Pt[]; plinth: Pt[] } =>
    ({ pts: endAtTowers(pts, towers, towerNormals, towerSide / 2, lip), plinth: pts });
  const solid = parts.slice(0, parts.length - nT);
  const walls: HexWall[] = [];
  const stubs: HexStub[] = [];
  for (const part of solid) {
    const pts = flip(part);
    const inner = pts.filter(([, y]) => Math.abs(Math.abs(y) - r) < 0.5);
    if (pts.every(([, y]) => Math.abs(y) >= r - 0.5)) {
      // A doorway stub: wholly in a flat ±y side.
      const xs = inner.map(([x]) => x);
      stubs.push({ ...cut(pts), sy: Math.sign(pts[0]![1]), ix0: Math.min(...xs), ix1: Math.max(...xs) });
      continue;
    }
    // The outward normal: the centroid's direction on the hex (its walls are
    // radial); its own longest face on the plate chamber (concave).
    let cx = 0, cy = 0;
    for (const [x, y] of pts) { cx += x; cy += y; }
    let ang = Math.atan2(cy, cx);
    if (normals !== null) {
      let best = 0;
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i]!, [bx, by] = pts[(i + 1) % pts.length]!, l = Math.hypot(bx - ax, by - ay);
        if (l <= best) continue;
        best = l;
        const ex = (by - ay) / l, ey = -(bx - ax) / l, sg = ex * cx + ey * cy > 0 ? 1 : -1;
        ang = Math.atan2(sg * ey, sg * ex);
      }
    }
    const nx = Math.cos(ang), ny = Math.sin(ang), tx = -ny, ty = nx;
    const ds = pts.map(([x, y]) => nx * x + ny * y), din = Math.min(...ds), dout = Math.max(...ds);
    const ts = pts.filter((_, i) => ds[i]! < din + 0.5).map(([x, y]) => tx * x + ty * y);
    const t0 = Math.min(...ts), t1 = Math.max(...ts), tm = (t0 + t1) / 2;
    walls.push({ ...cut(pts), ang, nx, ny, half: (t1 - t0) / 2, cx: nx * din + tx * tm, cy: ny * din + ty * tm, din, dout });
  }
  // Status strip on the inner face of each slanted wall, clear of the towers.
  const wallStrips = walls.map((w) => {
    const tx = -w.ny, ty = w.nx, run = w.half * 0.66, tc = tx * w.cx + ty * w.cy;
    return clipHalf(clipHalf(stripe(w.pts, w.ang, w.din + 13 * k, 6 * k), tx, ty, tc + run), -tx, -ty, -tc + run);
  });
  const lights = chamberLights(r, post, ro, door, towers, wallStrips, towerSide, towerNormals);
  return {
    ...lights, ro, walls, stubs, floor, plates,
    towerParts: parts.slice(-nT).map(flip),
  };
}

// ── The hex bake ────────────────────────────────────────────────────────────

/** The plated hex floor deck, the doorway sills and the hazard thresholds. */
export function hexFloor(c: StyleCtx, g: HexChamberGeom): void {
  const { r, ro, door, k } = g;
  poly(c, g.floor, DECK, 'metal', 0, 0.5);
  const rand = rng(c.seed * 7919 + 41);
  g.plates.forEach((p, i) => {
    poly(c, p, mixColor(FLOOR, DECK, 0.15 + 0.3 * rand()), 'metal', 1.5, 1.5, { seams: 20 * k, seamAngle: i % 2 === 0 ? 0 : Math.PI / 2 });
  });
  for (const sy of [-1, 1] as const) {
    poly(c, sy > 0 ? rect(-door, r, door, ro) : rect(-door, -ro, door, -r), DECK, 'metal', 0, 0.5, { seams: 24 * k, seamAngle: 0 });
    const ty = sy * (ro - 7 * k);
    poly(c, rect(-door, ty - 4.5 * k, door, ty + 4.5 * k), HAZARD, 'hazard', 1, 0.6);
  }
  for (const seg of ringSegs(0, 0, r * 0.4, r * 0.41, 24, 0.04)) poly(c, seg, FLOOR_PAINT, 'mark', 0, 0.3);
}

/** The four slanted walls (a low plinth to the towers' faces, dark armour
 *  standing back TOWER_LIP from them, worn trim on the keep line, rivets
 *  down the middle) and the four doorway stubs, each carrying the pocket
 *  slot its blast-door leaf slides into. */
export function hexWalls(c: StyleCtx, g: HexChamberGeom): void {
  const { r, ro, band, k } = g;
  let salt = 61;
  for (const w of g.walls) {
    poly(c, w.plinth, SLAB_DARK, 'metal', 4, 1);
    const body = core(c, w.pts, SLAB_DARK, 22, w.ang);
    wornStripe(c, body, w.ang, w.dout - 14 * k, 8 * k, salt++);
    const m = (w.dout - w.din) / 2 + 4 * k, run = w.half * 0.62, tx = -w.ny, ty = w.nx;
    const mx = w.cx + w.nx * m, my = w.cy + w.ny * m;
    rivets(c, [mx - tx * run, my - ty * run], [mx + tx * run, my + ty * run], 16 * k, 1.8 * k);
  }
  for (const s of g.stubs) {
    poly(c, s.plinth, SLAB_DARK, 'metal', 4, 1);
    const body = core(c, s.pts, SLAB_DARK, 22, Math.PI / 2);
    const dy = s.sy * band;
    wornStripe(c, body, Math.PI / 2, s.sy * (ro - 10 * k), 7 * k, salt++);
    poly(c, stripe(s.pts, Math.PI / 2, dy, DOOR_LEAF_THICKNESS + 3), SOOT, 'metal', -3, 1.5);
    for (const sy of [-1, 1]) {
      poly(c, stripe(s.pts, Math.PI / 2, dy + sy * (DOOR_LEAF_THICKNESS / 2 + 3), 3), mixColor(SLAB_LIGHT, 0xffffff, 0.25), 'metal', 2, 0.6);
    }
    const ry = s.sy * (r + 6 * k);
    rivets(c, [s.ix0 + 8 * k, ry], [s.ix1 - 8 * k, ry], 14 * k, 1.6 * k);
  }
}

/** The six corner towers: the chamfered plinth (the part), a raised armour
 *  block standing back TOWER_LIP all round (the radial cable socket plugs
 *  into the lip), an armour cap, the charge coil in its housing (baked dim;
 *  the overlay fills it) and a work lamp looking into the chamber. */
export function hexTowers(c: StyleCtx, g: HexChamberGeom): void {
  const { towerSide: post, k } = g;
  const half = post / 2, cut = post * 0.32, lip = TOWER_LIP * k, w = post - 2 * lip;
  for (let i = 0; i < g.towers.length; i++) {
    const [x, y] = g.towers[i]!;
    poly(c, g.towerParts[i]!, SLAB_DARK, 'metal', 4, 1);
    core(c, chamferBox(x - half + lip, y - half + lip, w, w, cut), SLAB, 34, Math.PI / 4);
    poly(c, chamferBox(x - half + lip + 5 * k, y - half + lip + 5 * k, w - 10 * k, w - 10 * k, cut - 3 * k), SLAB_LIGHT, 'metal', 4, 1.2,
      { seams: 14 * k, seamAngle: 0 });
    poly(c, ngon(x, y, post * 0.37, 16), SLAB_DARK, 'metal', 6, 1.5);
    for (const seg of g.coils[i]!) glow(c, seg, c.live ? COIL_DIM : SIGN_GLASS, 1);
    glow(c, ngon(x, y, post * 0.1, 12), c.live ? COIL_DIM : SIGN_GLASS, 1);
    const [nx, ny] = g.towerNormals[i]!, d = half - 6 * k;
    lamp(c, x - nx * d, y - ny * d, 3 * k, LAMP_AMBER);
  }
}

/** Livery sigils: one on each slanted wall, mid-band. */
export function hexSigils(c: StyleCtx, g: HexChamberGeom): void {
  for (const w of g.walls) {
    const m = (w.dout - w.din) / 2;
    c.sigils.push({ x: w.cx + w.nx * m, y: w.cy + w.ny * m, r: g.post * 0.3 });
  }
}
