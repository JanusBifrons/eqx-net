/**
 * Structure shapes A-freight: the freight dock's option-B body art (style C),
 * drawn only while the dock's B shape is live (`isBShapeLive`; until then
 * `dock` draws today's art). Every part comes from the parts data
 * (`bShapeArt`, structureBShapeArt.ts), never a hard-coded coordinate:
 *  - the island: today's dock drawer, run at full size then scaled by the
 *    data's `coreScale` (so it sits exactly on the core part);
 *  - a dark plinth deck under the island and the tubs (their bbox);
 *  - the storage tubs: octagon tanks with a gauge-ring track (the ring box);
 *  - the two crane bases: raised slew-seat blocks centred on the crane pivots,
 *    hazard flanks, a bolt ring, corner lamps and an owner livery band.
 * The moving crane arms are the rig's; the keep-clear apron and its approach
 * lights are floor paint (`structureDeckZones.ts`), under parked hulls.
 */
import { getStructureKind, isStructureKindId } from '../../../shared-types/structureKinds/lookup.js';
import { bShapeArt, type BCraneBase, type BTub } from './structureBShapeArt.js';
import {
  CONTAINERS, HAZARD, LAMP_AMBER, RIVET, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, STEEL,
  chamferBox, core, mixColor, ngon, poly, stripe, type Pt, type Pts, type StyleCtx, type StyleDrawer,
} from './structureStyleKit.js';

/** Gauge ring track: inner / outer radius as a fraction of the ring box. */
export const RING_IN = 0.8;
export const RING_OUT = 0.95;
/** Gauge ring segments (gaps between them read as the scale). */
export const RING_SEGS = 24;

const scale = (pts: Pts, k: number): Pt[] => pts.map(([x, y]) => [x * k, y * k] as const);

/** Today's dock drawn at full size into its own plan, then scaled into `c`. */
function island(c: StyleCtx, today: StyleDrawer, k: number): void {
  if (!isStructureKindId(c.kindId)) return;
  const fp = getStructureKind(c.kindId).footprint;
  const sub: StyleCtx = {
    kindId: c.kindId, styleId: c.styleId, W: fp.w, H: fp.h, accent: c.accent, seed: c.seed, live: c.live,
    livery: c.livery, polys: [], sigils: [], bands: [],
    lit: (x, y, r, col) => c.lit(x * k, y * k, r * k, col),
  };
  today(sub);
  for (const p of sub.polys) {
    c.polys.push({
      ...p, pts: scale(p.pts, k), bevel: p.bevel * k,
      ...(p.roof ? { roof: [p.roof[0], p.roof[1] * k] as const } : {}),
      ...(p.seams !== undefined ? { seams: p.seams * k } : {}),
    });
  }
  for (const s of sub.sigils) c.sigils.push({ ...s, x: s.x * k, y: s.y * k, r: s.r * k });
  for (const b of sub.bands) c.bands.push({ x: b.x * k, y: b.y * k, w: b.w * k, h: b.h * k, ...(b.pts ? { pts: scale(b.pts, k) } : {}) });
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

/** The B dock: plinth, tubs, island, crane bases (bottom to top). `today`
 *  is today's dock drawer (the island). */
export function dockB(c: StyleCtx, today: StyleDrawer): void {
  const art = bShapeArt(c.kindId);
  if (art === null) { today(c); return; }
  const hw = art.footprint.w / 2, hh = art.footprint.h / 2;
  // The art frame is the parts' footprint box (the parts leave the outline).
  const b: StyleCtx = { ...c, frame: [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] };
  // Plinth: the bbox of the island and every tub ring.
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of art.core) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  for (const t of art.tubs) {
    x0 = Math.min(x0, t.x - t.ringR); x1 = Math.max(x1, t.x + t.ringR);
    y0 = Math.min(y0, t.y - t.ringR); y1 = Math.max(y1, t.y + t.ringR);
  }
  poly(b, chamferBox(x0, y0, x1 - x0, y1 - y0, Math.min(x1 - x0, y1 - y0) * 0.16), SLAB_DARK, 'metal', 4, 3, { seams: 32, seamAngle: Math.PI / 2 });
  for (const o of art.other) core(b, o, SLAB, 18);
  art.tubs.forEach((t, i) => tub(b, t, i));
  island(b, today, art.coreScale);
  for (const cb of art.craneBases) craneBase(b, cb);
}
