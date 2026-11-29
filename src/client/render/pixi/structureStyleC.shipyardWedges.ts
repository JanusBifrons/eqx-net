/**
 * The Shipyard's two corner wedges (structure shapes, round 9 one-hex
 * design, `span11.json`): the solid parts `structureParts('shipyard')` adds
 * outside today's yard frame, drawn in style C on top of the frame art
 * (`structureStyleC.heavyIndustry.ts`).
 *  - Parts store (game +y, Pixi -y): a rust-plated slab on its deck plate,
 *    four rack rows across it parallel to the yard, a livery stripe along
 *    its inner edge, work lamps at its inner corners.
 *  - Control room (game -y, Pixi +y): a gunmetal slab with a raised console
 *    tier carrying the five bay bars (one per build bay,
 *    `SHIPYARD_BAY_COUNT`), each a gauge column of three glass cells, a
 *    cyan beacon at its tip, the same stripe and corner lamps.
 * Everything is placed from each wedge's own geometry (read from
 * `structureParts`, never a copy of its coordinates). Bake-time only: built
 * into the draw plan once per bake, nothing per frame.
 */
import { SHIPYARD_BAY_COUNT } from '../../../core/articulation/rigs/heavyIndustry.js';
import { getStructureKind } from '../../../shared-types/structureKinds.js';
import {
  LAMP_AMBER, RUST, SLAB, SLAB_DARK, SLAB_LIGHT, STEEL, DECK, centroid, chamferBox, core, glow, lamp, mixColor, partsPx,
  poly, rivets, scalePts, stripe, wornStripe, type Pt, type Pts, type StyleCtx,
} from './structureStyleKit.js';

/** One wedge in Pixi space and the measures its art is placed by. */
export interface ShipyardWedge {
  /** The part's polygon (Pixi, y down). */
  pts: Pts;
  /** Pixi y sign of the side it sits on: -1 the parts store, +1 the control room. */
  side: 1 | -1;
  /** |y| of its inner (yard-side) edge and of its outer tip edge. */
  yIn: number;
  yOut: number;
  /** Half length of its inner edge. */
  xIn: number;
}

/** The parts store's plating: the design's copper rust, toned to the style. */
export const SHIPYARD_STORE_PLATE = mixColor(RUST, 0xb06a44, 0.35);
/** The beacon on the control room's tip. */
export const SHIPYARD_BEACON = 0x6fd3ff;
/** A bay bar's gauge cells: dark glass, lit by the rig's bay-gauge part. */
const CELL_DEAD = 0x142018;
/** Gauge cells per bay bar. */
export const SHIPYARD_BAR_CELLS = 3;

let wedges: readonly ShipyardWedge[] | null = null;

/** The Shipyard's wedges: its solid parts that reach past the catalogue
 *  yard box (the frame's three boxes stay inside it). Built once. */
export function shipyardWedges(): readonly ShipyardWedge[] {
  if (wedges !== null) return wedges;
  const hh = getStructureKind('shipyard').footprint.h / 2;
  const out: ShipyardWedge[] = [];
  for (const pts of partsPx('shipyard')) {
    let yIn = Infinity, yOut = 0, xIn = 0;
    for (const [, y] of pts) { yIn = Math.min(yIn, Math.abs(y)); yOut = Math.max(yOut, Math.abs(y)); }
    if (yOut <= hh) continue;
    for (const [x, y] of pts) if (Math.abs(y) === yIn) xIn = Math.max(xIn, Math.abs(x));
    out.push({ pts, side: centroid(pts)[1] < 0 ? -1 : 1, yIn, yOut, xIn });
  }
  wedges = Object.freeze(out);
  return wedges;
}

/** The five bay bars of the control room `w`: chamfered columns across
 *  its console, bow (+x) to stern, each `[x, y, w, h]` (Pixi). */
export function shipyardBayBars(w: ShipyardWedge): readonly (readonly [number, number, number, number])[] {
  const pitch = w.xIn * 0.225, bw = pitch * 0.72, d = w.yOut - w.yIn;
  const y0 = w.yIn + d * 0.2, y1 = w.yIn + d * 0.73;
  const top = w.side > 0 ? y0 : -y1;
  const bars: [number, number, number, number][] = [];
  for (let i = 0; i < SHIPYARD_BAY_COUNT; i++) {
    const cx = ((SHIPYARD_BAY_COUNT - 1) / 2 - i) * pitch;
    bars.push([cx - bw / 2, top, bw, y1 - y0]);
  }
  return bars;
}

/** A point `t` of the way from the wedge's inner edge to its tip, on its axis. */
function depth(w: ShipyardWedge, t: number): number {
  return w.side * (w.yIn + (w.yOut - w.yIn) * t);
}

/** Shared by both wedges: deck plate, the base slab, rivets and stripe
 *  along the inner edge, amber work lamps at the inner corners. */
function wedgeShell(c: StyleCtx, w: ShipyardWedge, plate: number, salt: number): Pts {
  const [cx] = centroid(w.pts);
  poly(c, w.pts, DECK, 'metal', 4, 3, { seams: 32, seamAngle: Math.PI / 2 });
  // Scaled about a point just inside the inner edge, so the slab sits close
  // against the yard (a poly must stay inside the part, so not flush).
  const slab = core(c, scalePts(w.pts, 0.96, 0.92, cx, w.side * (w.yIn + 30)), plate, 18, 0);
  const yr = w.side * (w.yIn + 10);
  rivets(c, [-w.xIn + 30, yr], [w.xIn - 30, yr], 18);
  wornStripe(c, slab, Math.PI / 2, depth(w, 0.17), 10, salt);
  for (const s of [-1, 1]) lamp(c, s * (w.xIn - 34), depth(w, 0.12), 3.5, LAMP_AMBER);
  return slab;
}

/** The parts store: four rack rows (steel shelving with dark bins). */
function partsStore(c: StyleCtx, w: ShipyardWedge): void {
  const slab = wedgeShell(c, w, SHIPYARD_STORE_PLATE, 81);
  for (let k = 0; k < 4; k++) {
    const y = depth(w, 0.24 + k * 0.17);
    const rack = stripe(slab, Math.PI / 2, y, 12);
    if (rack.length < 3) continue;
    const r = scalePts(rack, 0.92, 1, 0, y);
    poly(c, r, STEEL, 'metal', 10, 2, { seams: 22, seamAngle: 0 });
    poly(c, stripe(r, Math.PI / 2, y, 4), SLAB_DARK, 'metal', 2, 1);
  }
}

/** The control room: a raised console tier with the bay bars on it and the
 *  beacon at the tip. */
function controlRoom(c: StyleCtx, w: ShipyardWedge): void {
  wedgeShell(c, w, SLAB, 83);
  const bars = shipyardBayBars(w);
  const first = bars[0]!, last = bars[bars.length - 1]!;
  const pad = 16;
  const tier = chamferBox(last[0] - pad, first[1] - pad, first[0] + first[2] - last[0] + 2 * pad, first[3] + 2 * pad, 10);
  core(c, tier, SLAB_LIGHT, 8, Math.PI / 2);
  // Dark glass: the rig's bay-gauge part lights the cells from the row
  // (structureStyleC.shipyardGauges.ts).
  const cell = CELL_DEAD;
  for (const [x, y, bw, bh] of bars) {
    poly(c, chamferBox(x, y, bw, bh, bw * 0.28), SLAB_DARK, 'metal', 10, 2);
    const gw = bw * 0.5, gx = x + (bw - gw) / 2, gh = (bh - 16) / SHIPYARD_BAR_CELLS;
    for (let j = 0; j < SHIPYARD_BAR_CELLS; j++) glow(c, chamferBox(gx, y + 8 + j * gh + 2, gw, gh - 4, 2), cell, 0.85);
  }
  const tip: Pt = [0, depth(w, 0.9)];
  poly(c, chamferBox(tip[0] - 14, tip[1] - 10, 28, 20, 6), SLAB_DARK, 'metal', 6, 1.5);
  lamp(c, tip[0], tip[1], 6, SHIPYARD_BEACON);
}

/** Draw both wedges into the Shipyard's plan (after its frame art). */
export function drawShipyardWedges(c: StyleCtx): void {
  for (const w of shipyardWedges()) {
    if (w.side < 0) partsStore(c, w);
    else controlRoom(c, w);
  }
}
