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
  LAMP_AMBER, LAMP_WHITE, SIGN_GLASS, SLAB, SLAB_DARK, SLAB_LIGHT, STEEL, STENCIL, WELD, centroid, glow, lamp, mixColor,
  ngon, poly, polyBounds, scalePts, stripe,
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

interface GateArt { posts: Pts[]; slots: Pts[]; dashes: Pts[]; lamps: Pt[] }
interface BayArt { pad: Pts; stripes: Pts[]; lamps: Pt[] }

/** The keep's circumradius in board units (its first corner's distance). */
const KEEP_R = Math.hypot(...FORTRESS_KEEP[0]!) / B;

/** The gates (A9), one per pair of posts: each post's plate and its lit
 *  field slot (the board's `u`, 4 board units in), a white lamp on each
 *  post's inner face, and the board's dashed approach lane down the gate's
 *  axis from just off the keep (48) out to the posts' outer end (120). */
const GATES: readonly GateArt[] = Array.from({ length: FORTRESS_POSTS.length / 2 }, (_, g) => {
  const posts = [FORTRESS_POSTS[2 * g]!, FORTRESS_POSTS[2 * g + 1]!];
  const [ax, ay] = centroid([centroid(posts[0]!), centroid(posts[1]!)]);
  const a = Math.atan2(ay, ax);
  const dashes: Pts[] = [];
  for (let r = KEEP_R + 2; r + 3 <= 120; r += 6) dashes.push(bar(at(a, r * B), at(a, (r + 3) * B), 1.6 * B));
  return {
    posts, slots: posts.map((p) => insetPts(p, 4 * B)), dashes,
    lamps: [at(a, 90 * B, -15 * B), at(a, 90 * B, 15 * B)],
  };
});

/** The keep (A9): the hex plate, its raised inner hex (the board's `u`, 33
 *  of 46), three buttress ribs out to the corners a twelfth-turn past each
 *  bastion (the board's `d` spokes), a dark bezel, the lit screen inside
 *  the board's amber ring (18) and that ring as a lit trim. */
const KEEP = (() => {
  const base = FORTRESS_KEEP;
  const ribs = FORTRESS_BASTIONS.map((bp) => {
    const want = dirOf(bp) + Math.PI / 6;
    let best = base[0]!, score = -Infinity;
    for (const v of base) { const s = Math.cos(Math.atan2(v[1], v[0]) - want); if (s > score) { score = s; best = v; } }
    return bar(scalePts([best], 33 / KEEP_R)[0]!, scalePts([best], (KEEP_R - 1) / KEEP_R)[0]!, 3 * B);
  });
  const ring = scalePts(base, 18 / KEEP_R);
  const trims = ring.map((p, i) => bar(p, ring[(i + 1) % ring.length]!, 1.6 * B));
  return {
    base, inner: scalePts(base, 33 / KEEP_R), ribs, trims,
    bezel: scalePts(base, 21 / KEEP_R), screen: scalePts(base, 17 / KEEP_R), hot: scalePts(base, 7 / KEEP_R),
  };
})();

/** The yard bays (A9; art only, not solid): one flat pad in the yard in
 *  front of each bastion (the board's `byard`, 54..80 out, 36 wide) with its
 *  three painted lane stripes and two small lamps on its inner corners. */
const BAYS: readonly BayArt[] = FORTRESS_BASTIONS.map((bp) => {
  const a = dirOf(bp);
  return {
    pad: [at(a, 54 * B, -18 * B), at(a, 80 * B, -18 * B), at(a, 80 * B, 18 * B), at(a, 54 * B, 18 * B)],
    stripes: [-10, -2, 6].map((t) => bar(at(a, 60 * B, t * B), at(a, 74 * B, t * B), 1.2 * B)),
    lamps: [at(a, 56 * B, -16 * B), at(a, 56 * B, 16 * B)],
  };
});

/** The gates, the keep and the yard bays (A9). The keep's screen carries the
 *  owner's sigil with livery on (it replaces the hot core lamp, whose glow
 *  would wash the emblem out, as on today's beacon). */
export function fortressCore(c: StyleCtx): void {
  for (const bay of BAYS) {
    poly(c, bay.pad, SLAB_DARK, 'metal', 2, 0.6 * B, { seams: 4 * B, seamAngle: 0, level: 0 });
    for (const s of bay.stripes) poly(c, s, STENCIL, 'mark', 0.3, 0.3 * B);
    for (const [x, y] of bay.lamps) lamp(c, x, y, 1 * B, LAMP_WHITE);
  }
  for (const g of GATES) {
    for (const d of g.dashes) poly(c, d, STENCIL, 'mark', 0.3, 0.3 * B);
    for (const p of g.posts) poly(c, p, SLAB, 'metal', 52, 1.6 * B, { roof: [6, 3 * B], level: 0 });
    for (const s of g.slots) glow(c, s, mixColor(LAMP_AMBER, SIGN_GLASS, 0.45), 0.6);
    for (const [x, y] of g.lamps) lamp(c, x, y, 1.4 * B, LAMP_WHITE);
  }
  const k = KEEP;
  poly(c, k.base, SLAB, 'metal', 60, 3 * B, { roof: [10, 8 * B], seams: 9 * B, seamAngle: 0, level: 0 });
  poly(c, k.inner, SLAB_LIGHT, 'metal', 10, 1 * B, { roof: [3, 4 * B] });
  for (const r of k.ribs) poly(c, r, STEEL, 'metal', 14, 0.6 * B);
  poly(c, k.bezel, SLAB_DARK, 'metal', 4, 0.6 * B);
  glow(c, k.screen, mixColor(c.accent, SIGN_GLASS, 0.8), 0.7);
  for (const t of k.trims) glow(c, t, LAMP_AMBER, 0.8);
  if (c.livery) c.sigils.push({ x: 0, y: 0, r: 14 * B, screen: true });
  else { glow(c, k.hot, LAMP_AMBER, 0.9); c.lit(0, 0, 7 * B, LAMP_AMBER); }
}

/** The Capital's ring fortress in style C: wall and bastions, then the
 *  gates, keep and yard bays. */
export function fortress(c: StyleCtx): void {
  fortressWalls(c);
  fortressCore(c);
}
