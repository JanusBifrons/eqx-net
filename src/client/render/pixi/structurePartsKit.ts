/**
 * Structure shapes parts art: the drawer context and the shared vocabulary
 * a kind's polygon parts drawer draws with (`polyParts` plugs it into the
 * one parts seam, `withCoreParts` in structurePartsArt.ts; the drawers are
 * structurePartsArt.<family>.ts). Every helper takes the frame polygon `f`
 * (one part, pixi space) its plates must fit in.
 */
import {
  HAZARD, RIVET, SLAB_DARK, centroid, chamferBox, clipHalf, fits, mixColor, ngon, polyBounds, polyEdgeDist, rivetPolys, rng,
  stripe, trussPolys, type PolyMat, type PolyOp, type Pt, type Pts, type StyleBand, type StyleCtx,
} from './structureStyleKit.js';
import { structureParts, type StructureKindId } from '../../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES } from '../../../shared-types/structureKinds/outline.js';

/** What a kind's parts drawer gets: the parts and zones in pixi space (y
 *  down; `parts[0]` is the core), and sinks that only accept geometry that
 *  fits the frame polygon it is drawn into. */
export interface PartsCtx {
  kindId: StructureKindId;
  accent: number;
  seed: number;
  live: boolean;
  livery: boolean;
  /** `structureParts(kind)` in pixi space; [0] = the core. */
  parts: readonly Pts[];
  /** The kind's zones (not solid; the assembly output pad), pixi space. */
  zones: readonly Pts[];
  /** A plate inside frame `f` (dropped if any point falls outside it). */
  put(f: Pts, pts: Pts, color: number, mat: PolyMat, lift: number, bevel: number, extra?: Partial<PolyOp>): boolean;
  /** A hard work lamp at (x, y), only where it lands inside `f`. */
  lamp(f: Pts, x: number, y: number, r: number, color: number): void;
  /** An owner sigil slot, only where its disc sits inside `f`. */
  sigil(f: Pts, x: number, y: number, r: number): void;
  /** A worn accent stripe across `f` (direction `ang`, offset `off`, `w`
   *  wide), broken into seeded segments; the owner's band follows it. */
  worn(f: Pts, ang: number, off: number, w: number, salt: number): void;
  /** Where a gauge window's glass landed (x, y, w, h, px): only the gauge
   *  collector (structurePartsGauges.ts) listens; the bake ignores it. */
  gauge?(x: number, y: number, w: number, h: number): void;
}

/** Draws one kind's polygon parts (a `PartsCtx`); `polyParts` turns it into
 *  a parts drawer for the one parts seam (`withCoreParts`). */
export type PolyPartsDrawer = (c: PartsCtx) => void;

type XY = Readonly<{ x: number; y: number }>;
const toPx = (part: readonly XY[]): Pt[] => part.map((p) => [p.x, -p.y] as const);

/**
 * A polygon-parts drawer as a parts drawer for `withCoreParts`
 * (structurePartsArt.ts): it gets the kind's real part polygons and zones
 * (`structureParts`, `STRUCTURE_B_SHAPES.zones`, y flipped), and its plates
 * go UNDER the core art (spliced in at the plan's start), so where an arm
 * meets the core it tucks under it. Lamps go through `c.lit` (dropped when
 * unpowered), sigils and worn bands into the plan's livery lists.
 */
export function polyParts(kindId: StructureKindId, draw: PolyPartsDrawer): (c: StyleCtx) => void {
  return (s) => {
    const under: PolyOp[] = [];
    draw(partsCtx(kindId, s, under));
    s.polys.unshift(...under);
  };
}

/** The `PartsCtx` over style context `s`: plates into `under`; lamps,
 *  sigils and bands into `s`; gauge windows to `gauge`, when given. */
export function partsCtx(kindId: StructureKindId, s: StyleCtx, under: PolyOp[], gauge?: PartsCtx['gauge']): PartsCtx {
  const c: PartsCtx = {
    kindId, accent: s.accent, seed: s.seed, live: s.live, livery: s.livery,
    parts: structureParts(kindId).map(toPx),
    zones: (STRUCTURE_B_SHAPES[kindId]?.zones ?? []).map((z) => z.map(([x, y]) => [x, y] as const)),
    put: (f, pts, color, mat, lift, bevel, extra) => {
      if (pts.length < 3 || !fits(f, pts, 0)) return false;
      under.push({ pts, color, mat, lift, bevel, ...extra });
      return true;
    },
    lamp: (f, x, y, r, color) => { if (polyEdgeDist(f, x, y) > r * 0.5) s.lit(x, y, r, color); },
    sigil: (f, x, y, r) => { if (s.livery && polyEdgeDist(f, x, y) > r) s.sigils.push({ x, y, r }); },
    worn: (f, ang, off, w, salt) => wornIn(c, s.bands, f, ang, off, w, salt),
    ...(gauge !== undefined ? { gauge } : {}),
  };
  return c;
}

/** `wornStripe` for a part: the band of `f`, cut into seeded segments of
 *  worn accent paint, each also an owner band when livery is on. */
function wornIn(c: PartsCtx, bands: StyleBand[], f: Pts, ang: number, off: number, w: number, salt: number): void {
  const band = stripe(f, ang, off, w);
  if (band.length < 3) return;
  const tx = -Math.sin(ang), ty = Math.cos(ang);
  let lo = Infinity, hi = -Infinity;
  for (const [x, y] of band) { const s = x * tx + y * ty; lo = Math.min(lo, s); hi = Math.max(hi, s); }
  const r = rng(c.seed * 104729 + salt);
  let s = lo;
  while (s < hi - 2) {
    const len = Math.min(hi - s, 14 + r() * 30);
    const seg = clipHalf(clipHalf(band, tx, ty, s + len), -tx, -ty, -s);
    if (seg.length >= 3 && fits(f, seg, 0)) {
      c.put(f, seg, mixColor(c.accent, SLAB_DARK, 0.7), 'paint', 0.8, 0.8);
      if (c.livery) bands.push({ ...polyBounds(seg), pts: seg });
    }
    s += len + 3 + r() * 7;
  }
}

// ── Shared part vocabulary (each fitted to the part `f` it is drawn in) ────

/** Scale `pts` about their centroid by `k` (a convex part's inset). */
export function shrink(pts: Pts, k: number): Pt[] {
  const [cx, cy] = centroid(pts);
  return pts.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k] as const);
}

/** Inset a polygon by a fixed distance `d` (via centroid scale, sized on the
 *  part's short side, so a thin part keeps its proportions). */
export function inset(pts: Pts, d: number): Pt[] {
  const b = polyBounds(pts);
  return shrink(pts, Math.max(0.1, 1 - (2 * d) / Math.max(1, Math.min(b.w, b.h))));
}

/** The part itself as a solid slab: thick bevel, faceted roof, seams. */
export function slabPart(c: PartsCtx, f: Pts, color: number, lift: number, seamAngle = 0): void {
  const b = polyBounds(f);
  const run = Math.min(b.w, b.h) * 0.1;
  c.put(f, f, color, 'metal', lift, Math.max(3, run * 0.5), { roof: [3, run], seams: Math.max(16, Math.min(b.w, b.h) * 0.2), seamAngle });
}

/** A lattice girder from `a` to `b`, `w` deep, inside `f`. */
export function trussIn(c: PartsCtx, f: Pts, a: Pt, b: Pt, w: number, color: number, lift: number): void {
  trussPolys((pts, col, mat, l, bv) => c.put(f, pts, col, mat, l, bv), a, b, w, color, lift);
}

/** A row of rivet heads from `a` to `b`, inside `f`. */
export function rivetsIn(c: PartsCtx, f: Pts, a: Pt, b: Pt, step = 12, r = 2.2): void {
  rivetPolys((pts, col, mat, l, bv) => c.put(f, pts, col, mat, l, bv), a, b, step, r, RIVET);
}

/** A bolted pin hub at (x, y): collar, plate, bright pin. */
export function hubIn(c: PartsCtx, f: Pts, x: number, y: number, r: number, color: number, lift: number): void {
  c.put(f, ngon(x, y, r, 8, Math.PI / 8), color, 'metal', lift, Math.max(1, r * 0.2));
  c.put(f, ngon(x, y, r * 0.45, 8, Math.PI / 8), RIVET, 'metal', lift + 2, 0.6);
}

/** Hazard bars across the box (x, y, w, h), as broken dashes along x. */
export function hazardDashes(c: PartsCtx, f: Pts, x: number, y: number, w: number, h: number, lift: number): void {
  const n = Math.max(2, Math.round(w / (h * 4)));
  const step = w / n;
  for (let i = 0; i < n; i++) c.put(f, chamferBox(x + i * step + step * 0.12, y, step * 0.76, h, h * 0.25), HAZARD, 'hazard', lift, 0.6);
}

/** A gauge housing over the box (x, y, w, h): a slab with a dark sunken
 *  window and graduation ticks. The window glass is baked dead (`dead`);
 *  the level it shows is live state (structurePartsGauges.ts lights it). */
export function gaugeIn(c: PartsCtx, f: Pts, x: number, y: number, w: number, h: number, house: number, dead: number, lift: number): void {
  const m = Math.min(w, h);
  c.put(f, chamferBox(x, y, w, h, m * 0.18), house, 'metal', lift, Math.max(1.5, m * 0.08), { roof: [2, m * 0.12] });
  const ix = x + m * 0.16, iy = y + m * 0.16, iw = w - m * 0.32, ih = h - m * 0.32;
  c.put(f, chamferBox(ix, iy, iw, ih, m * 0.08), SLAB_DARK, 'metal', -2, 1);
  if (c.put(f, chamferBox(ix + 2, iy + 2, iw - 4, ih - 4, m * 0.06), dead, 'glow', -0.8, 1, { alpha: 0.85 })) c.gauge?.(ix + 2, iy + 2, iw - 4, ih - 4);
  const along = iw >= ih;
  const n = 4;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const tick: Pt[] = along
      ? chamferBox(ix + iw * t - 0.8, iy + ih * 0.6, 1.6, ih * 0.4, 0.3)
      : chamferBox(ix + iw * 0.6, iy + ih * t - 0.8, iw * 0.4, 1.6, 0.3);
    c.put(f, tick, RIVET, 'mark', 0.3, 0.3);
  }
}
