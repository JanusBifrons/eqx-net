/**
 * Structure shapes parts art: the drawer context and the shared vocabulary
 * a kind's polygon parts drawer draws with (`polyParts` plugs it into the
 * one parts seam, `withCoreParts` in structurePartsArt.ts; the drawers are
 * structurePartsArt.<family>.ts). Every helper takes the frame polygon `f`
 * (one part, pixi space) its plates must fit in.
 *
 * Below it, the machined box-part vocabulary for option-B box parts: the
 * small shared pieces a family's box parts drawer (`PartsDrawer`,
 * structurePartsArt.ts) builds a part from inside its own box
 * (`partBoxesPx`). Gunmetal slabs with a stepped roof tier, soot slats,
 * conduits to the core, lamps that sit on the part, gauges that show real
 * data (their live overlay and the core-scaled status wrapper are in
 * structurePartsGauges.ts). Build time only (bake / module load); nothing
 * per frame.
 */
import {
  HAZARD, LAMP_AMBER, RIVET, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, centroid, chamferBox, clipHalf, core, fits, glow, mixColor, ngon, poly,
  polyBounds, polyEdgeDist, rivetPolys, rng, strip, stripe, trussPolys, type PolyMat, type PolyOp, type Pt, type Pts, type StyleBand, type StyleCtx,
} from './structureStyleKit.js';
import { structureParts, type StructureKindId } from '../../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES } from '../../../shared-types/structureKinds/outline.js';
// Type only: structurePartsArt.ts loads this kit (via its heavy drawers), so a
// runtime import back would be a cycle.
import type { PartBox } from './structurePartsArt.js';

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

// ── Box parts vocabulary (each drawn inside its own part box) ──────────────

/** A part box as a chamfered polygon. */
export const boxChamfer = (b: PartBox, c: number): Pts => chamferBox(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0, c);
/** A box shrunk by `d` on every side. */
export const insetBox = (b: PartBox, d: number): PartBox => ({ x0: b.x0 + d, y0: b.y0 + d, x1: b.x1 - d, y1: b.y1 - d });
/** A box's centre. */
export const boxMid = (b: PartBox): Pt => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
/** A box's short side. */
export const boxShort = (b: PartBox): number => Math.min(b.x1 - b.x0, b.y1 - b.y0);
/** True when `inner` lies inside `outer` (a nested part: a raised tier). */
export const boxInside = (inner: PartBox, outer: PartBox): boolean =>
  inner !== outer && inner.x0 >= outer.x0 && inner.x1 <= outer.x1 && inner.y0 >= outer.y0 && inner.y1 <= outer.y1;

/** How far a part's raised art steps in from its box: the deck lip. */
export const PART_LIP = 7;

/** The deck lip every part stands on (the core's deck plate, lift 4): its
 *  raised art steps in by `PART_LIP`, so a cable stud on the part's outer
 *  face sits on the deck edge, never under a raised slab (stud audit).
 *  Returns the box the raised art fills. */
export function partDeckLip(c: StyleCtx, b: PartBox): PartBox {
  poly(c, boxChamfer(b, boxShort(b) * 0.14), SLAB_DARK, 'metal', 4, 2);
  return insetBox(b, PART_LIP);
}

/** A raised slab over the whole part box (on its deck lip), seams along its
 *  long side. Returns the slab polygon. */
export function partSlab(c: StyleCtx, part: PartBox, color = SLAB, lift = 16): Pts {
  const b = partDeckLip(c, part);
  return core(c, boxChamfer(b, boxShort(b) * 0.12), color, lift, (b.y1 - b.y0) > (b.x1 - b.x0) ? Math.PI / 2 : 0);
}

/** A stepped roof tier `d` in from the slab's edge (inside the deck lip; lower than its slab). */
export function partTier(c: StyleCtx, b: PartBox, d: number, color: number, lift = 8): Pts {
  const t = insetBox(b, PART_LIP + d);
  return core(c, boxChamfer(t, boxShort(t) * 0.1), color, lift, 0);
}

/** Soot slats across a box: rows (`rows` true, lines along x) or columns. */
export function slats(c: StyleCtx, b: PartBox, pitch: number, rows: boolean, color = SOOT): void {
  const L = rows ? b.y1 - b.y0 : b.x1 - b.x0, n = Math.max(2, Math.round(L / pitch));
  for (let j = 1; j < n; j++) {
    const t = j / n;
    if (rows) { const y = b.y0 + L * t; poly(c, strip([b.x0, y], [b.x1, y], 4), color, 'metal', 1, 0.6); }
    else { const x = b.x0 + L * t; poly(c, strip([x, b.y0], [x, b.y1], 4), color, 'metal', 1, 0.6); }
  }
}

/** A conduit from `a` to `b`: a dark sleeve, a lighter run. */
export function pipe(c: StyleCtx, a: Pt, b: Pt, w: number): void {
  poly(c, strip(a, b, w + 6), SLAB_DARK, 'metal', 5, 1);
  poly(c, strip(a, b, w), SLAB_LIGHT, 'metal', 7, w * 0.3);
}

/** Conduits bridging the gap between the core box `k` and a part `b` that
 *  sits clear of it on one axis (`n` runs, spread over the shared span); a
 *  part that overlaps the core box needs none. Each run tucks 8 units under
 *  both ends. */
export function bridgeToCore(c: StyleCtx, k: PartBox, b: PartBox, w: number, n = 1): void {
  const tuck = 8;
  if (b.x0 > k.x1 || b.x1 < k.x0) {
    const lo = Math.max(b.y0, k.y0), hi = Math.min(b.y1, k.y1);
    if (hi <= lo) return;
    const xa = b.x0 > k.x1 ? k.x1 - tuck : k.x0 + tuck, xb = b.x0 > k.x1 ? b.x0 + tuck : b.x1 - tuck;
    for (let j = 0; j < n; j++) { const y = lo + ((hi - lo) * (j + 1)) / (n + 1); pipe(c, [xa, y], [xb, y], w); }
  } else if (b.y0 > k.y1 || b.y1 < k.y0) {
    const lo = Math.max(b.x0, k.x0), hi = Math.min(b.x1, k.x1);
    if (hi <= lo) return;
    const ya = b.y0 > k.y1 ? k.y1 - tuck : k.y0 + tuck, yb = b.y0 > k.y1 ? b.y0 + tuck : b.y1 - tuck;
    for (let j = 0; j < n; j++) { const x = lo + ((hi - lo) * (j + 1)) / (n + 1); pipe(c, [x, ya], [x, yb], w); }
  }
}

/** A small hard work lamp on a part (the core's `lamp` checks the outline,
 *  which the parts lie outside). */
export function partLamp(c: StyleCtx, x: number, y: number, r: number, color = LAMP_AMBER): void {
  c.lit(x, y, r, color);
}

// ── Gauges (plan v4 #7: they show real data) ────────────────────────────────

/** An unlit gauge segment slot. */
export const GAUGE_SLOT = 0x262a30;

/** A segmented level gauge in a part box: segment rects (x, y, w, h,
 *  repeated), in fill order (bottom-up when vertical, left to right). */
export interface GaugeLayout { readonly box: PartBox; readonly segs: Float64Array; readonly n: number }

/** The gauge in box `b`: an inset well cut into ~42-unit segments along its
 *  long side. */
export function gaugeLayout(b: PartBox): GaugeLayout {
  const w = b.x1 - b.x0, h = b.y1 - b.y0, v = h > w;
  const inset = Math.min(w, h) * 0.2, gap = Math.min(w, h) * 0.07;
  const L = (v ? h : w) - 2 * inset, n = Math.max(3, Math.round(L / 42)), sl = (L - gap * (n - 1)) / n;
  const segs = new Float64Array(4 * n);
  for (let j = 0; j < n; j++) {
    if (v) { segs[4 * j] = b.x0 + inset; segs[4 * j + 1] = b.y1 - inset - (j + 1) * sl - j * gap; segs[4 * j + 2] = w - 2 * inset; segs[4 * j + 3] = sl; }
    else { segs[4 * j] = b.x0 + inset + j * (sl + gap); segs[4 * j + 1] = b.y0 + inset; segs[4 * j + 2] = sl; segs[4 * j + 3] = h - 2 * inset; }
  }
  return { box: b, segs, n };
}

/** A segmented level gauge in its box: housing, dark well, segments; the
 *  first `lit` segments glow `color` (the rest are dark slots). */
export function partGauge(c: StyleCtx, g: GaugeLayout, lit: number, color: number): void {
  const b = partDeckLip(c, g.box), m = boxShort(b);
  core(c, boxChamfer(b, m * 0.25), SLAB_DARK, 10, 0);
  poly(c, boxChamfer(insetBox(b, m * 0.14), m * 0.15), SOOT, 'metal', -2, 2);
  for (let j = 0; j < g.n; j++) {
    const s = g.segs, x = s[4 * j]!, y = s[4 * j + 1]!, w = s[4 * j + 2]!, h = s[4 * j + 3]!;
    const p = chamferBox(x, y, w, h, Math.min(w, h) * 0.12);
    if (j < lit) glow(c, p, color, 0.9);
    else poly(c, p, GAUGE_SLOT, 'metal', 0.5, 0.5);
  }
}

/** A ring gauge's segment count (`ringGauge`). */
export const RING_SEGS = 36;

/** Segment `j` of the ring gauge in box `b` (from the top, clockwise): the
 *  bake and a live overlay light the same quads. */
export function ringSegment(b: PartBox, j: number): Pts {
  const [cx, cy] = boxMid(b), ro = (b.x1 - b.x0) / 2, ri = ro * 0.82, da = (2 * Math.PI) / RING_SEGS, gap = da * 0.12;
  const a0 = -Math.PI / 2 + j * da + gap, a1 = a0 + da - 2 * gap, r0 = ri + 3, r1 = ro - 4;
  return [
    [cx + r0 * Math.cos(a0), cy + r0 * Math.sin(a0)], [cx + r1 * Math.cos(a0), cy + r1 * Math.sin(a0)],
    [cx + r1 * Math.cos(a1), cy + r1 * Math.sin(a1)], [cx + r0 * Math.cos(a1), cy + r0 * Math.sin(a1)],
  ];
}

/** The ring gauge segments of a ring in box `b` (`RING_SEGS`, from the top,
 *  clockwise): each a quad, flat x,y pairs (`ringSegment`). Built once per ring. */
export function ringSegs(b: PartBox): readonly number[][] {
  const out: number[][] = [];
  for (let j = 0; j < RING_SEGS; j++) out.push(ringSegment(b, j).flat());
  return out;
}

const quad = (q: readonly number[]): Pts => [[q[0]!, q[1]!], [q[2]!, q[3]!], [q[4]!, q[5]!], [q[6]!, q[7]!]];

/** A ring gauge filling box `b`: a dark plinth disc, its rim cut into 36
 *  segments from the top, clockwise; while live the first `frac` glow
 *  `color` (a live overlay lights it from the row instead: `frac` 0). */
export function ringGauge(c: StyleCtx, b: PartBox, frac: number, color: number): void {
  const [cx, cy] = boxMid(b), segs = ringSegs(b);
  poly(c, ngon(cx, cy, (b.x1 - b.x0) / 2, segs.length, -Math.PI / 2), SLAB_DARK, 'metal', 6, 2);
  const lit = c.live ? Math.round(frac * segs.length) : 0;
  segs.forEach((q, j) => {
    if (j < lit) glow(c, quad(q), color, 0.85);
    else poly(c, quad(q), GAUGE_SLOT, 'metal', 0.5, 0.5);
  });
}

/** A cooling fan filling box `b`: an octagonal housing, a dark well, six
 *  gunmetal blades round a hub (static: no rig). */
export function partFan(c: StyleCtx, part: PartBox): void {
  const b = partDeckLip(c, part);
  const [cx, cy] = boxMid(b), h = (b.x1 - b.x0) / 2, R = h / Math.cos(Math.PI / 8), r = h / 1.08;
  core(c, ngon(cx, cy, R, 8, Math.PI / 8), SLAB_DARK, 8, 0);
  poly(c, ngon(cx, cy, r * 0.88, 24), SOOT, 'metal', -4, 2);
  for (let j = 0; j < 6; j++) {
    const a = (j * Math.PI) / 3, ca = Math.cos(a), sa = Math.sin(a);
    const blade = ngon(0, 0, 1, 12).map(([x, y]): Pt => {
      const bx = x * r * 0.2, by = y * r * 0.42 - r * 0.45;
      return [cx + bx * ca - by * sa, cy + bx * sa + by * ca];
    });
    poly(c, blade, SLAB_LIGHT, 'metal', 2, 1);
  }
  poly(c, ngon(cx, cy, r * 0.22, 8), SLAB, 'metal', 4, 1.5);
}
