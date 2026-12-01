/**
 * Structure shapes A-freight: the freight dock's option-B parts art (style C),
 * drawn through the one parts seam (`withCoreParts`, structurePartsArt.ts):
 * the seam draws today's dock scaled by `coreScale` onto the core part (the
 * island); these drawers add the rest from the part boxes it hands over
 * (`partBoxesPx`, read from `structureParts`), never a hard-coded spot:
 *  - under the island (`dockUnder`): a dark plinth deck (the bbox of the
 *    island and the tubs) and the storage tubs: octagon tanks with a
 *    gauge-ring track (a tub is a concentric pair: tank box + ring box);
 *  - over it (`dockOver`): a crane base on each crane pivot
 *    (`structureBCranes`; freight dock D1: one, on the island's centre), a
 *    raised slew-seat block with hazard flanks, a bolt ring, corner lamps
 *    and an owner livery band.
 * Freight dock D6, the Freight Terminal (`terminalUnder`): the same tubs
 * and crane bases on a flat-top hex hub plinth (its one non-box part).
 * The moving crane arms are the rig's; the keep-clear apron and its approach
 * lights are floor paint (`structureDeckZones.ts`), under parked hulls.
 */
import { structureBCranes } from '../../../shared-types/structureKinds/outline.js';
import { TERMINAL_HUB } from '../../../shared-types/structureKinds/freightTerminal.js';
import type { PartBox } from './structurePartsArt.js';
import {
  CONTAINERS, HAZARD, LAMP_AMBER, RIVET, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, STEEL,
  chamferBox, core, mixColor, ngon, poly, stripe, type Pt, type StyleCtx,
} from './structureStyleKit.js';

/** Gauge ring track: inner / outer radius as a fraction of the ring box. */
export const RING_IN = 0.8;
export const RING_OUT = 0.95;
/** Gauge ring segments (gaps between them read as the scale). */
export const RING_SEGS = 24;

/** A storage tub: its centre, tank radius and gauge-ring radius (pixi). */
export interface BTub { x: number; y: number; r: number; ringR: number }
/** A crane base box (pixi), centred on its crane pivot. */
export interface BCraneBase { x: number; y: number; hw: number; hh: number }
/** The dock's extra parts sorted by role. */
export interface DockParts { tubs: BTub[]; craneBases: BCraneBase[]; other: PartBox[] }

const EPS = 1;
/** Half size of a crane base on a pivot with no part box of its own (the
 *  centre arm stands on the island): the old side bases' size. */
export const CRANE_SEAT_HALF = 48;

/** Sort the part boxes (`boxes[0]` = the core) into tubs, crane bases and
 *  anything else. Build time only. */
export function dockPartsOf(kindId: string, boxes: readonly PartBox[]): DockParts {
  const pivots = structureBCranes(kindId).map((p) => [p.x, -p.y] as const);
  const cen = boxes.slice(1).map((b) => ({ b, x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, hw: (b.x1 - b.x0) / 2, hh: (b.y1 - b.y0) / 2 }));
  const craneBases: BCraneBase[] = [];
  const rest: typeof cen = [];
  for (const q of cen) {
    if (pivots.some(([px, py]) => Math.abs(px - q.x) < EPS && Math.abs(py - q.y) < EPS)) craneBases.push({ x: q.x, y: q.y, hw: q.hw, hh: q.hh });
    else rest.push(q);
  }
  // A pivot with no base box of its own (the centre arm on the island) gets a
  // seat of the standard size.
  for (const [px, py] of pivots) {
    if (!craneBases.some((b) => Math.abs(b.x - px) < EPS && Math.abs(b.y - py) < EPS)) craneBases.push({ x: px, y: py, hw: CRANE_SEAT_HALF, hh: CRANE_SEAT_HALF });
  }
  const tubs: BTub[] = [];
  const used = new Set<number>();
  for (let i = 0; i < rest.length; i++) {
    if (used.has(i)) continue;
    for (let j = i + 1; j < rest.length; j++) {
      if (used.has(j)) continue;
      const a = rest[i]!, b = rest[j]!;
      if (Math.abs(a.x - b.x) >= EPS || Math.abs(a.y - b.y) >= EPS) continue;
      const [inner, outer] = a.hw < b.hw ? [a, b] : [b, a];
      tubs.push({ x: inner.x, y: inner.y, r: Math.min(inner.hw, inner.hh), ringR: Math.min(outer.hw, outer.hh) });
      used.add(i); used.add(j);
      break;
    }
  }
  return { tubs, craneBases, other: rest.filter((_, i) => !used.has(i)).map((q) => q.b) };
}

/** One ring-track segment (a quad between two radii). */
function ringSeg(x: number, y: number, r0: number, r1: number, a0: number, a1: number): Pt[] {
  return [
    [x + r0 * Math.cos(a0), y + r0 * Math.sin(a0)], [x + r1 * Math.cos(a0), y + r1 * Math.sin(a0)],
    [x + r1 * Math.cos(a1), y + r1 * Math.sin(a1)], [x + r0 * Math.cos(a1), y + r0 * Math.sin(a1)],
  ];
}

function tub(c: StyleCtx, t: BTub, i: number): void {
  const { x, y, r, ringR } = t;
  // Gauge ring track: dark segments with a fine gap, every sixth a hazard tick.
  const step = (Math.PI * 2) / RING_SEGS, gap = step * 0.12;
  for (let s = 0; s < RING_SEGS; s++) {
    const a0 = -Math.PI / 2 + s * step + gap, a1 = a0 + step - 2 * gap;
    poly(c, ringSeg(x, y, ringR * RING_IN, ringR * RING_OUT, a0, a1), s % 6 === 0 ? HAZARD : SLAB_DARK, s % 6 === 0 ? 'paint' : 'metal', 3, 1);
  }
  // The tank: soot shadow, frame octagon, steel band, painted cap, a seam.
  const rot = Math.PI / 8;
  poly(c, ngon(x + r * 0.08, y + r * 0.08, r, 8, rot), SOOT, 'mark', 0.4, 1, { alpha: 0.85 });
  poly(c, ngon(x, y, r, 8, rot), SLAB_DARK, 'metal', 26, 4);
  poly(c, ngon(x, y, r * 0.78, 8, rot), STEEL, 'metal', 4, 2);
  poly(c, ngon(x, y, r * 0.5, 8, rot), CONTAINERS[(c.seed + i) % CONTAINERS.length]!, 'paint', 6, 2, { roof: [2, r * 0.12] });
  poly(c, [[x - r * 0.7, y - 1.5], [x + r * 0.7, y - 1.5], [x + r * 0.7, y + 1.5], [x - r * 0.7, y + 1.5]], mixColor(SLAB_DARK, 0, 0.4), 'mark', 0.2, 0.5);
  c.lit(x, y - ringR * (RING_IN + RING_OUT) / 2, 3.5, LAMP_AMBER);
}

function craneBase(c: StyleCtx, b: BCraneBase): void {
  const { x, y, hw, hh } = b;
  const side = Math.sign(x) || 1;
  const cut = Math.min(hw, hh) * 0.22;
  poly(c, chamferBox(x - hw + 6, y - hh + 8, 2 * hw - 6, 2 * hh - 8, cut), SOOT, 'mark', 0.4, 1, { alpha: 0.85 });
  const base = core(c, chamferBox(x - hw, y - hh, 2 * hw, 2 * hh, cut), SLAB_LIGHT, 40, Math.PI / 2);
  // Hazard flanks across the top and bottom faces.
  for (const s of [-1, 1]) poly(c, stripe(base, Math.PI / 2, y + s * (hh - 9), 8), HAZARD, 'hazard', 1, 0.6);
  // Owner livery: a band down the outer face.
  if (c.livery) c.bands.push({ x: x + side * (hw - 14) - 4, y: y - hh * 0.6, w: 8, h: hh * 1.2, pts: chamferBox(x + side * (hw - 14) - 4, y - hh * 0.6, 8, hh * 1.2, 2) });
  // Slew seat: a dark ring plate, a lighter turntable, a bolt ring.
  const rs = Math.min(hw, hh) * 0.62;
  poly(c, ngon(x, y, rs, 16), 0x2c3035, 'metal', 4, 2);
  poly(c, ngon(x, y, rs * 0.74, 16), mixColor(SLAB_LIGHT, 0xffffff, 0.08), 'metal', 3, 1.5);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    poly(c, ngon(x + Math.cos(a) * rs * 0.87, y + Math.sin(a) * rs * 0.87, 1.8, 6), RIVET, 'metal', 1, 0.6);
  }
  for (const [ex, ey] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) c.lit(x + ex * (hw - 8), y + ey * (hh - 8), 3, LAMP_AMBER);
}

/** Under the island: the plinth, any plain part box, the tubs. */
export function dockUnder(c: StyleCtx, boxes: readonly PartBox[]): void {
  const parts = dockPartsOf(c.kindId, boxes);
  const isl = boxes[0]!;
  let x0 = isl.x0, x1 = isl.x1, y0 = isl.y0, y1 = isl.y1;
  for (const t of parts.tubs) {
    x0 = Math.min(x0, t.x - t.ringR); x1 = Math.max(x1, t.x + t.ringR);
    y0 = Math.min(y0, t.y - t.ringR); y1 = Math.max(y1, t.y + t.ringR);
  }
  poly(c, chamferBox(x0, y0, x1 - x0, y1 - y0, Math.min(x1 - x0, y1 - y0) * 0.16), SLAB_DARK, 'metal', 4, 3, { seams: 32, seamAngle: Math.PI / 2 });
  for (const o of parts.other) core(c, [[o.x0, o.y0], [o.x1, o.y0], [o.x1, o.y1], [o.x0, o.y1]], SLAB, 18);
  parts.tubs.forEach((t, i) => tub(c, t, i));
}

/** Over the island: the crane bases. */
export function dockOver(c: StyleCtx, boxes: readonly PartBox[]): void {
  for (const cb of dockPartsOf(c.kindId, boxes).craneBases) craneBase(c, cb);
}

/** Freight dock D6 — under the Freight Terminal's house: the hex hub plinth
 *  (`TERMINAL_HUB`, its solid part, drawn as the hex rather than its box),
 *  a hazard rim inside its edge, then the tubs. */
export function terminalUnder(c: StyleCtx, boxes: readonly PartBox[]): void {
  const parts = dockPartsOf(c.kindId, boxes);
  const hub: Pt[] = TERMINAL_HUB.map(([x, y]) => [x, y]);
  poly(c, hub.map(([x, y]) => [x + 10, y + 12] as Pt), SOOT, 'mark', 0.4, 1, { alpha: 0.85 });
  poly(c, hub, SLAB_DARK, 'metal', 6, 4, { seams: 40, seamAngle: Math.PI / 2 });
  poly(c, hub.map(([x, y]) => [x * 0.93, y * 0.93] as Pt), HAZARD, 'hazard', 1, 0.6);
  poly(c, hub.map(([x, y]) => [x * 0.9, y * 0.9] as Pt), SLAB, 'metal', 4, 3, { seams: 36, seamAngle: Math.PI / 2 });
  parts.tubs.forEach((t, i) => tub(c, t, i));
}
