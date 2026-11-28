/**
 * Style C, family "core": the Capital's ring fortress (structure shapes
 * A-capital; the owner's pick "Ring fortress (B · PICKED)" on the design
 * board, `diag/structure-shapes/index.html` `capB`). The beacon
 * (`structureStyleC.core.ts`) draws it only once the Capital's option-B
 * shape is live (`capitalFortressLive`); until then it draws today's 560 u
 * keep, unchanged.
 *
 * Every solid piece is drawn FROM the fortress parts
 * (`CAPITAL_FORTRESS_PARTS`, `capitalFortress.ts`: the wall segments, the
 * bastions, the gate posts, the keep) moved into Pixi space (y down), never
 * from copies of their numbers; the board's insets, turrets and marks are
 * placed relative to each part, in board units (`B`). The geometry is built
 * once at module load; the drawer only pushes it into the plan, which is
 * baked once per look (never per frame).
 */
import { CAPITAL_BOARD_SCALE, CAPITAL_FORTRESS_PARTS } from '../../../shared-types/structureKinds/capitalFortress.js';
import {
  LAMP_AMBER, SLAB, SLAB_DARK, SLAB_LIGHT, STEEL, WELD, centroid, lamp, mixColor, ngon, poly, polyBounds, stripe,
  type Pt, type Pts, type StyleCtx,
} from './structureStyleKit.js';

/** The part counts in `CAPITAL_FORTRESS_PARTS`'s documented order: the wall
 *  segments, the bastions, the gate posts (two per gate), then the keep. */
export const FORTRESS_COUNTS = Object.freeze({ walls: 3, bastions: 3, posts: 6, keep: 1 });

/** A game-frame (Y-up) part as a Pixi-space (y-down) polygon. */
function toPx(part: readonly { x: number; y: number }[]): Pt[] {
  return part.map((p) => [p.x, -p.y] as const);
}

const PARTS_PX: readonly Pts[] = CAPITAL_FORTRESS_PARTS.map(toPx);
const P0 = FORTRESS_COUNTS.walls, P1 = P0 + FORTRESS_COUNTS.bastions, P2 = P1 + FORTRESS_COUNTS.posts;
export const FORTRESS_WALLS: readonly Pts[] = PARTS_PX.slice(0, P0);
export const FORTRESS_BASTIONS: readonly Pts[] = PARTS_PX.slice(P0, P1);
export const FORTRESS_POSTS: readonly Pts[] = PARTS_PX.slice(P1, P2);
export const FORTRESS_KEEP: Pts = PARTS_PX[P2]!;

/** One board unit in game units (the parts' own board scale). */
export const B = CAPITAL_BOARD_SCALE;

/** Direction (radians, Pixi frame) of a polygon's centroid from the centre. */
export function dirOf(pts: Pts): number {
  const [x, y] = centroid(pts);
  return Math.atan2(y, x);
}

/** A point `r` out along direction `a`, offset `t` across it. */
export function at(a: number, r: number, t = 0): Pt {
  const c = Math.cos(a), s = Math.sin(a);
  return [c * r - s * t, s * r + c * t];
}

/** A strip `w` wide from `a` to `b`. */
export function bar(a: Pt, b: Pt, w: number): Pt[] {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
  const nx = (-dy / L) * (w / 2), ny = (dx / L) * (w / 2);
  return [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]];
}

/** The polygon offset inward by `d` (mitred; fine for the small insets here,
 *  the concave wall segments included). Either winding. */
export function insetPts(pts: Pts, d: number): Pt[] {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!, q = pts[(i + 1) % pts.length]!;
    area += p[0] * q[1] - q[0] * p[1];
  }
  const k = area > 0 ? 1 : -1; // flips the edge normal to point inward
  const n = pts.length;
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i + n - 1) % n]!, b = pts[i]!, c = pts[(i + 1) % n]!;
    const l0 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, l1 = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
    const n0x = (-(b[1] - a[1]) / l0) * k, n0y = ((b[0] - a[0]) / l0) * k;
    const n1x = (-(c[1] - b[1]) / l1) * k, n1y = ((c[0] - b[0]) / l1) * k;
    const mx = n0x + n1x, my = n0y + n1y;
    const dot = (mx * n0x + my * n0y) || 1;
    out.push([b[0] + (mx * d) / dot, b[1] + (my * d) / dot]);
  }
  return out;
}

interface WallArt { base: Pts; walk: Pts; seamAngle: number; marks: Pts[] }
interface BastionArt { base: Pts; deck: Pts; band: Pts; turret: Pts; barrel: Pts; lamps: Pt[] }

/** The ring wall (A8): each segment's plate, its raised wall walk (the
 *  board's `u` band, 8 board units in) and the board's `d` marks (two radial
 *  cuts either side of the crown, two at the shoulders) as weld seams. */
const WALLS: readonly WallArt[] = FORTRESS_WALLS.map((base) => {
  const a = dirOf(base);
  const marks: Pts[] = [];
  for (const s of [-1, 1]) {
    marks.push(bar(at(a, 95 * B, s * 20 * B), at(a, 103 * B, s * 20 * B), 1.6 * B));
    marks.push(bar(at(a, 80 * B, s * 58 * B), at(a, 88 * B, s * 52 * B), 1.6 * B));
  }
  return { base, walk: insetPts(base, 8 * B), seamAngle: a + Math.PI / 2, marks };
});

/** The bastions (A8): the plate, its raised gun deck (the board's `u`, about
 *  9 board units in), an owner band across the deck's inner end, the
 *  octagonal turret (`oc` at 124, radius 10) with its barrel out to 146, and
 *  two amber work lamps on the shoulders. */
const BASTIONS: readonly BastionArt[] = FORTRESS_BASTIONS.map((base) => {
  const a = dirOf(base);
  const deck = insetPts(base, 9 * B);
  return {
    base, deck,
    band: stripe(deck, a, 113 * B, 5 * B),
    turret: ngon(...at(a, 124 * B), 10 * B, 8, a + Math.PI / 8),
    barrel: bar(at(a, 128 * B), at(a, 146 * B), 3 * B),
    lamps: [at(a, 104 * B, -27 * B), at(a, 104 * B, 27 * B)],
  };
});

/** The ring wall and the bastions (A8). Plates sit on the plan's floor
 *  (`level: 0`), so a bastion over the wall stands at its own height. */
export function fortressWalls(c: StyleCtx): void {
  for (const w of WALLS) {
    poly(c, w.base, SLAB, 'metal', 34, 2.2 * B, { roof: [6, 5 * B], seams: 11 * B, seamAngle: w.seamAngle, level: 0 });
    poly(c, w.walk, SLAB_LIGHT, 'metal', 6, 0.8 * B, { seams: 4 * B, seamAngle: w.seamAngle });
    for (const m of w.marks) poly(c, m, WELD, 'mark', 0.6, 0.4 * B);
  }
  for (const b of BASTIONS) {
    poly(c, b.base, SLAB, 'metal', 46, 2.4 * B, { roof: [8, 6 * B], level: 0 });
    poly(c, b.deck, SLAB_LIGHT, 'metal', 8, 0.8 * B, { seams: 5 * B, seamAngle: 0 });
    poly(c, b.band, mixColor(c.accent, SLAB_DARK, 0.7), 'paint', 0.8, 0.4 * B);
    if (c.livery && b.band.length >= 3) c.bands.push({ ...polyBounds(b.band), pts: b.band });
    poly(c, b.turret, SLAB_DARK, 'metal', 14, 1.2 * B, { roof: [4, 3 * B] });
    poly(c, b.barrel, STEEL, 'metal', 18, 0.6 * B);
    for (const [x, y] of b.lamps) lamp(c, x, y, 1.6 * B, LAMP_AMBER);
  }
}

/** The Capital's ring fortress in style C. */
export function fortress(c: StyleCtx): void {
  fortressWalls(c);
}
