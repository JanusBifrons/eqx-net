/**
 * Structure-shapes option B in the art: a kind whose B parts are live
 * (`STRUCTURE_B_SHAPES_LIVE`, `structureParts`) draws its old core art scaled
 * by `coreScale` onto the core part, and its extra parts around it, in a draw
 * plan as big as its live footprint (`structureFootprintHalf`). A family file
 * wraps its core drawer with `withCoreParts`; `structureVisuals.ts` sizes the
 * plan from `partsArtFootprint`; the rig view and the body-status overlays
 * scale by `structureArtCoreScale`, so the fans, panels and lit cells stay on
 * the scaled core. Part geometry is always read from `structureParts`, never
 * copied. Build time only (sprite create / bake); nothing here runs per frame.
 */
import { getStructureKind, isStructureKindId, structureFootprintHalf, structureParts, type StructureKindId } from '../../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES, STRUCTURE_B_SHAPES_LIVE } from '../../../shared-types/structureKinds/outline.js';
import { scalePts, type Pts, type StyleCtx, type StyleDrawer } from './structureStyleKit.js';
import { craneBayFor } from '../../../core/articulation/craneRig.js';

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
 * lamps, livery slots and bands alike), then `drawParts` adds the parts.
 * `drawUnder` (optional) draws parts BELOW the core art first (the freight
 * dock's plinth and tubs). While not live it is the core drawer, unchanged.
 */
export function withCoreParts(kind: StructureKindId, drawCore: StyleDrawer, drawParts: PartsDrawer, drawUnder?: PartsDrawer): StyleDrawer {
  const drawer: StyleDrawer = (c) => {
    if (!STRUCTURE_B_SHAPES_LIVE.has(kind)) { drawCore(c); return; }
    if (drawUnder !== undefined) drawUnder({ ...c, frame: footprintFramePx(kind) }, partBoxesPx(kind));
    const s = structureArtCoreScale(kind);
    const fp = getStructureKind(kind).footprint;
    const p0 = c.polys.length, s0 = c.sigils.length, b0 = c.bands.length;
    const lit = c.lit;
    drawCore({ ...c, W: fp.w, H: fp.h, lit: (x, y, r, col) => lit(x * s, y * s, r * s, col) });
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
