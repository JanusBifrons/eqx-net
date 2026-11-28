/**
 * Machined part vocabulary for option-B parts (structure shapes): the small
 * shared pieces a family's parts drawer (`PartsDrawer`, structurePartsArt.ts)
 * builds a part from inside its own box (`partBoxesPx`). Gunmetal slabs with
 * a stepped roof tier, soot slats, conduits to the core, lamps that sit on the
 * part, and the status-overlay wrapper that keeps a kind's live overlay on its
 * scaled core art. Build time only (bake / module load); nothing per frame.
 */
import type { GraphicsContext } from 'pixi.js';
import {
  SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, LAMP_AMBER, chamferBox, core, glow, ngon, poly, strip, type Pt, type Pts, type StyleCtx,
} from './structureStyleKit.js';
import { partBoxesPx, structureArtCoreScale, type PartBox } from './structurePartsArt.js';
import { STRUCTURE_B_SHAPES_LIVE } from '../../../shared-types/structureKinds/outline.js';
import type { StructureRenderState } from '../../../core/contracts/IRenderer.js';
import type { BodyStatusHook } from './structureSocketNubs.js';
import type { StructureKindId } from '../../../shared-types/structureKinds.js';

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

/** A kind's live body-status overlay drawn on its core art: scaled by the
 *  kind's core scale (`structureArtCoreScale`) about the centre, the same
 *  scale `withCoreParts` gives the baked core. Built once at module load. */
export function coreScaledStatus(kind: StructureKindId, hook: BodyStatusHook): BodyStatusHook {
  const s = structureArtCoreScale(kind);
  if (s === 1) return hook;
  return {
    code: hook.code,
    draw: (g: GraphicsContext, code: number, k: StructureKindId) => {
      g.save().scale(s, s);
      hook.draw(g, code, k);
      g.restore();
    },
  };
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

/** The ring gauge segments of a ring in box `b` (36, from the top,
 *  clockwise): each a quad, flat x,y pairs. Built once per ring. */
export function ringSegs(b: PartBox): readonly number[][] {
  const [cx, cy] = boxMid(b), ro = (b.x1 - b.x0) / 2, ri = ro * 0.82, n = 36, da = (2 * Math.PI) / n, gap = da * 0.12;
  const out: number[][] = [];
  for (let j = 0; j < n; j++) {
    const a0 = -Math.PI / 2 + j * da + gap, a1 = a0 + da - 2 * gap, r0 = ri + 3, r1 = ro - 4;
    out.push([cx + r0 * Math.cos(a0), cy + r0 * Math.sin(a0), cx + r1 * Math.cos(a0), cy + r1 * Math.sin(a0),
      cx + r1 * Math.cos(a1), cy + r1 * Math.sin(a1), cx + r0 * Math.cos(a1), cy + r0 * Math.sin(a1)]);
  }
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

// ── Live part gauges (the socket-nub status layer) ─────────────────────────

/** How many steps a live part gauge shows (the status code's resolution). */
export const PART_GAUGE_LEVELS = 8;

/** A gauge on part `part` that the live overlay lights: a segmented bar
 *  (`gaugeLayout`), a ring (`ringSegs`) or a dial needle. */
export interface PartGaugeSpec { readonly part: number; readonly shape: 'bar' | 'ring' | 'dial'; readonly color: number }

const _gfill = { color: 0, alpha: 0 };

function litPartGauge(g: GraphicsContext, b: PartBox, spec: PartGaugeSpec, f: number): void {
  _gfill.color = spec.color; _gfill.alpha = 0.9;
  if (spec.shape === 'bar') {
    const L = gaugeLayout(b), lit = f > 0 ? Math.max(1, Math.round(f * L.n)) : 0;
    for (let j = 0; j < lit; j++) { g.rect(L.segs[4 * j]!, L.segs[4 * j + 1]!, L.segs[4 * j + 2]!, L.segs[4 * j + 3]!); g.fill(_gfill); }
  } else if (spec.shape === 'ring') {
    const segs = ringSegs(b), lit = f > 0 ? Math.max(1, Math.round(f * segs.length)) : 0;
    for (let j = 0; j < lit; j++) { g.poly(segs[j] as number[]); g.fill(_gfill); }
  } else {
    // The dial's needle sweeps 270° clockwise from lower left.
    const [cx, cy] = boxMid(b), r = boxShort(b) * 0.36, a = (3 * Math.PI) / 4 + f * 1.5 * Math.PI;
    const ux = Math.cos(a), uy = Math.sin(a), w = 3;
    g.poly([cx - uy * w, cy + ux * w, cx + ux * r - uy * w, cy + uy * r + ux * w, cx + ux * r + uy * w, cy + uy * r - ux * w, cx + uy * w, cy - ux * w]);
    g.fill(_gfill);
  }
}

/**
 * A kind's live status with its part gauges: the base hook (if any, e.g. a
 * work glow from `coreScaledStatus`) plus gauges on its parts lit from the
 * row by `read` (0..1, real data: plan v4 #7) in `PART_GAUGE_LEVELS` steps.
 * Code = base code × (levels + 1) + level; the gauges sit on the parts, so
 * they draw unscaled. While the kind's B parts are not live: the base hook.
 * Built once at module load; `code` allocates nothing.
 */
export function withPartGauges(
  kind: StructureKindId, base: BodyStatusHook | undefined,
  read: (st: StructureRenderState) => number, specs: readonly PartGaugeSpec[],
): BodyStatusHook | undefined {
  if (!STRUCTURE_B_SHAPES_LIVE.has(kind)) return base;
  const Q = PART_GAUGE_LEVELS;
  return {
    code: (k, st, tick, id) => {
      const b = base === undefined ? 0 : base.code(k, st, tick, id);
      const v = st === undefined || !st.built ? 0 : read(st);
      return b * (Q + 1) + (v > 0 ? Math.min(Q, Math.max(1, Math.round(v * Q))) : 0);
    },
    draw: (g, code, k) => {
      const b = Math.floor(code / (Q + 1)), level = code % (Q + 1);
      if (b !== 0 && base !== undefined) base.draw(g, b, k);
      if (level === 0) return;
      const boxes = partBoxesPx(kind);
      for (const s of specs) if (boxes[s.part] !== undefined) litPartGauge(g, boxes[s.part]!, s, level / Q);
    },
  };
}
