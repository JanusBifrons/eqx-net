/**
 * Structure-shapes option B in the art: a kind whose B parts are live
 * (`STRUCTURE_B_SHAPES_LIVE`, `structureParts`) draws its old core art scaled
 * by `coreScale` onto the core part, and its extra parts around it, in a draw
 * plan as big as its live footprint (`structureFootprintHalf`). This is the
 * ONE parts seam: a family file wraps its core drawer with `withCoreParts`
 * (box parts: `PartsDrawer` over `partBoxesPx`; polygon parts and zones:
 * `polyParts`, structurePartsKit.ts); a kind whose style has no drawer keeps
 * the rect plan as its core and goes through the same seam
 * (`withRectCoreParts`). `structureVisuals.ts` sizes the plan from
 * `partsArtFootprint`; the rig view and the body-status overlays scale by
 * `structureArtCoreScale`, so the fans, panels and lit cells stay on the
 * scaled core. Part geometry is always read from `structureParts`, never
 * copied. Build time only (sprite create / bake); nothing here runs per frame.
 */
import { getStructureKind, isStructureKindId, structureFootprintHalf, structureParts, type StructureKindId } from '../../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES, STRUCTURE_B_SHAPES_LIVE } from '../../../shared-types/structureKinds/outline.js';
import { craneBayFor } from '../../../core/articulation/craneRig.js';
import { artFramePx, scalePts, type PolyOp, type Pts, type StyleCtx, type StyleDrawer } from './structureStyleKit.js';
import type { StructureVisual, StructureVisualOpts } from './structureVisuals.js';
import { HEAVY_PARTS } from './structurePartsArt.heavy.js';

/** Bump with any change to the polygon parts art (`HEAVY_PARTS`): it joins
 *  the bake key of every kind drawn by it (`structureStyleVersion`). b2: the
 *  core art is scaled by `coreScale` through the seam. b3: the miner and
 *  reclaimer at 0.89. b4: redrawn to the fp11 designs (the big three at
 *  0.96, their stubs, gauges and output bay). b5: each housing stands on a
 *  deck lip, its raised art stepped in (studs on the part faces). */
export const PARTS_ART_VERSION = 'b5';

/** True when `kindId` is a live B kind with polygon parts art. */
export function hasPartsArt(kindId: string): kindId is StructureKindId {
  return isStructureKindId(kindId) && STRUCTURE_B_SHAPES_LIVE.has(kindId) && HEAVY_PARTS[kindId] !== undefined;
}

/** The polygon parts art's bake-key version for a kind ('' when none). */
export function structurePartsArtVersion(kindId: string): string {
  return hasPartsArt(kindId) ? PARTS_ART_VERSION : '';
}

/** A part's bounds in the kind's Pixi frame (y down), x0 < x1, y0 < y1. */
export interface PartBox { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }

/** The core art's scale on a live B-shape kind (its `coreScale`), else 1. */
export function structureArtCoreScale(kindId: string | null | undefined): number {
  if (kindId == null || !isStructureKindId(kindId) || !STRUCTURE_B_SHAPES_LIVE.has(kindId)) return 1;
  return STRUCTURE_B_SHAPES[kindId]?.coreScale ?? 1;
}

/** The scale a kind's rig view draws at. A rig authored on the core art (the
 *  power fans, panels, lit cells) scales with it (`structureArtCoreScale`);
 *  a crane bay's rig (structure shapes S8b: the freight dock's two arms) is
 *  authored in the parts frame, true units, the server's reach and grip
 *  frame, so it draws at 1. */
export function structureRigScale(kindId: string | null | undefined): number {
  return kindId != null && craneBayFor(kindId) !== null ? 1 : structureArtCoreScale(kindId);
}

const BOXES = new Map<StructureKindId, readonly PartBox[]>();

/** Every part's bounds (index 0 = the core), in the Pixi frame: the y-flip
 *  of `structureParts`. Built once per kind, shared (do not mutate). */
export function partBoxesPx(kindId: StructureKindId): readonly PartBox[] {
  let out = BOXES.get(kindId);
  if (out === undefined) {
    out = Object.freeze(structureParts(kindId).map((part) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of part) {
        x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, -p.y); y1 = Math.max(y1, -p.y);
      }
      return Object.freeze({ x0, y0, x1, y1 });
    }));
    BOXES.set(kindId, out);
  }
  return out;
}

/** A part box as a closed rectangle polygon (Pixi frame). */
export function boxPts(b: PartBox): Pts {
  return [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];
}

/** The live footprint box (`structureFootprintHalf`) as a polygon: the
 *  frame the parts and their connectors are fitted to. */
export function footprintFramePx(kindId: string): Pts {
  const { hw, hh } = structureFootprintHalf(kindId);
  const m = 0.5; // half a unit over: parts may run to the footprint edge (fits() is strict there)
  return [[-hw - m, -hh - m], [hw + m, -hh - m], [hw + m, hh + m], [-hw - m, hh + m]];
}

/** Draws a kind's extra parts (`boxes[0]` is the core, the rest in
 *  `structureParts` order) into `c`, whose `frame` is the footprint box. */
export type PartsDrawer = (c: StyleCtx, boxes: readonly PartBox[]) => void;

const PARTS_DRAWERS = new WeakSet<StyleDrawer>();

/**
 * Wrap a kind's core drawer: while the kind's B parts are live, the core art
 * is drawn at the catalogue footprint and scaled by `coreScale` (polygons,
 * rects, lamps, livery slots and bands alike), then `drawParts` adds the
 * parts. `drawUnder` (optional) draws first, under the core, on the plain
 * ctx with the part boxes (the Solar's spine and arms; the freight dock's
 * plinth and tubs, which fit their own frame); the core is fitted to its
 * catalogue art frame. While not live it is the core drawer, unchanged.
 */
export function withCoreParts(kind: StructureKindId, drawCore: StyleDrawer, drawParts: PartsDrawer, drawUnder?: PartsDrawer): StyleDrawer {
  const drawer: StyleDrawer = (c) => {
    if (!STRUCTURE_B_SHAPES_LIVE.has(kind)) { drawCore(c); return; }
    const s = structureArtCoreScale(kind);
    const fp = getStructureKind(kind).footprint;
    drawUnder?.(c, partBoxesPx(kind));
    const p0 = c.polys.length, s0 = c.sigils.length, b0 = c.bands.length, r0 = c.rects?.length ?? 0;
    const lit = c.lit;
    // The core fits its own art frame (never a part's: it is scaled after).
    drawCore({ ...c, W: fp.w, H: fp.h, frame: artFramePx(kind, c.styleId), lit: (x, y, r, col) => lit(x * s, y * s, r * s, col) });
    for (let i = p0; i < c.polys.length; i++) {
      const p = c.polys[i]!;
      p.pts = scalePts(p.pts, s);
      p.bevel *= s;
      if (p.roof) p.roof = [p.roof[0], p.roof[1] * s];
      if (p.seams !== undefined) p.seams *= s;
    }
    for (let i = s0; i < c.sigils.length; i++) {
      const g = c.sigils[i]!;
      g.x *= s; g.y *= s; g.r *= s;
    }
    for (let i = b0; i < c.bands.length; i++) {
      const b = c.bands[i]!;
      b.x *= s; b.y *= s; b.w *= s; b.h *= s;
      if (b.pts) b.pts = scalePts(b.pts, s);
    }
    if (c.rects) {
      for (let i = r0; i < c.rects.length; i++) {
        const r = c.rects[i]!;
        r.x *= s; r.y *= s; r.w *= s; r.h *= s;
      }
    }
    drawParts({ ...c, frame: footprintFramePx(kind) }, partBoxesPx(kind));
  };
  PARTS_DRAWERS.add(drawer);
  return drawer;
}

/** The footprint a kind's draw plan (and so its bake) covers with style
 *  drawer `drawer`: the live B footprint when that drawer draws the parts,
 *  else the catalogue footprint. */
export function partsArtFootprint(kindId: StructureKindId, drawer: StyleDrawer | undefined): { w: number; h: number } {
  if (drawer === undefined || !PARTS_DRAWERS.has(drawer) || !STRUCTURE_B_SHAPES_LIVE.has(kindId)) return getStructureKind(kindId).footprint;
  const { hw, hh } = structureFootprintHalf(kindId);
  return { w: 2 * hw, h: 2 * hh };
}

/**
 * The rect plan (a styled `?restyle=` plan for a kind its style has no
 * drawer for) through the same seam: when the kind is a live B kind with
 * parts art, today's rects, lamps and livery become the core (scaled by
 * `coreScale` in `withCoreParts`) and its parts are drawn round them; the
 * footprint grows to the parts' box. Anything else: the plan unchanged.
 */
export function withRectCoreParts(kindId: string, opts: StructureVisualOpts, plan: StructureVisual): StructureVisual {
  if (!opts.style || opts.style === 'current' || !hasPartsArt(kindId)) return plan;
  const parts = HEAVY_PARTS[kindId]!;
  const rects = plan.rects.splice(0), lights = plan.lights.splice(0);
  const sigils = plan.sigils?.splice(0) ?? [], bands = plan.bands?.splice(0) ?? [];
  const polys: PolyOp[] = [];
  const outSigils = plan.sigils ?? [], outBands = plan.bands ?? [];
  const core: StyleDrawer = (c) => {
    c.rects!.push(...rects);
    for (const l of lights) c.lit(l.x, l.y, l.r, l.color);
    c.sigils.push(...sigils);
    c.bands.push(...bands);
  };
  const live = opts.powered !== false;
  withCoreParts(kindId, core, (c) => parts(c))({
    kindId, styleId: opts.style, W: plan.footprint.w, H: plan.footprint.h, accent: opts.accent, seed: opts.seed ?? 1,
    live, livery: opts.livery === true, polys, sigils: outSigils, bands: outBands, rects: plan.rects,
    lit: (x, y, r, color) => { if (live) plan.lights.push({ x, y, r, color }); },
  });
  if (opts.built === false) for (const p of polys) p.alpha = (p.alpha ?? 1) * 0.45;
  const { hw, hh } = structureFootprintHalf(kindId);
  plan.footprint = { w: Math.max(plan.footprint.w, 2 * hw), h: Math.max(plan.footprint.h, 2 * hh) };
  plan.polys = polys;
  return plan;
}
