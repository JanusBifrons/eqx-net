/**
 * Style C light production, option-B parts (structure shapes A-storage1):
 * the parts a live gas collector, smelter, refinery and silicon works gain
 * around their core art (`withCoreParts`, structurePartsArt.ts). Every part
 * is drawn inside its own box from `structureParts` (`partBoxesPx`), in
 * `structureParts` order, never a copy of the coordinates. Design:
 * diag/structure-shapes option B, in the machined vocabulary of the core art
 * (structurePartsKit.ts). Work-glow glass on the parts bakes dark
 * (`SLIT_DEAD`), as the family's own: the core's live overlay is the only
 * thing that lights while it works.
 *  - gas collector: a ring of eight compressor pods, teal-capped with a dark
 *    intake, the four on the axes piped to the core.
 *  - smelter: two furnace wings (heat fins, a dark furnace mouth) and an ore
 *    hopper with a grate.
 *  - refinery: a ladder-rung distillation column with a red beacon, two
 *    stepped blue storage tanks joined by a pipe, each cap ringed by a blue
 *    gauge the live overlay lights with the cycle (`REFINERY_GAUGES`).
 *  - silicon works: two wafer bays and a clean room with violet wafer cells,
 *    a scrubber stack.
 *  - hydroponics: a nutrient tank each end (a blue window in a ring gauge,
 *    lit with the grow cycle), piped to the core.
 *  - fabricator: a press head above, a stamping column to one side, the
 *    output pad below (hazard dashes) and a cycle gauge on the other side.
 *  - research lab: a dial (its needle the job's progress), a fan housing with
 *    two fans below, a violet progress gauge on the other side.
 * Live part gauges show the row's real cycle / job progress (`prodFrac`,
 * `withPartGauges`, structurePartsKit.ts).
 * Build time only.
 */
import {
  HAZARD, LAMP_AMBER, LAMP_WHITE, RIVET, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, STEEL, chamferBox, core, glow, mixColor, ngon, poly,
  rivets, wornStripe, type StyleCtx,
} from './structureStyleKit.js';
import type { PartBox } from './structurePartsArt.js';
import {
  boxChamfer, boxMid, boxShort, bridgeToCore, gaugeLayout, insetBox, partFan, partGauge, partLamp, partSlab, partTier, pipe,
  ringGauge, slats,
} from './structurePartsKit.js';
import type { PartGaugeSpec } from './structurePartsGauges.js';
import { SLIT_DEAD } from './structureStyleC.lightProduction.work.js';

/** Panel colours from the design boards, toned into the gunmetal palette. */
export const GAS_TEAL = mixColor(SLAB, 0x5d9c98, 0.55);
export const TANK_BLUE = mixColor(SLAB, 0x4a6a8e, 0.65);
const TANK_CAP = mixColor(SLAB_LIGHT, 0x6aa8e0, 0.45);
export const WAFER_TEAL = mixColor(SLAB, 0x4f8a8a, 0.55);
export const WAFER_VIOLET = mixColor(SLAB_LIGHT, 0xb39ef0, 0.5);
/** The refinery column's red beacon (the design's). */
export const COLUMN_BEACON = 0xff3b4a;
const RUNG = mixColor(RIVET, LAMP_WHITE, 0.15);

/** Each part's index in `structureParts` (0 is the core). Nested boxes are
 *  a raised tier on their outer part. */
export const GAS_PARTS = { pods: [1, 2, 3, 4, 5, 6, 7, 8], count: 9 } as const;
export const SMELTER_PARTS = { hopper: 1, furnaces: [2, 3], count: 4 } as const;
export const REFINERY_PARTS = { column: 1, caps: [2, 4], tanks: [3, 5], count: 6 } as const;
export const SILICON_PARTS = { bays: [1, 2], room: 3, roomTier: 4, scrubber: 5, count: 6 } as const;
export const HYDRO_PARTS = { windows: [1, 3], tanks: [2, 4], count: 5 } as const;
export const FAB_PARTS = { press: 1, column: 2, pad: 3, gauge: 4, count: 5 } as const;
export const LAB_PARTS = { dial: 1, housing: 2, fans: [3, 4], gauge: 5, count: 6 } as const;

/** Live gauge colours (the design's): tank blue, cycle cyan, lab violet. */
export const GAUGE_TANK = 0x7fb0ff;
export const GAUGE_CYCLE = 0x6fd3ff;
export const GAUGE_VIOLET = 0xa58cff;
const WINDOW_BLUE = mixColor(SLAB_LIGHT, 0x7fb0ff, 0.55);
const SLATE = mixColor(SLAB_LIGHT, 0x5a6a9a, 0.3);
const DIAL_FACE = mixColor(SLAB_LIGHT, 0x9aa6b8, 0.45);

/** The live part gauges (`withPartGauges`): each lit with the row's
 *  `prodFrac` (the cycle, or the lab's job). */
export const REFINERY_GAUGES: readonly PartGaugeSpec[] = REFINERY_PARTS.caps.map((part) => ({ part, shape: 'ring' as const, color: GAUGE_TANK }));
export const HYDRO_GAUGES: readonly PartGaugeSpec[] = HYDRO_PARTS.tanks.map((part) => ({ part, shape: 'ring' as const, color: GAUGE_TANK }));
export const FAB_GAUGES: readonly PartGaugeSpec[] = [{ part: FAB_PARTS.gauge, shape: 'bar', color: GAUGE_CYCLE }];
export const LAB_GAUGES: readonly PartGaugeSpec[] = [
  { part: LAB_PARTS.gauge, shape: 'bar', color: GAUGE_VIOLET }, { part: LAB_PARTS.dial, shape: 'dial', color: LAMP_AMBER },
];

/** Gas collector: eight compressor pods round the core. */
export function gasCollectorParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== GAS_PARTS.count) return;
  const k = boxes[0]!;
  GAS_PARTS.pods.forEach((i, n) => {
    const b = boxes[i]!, [cx, cy] = boxMid(b), m = boxShort(b);
    const axial = Math.abs(cx) < 1 || Math.abs(cy) < 1;
    bridgeToCore(c, k, b, 14, 1);
    const slab = partSlab(c, b, SLAB, 18);
    partTier(c, b, m * 0.14, GAS_TEAL, 10);
    poly(c, ngon(cx, cy, m * 0.24, 8, Math.PI / 8), SOOT, 'metal', -2, 2);
    for (let v = 0; v < 4; v++) {
      const a = (v * Math.PI) / 2 + Math.PI / 4, r0 = m * 0.08, r1 = m * 0.22;
      poly(c, [[cx + r0 * Math.cos(a - 0.2), cy + r0 * Math.sin(a - 0.2)], [cx + r1 * Math.cos(a - 0.08), cy + r1 * Math.sin(a - 0.08)],
        [cx + r1 * Math.cos(a + 0.08), cy + r1 * Math.sin(a + 0.08)], [cx + r0 * Math.cos(a + 0.2), cy + r0 * Math.sin(a + 0.2)]], STEEL, 'metal', 1, 0.5);
    }
    if (axial) {
      partLamp(c, cx + (cx === 0 ? m * 0.36 : 0), cy + (cy === 0 ? m * 0.36 : 0), 3.5, n % 4 === 0 ? LAMP_WHITE : LAMP_AMBER);
      if (n % 4 === 0) wornStripe(c, slab, Math.PI / 2, b.y0 + m * 0.1, 6, 120 + n);
    }
  });
}

/** Smelter: two furnace wings and an ore hopper. */
export function smelterParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== SMELTER_PARTS.count) return;
  const k = boxes[0]!;
  SMELTER_PARTS.furnaces.forEach((i, n) => {
    const b = boxes[i]!, out = b.x0 > 0 ? 1 : -1, m = boxShort(b), [, my] = boxMid(b);
    bridgeToCore(c, k, b, 16, 2);
    const slab = partSlab(c, b, SLAB, 20);
    const t = insetBox(b, m * 0.14);
    core(c, boxChamfer(t, m * 0.08), SLAB_LIGHT, 10, Math.PI / 2);
    slats(c, { x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1 - m * 0.3 }, 18, false, SOOT);
    // The furnace mouth on the outer face: dark work glass (lit only by the core's overlay family look).
    const mw = m * 0.5;
    glow(c, chamferBox(out > 0 ? b.x1 - 30 : b.x0 + 18, my + m * 0.22 - 6, 12, mw * 0.5, 2), SLIT_DEAD, 0.9);
    wornStripe(c, slab, Math.PI / 2, b.y0 + 14, 7, 130 + n);
    partLamp(c, out > 0 ? b.x1 - 12 : b.x0 + 12, b.y0 + 12, 3.5, LAMP_AMBER);
  });
  const h = boxes[SMELTER_PARTS.hopper]!, hm = boxShort(h);
  bridgeToCore(c, k, h, 18, 2);
  partSlab(c, h, SLAB_DARK, 16);
  const well = insetBox(h, hm * 0.16);
  poly(c, boxChamfer(well, hm * 0.1), SOOT, 'metal', -3, 2);
  slats(c, well, 20, false, STEEL);
  rivets(c, [h.x0 + 12, h.y0 + 8], [h.x1 - 12, h.y0 + 8], 14);
  partLamp(c, h.x1 - 12, h.y0 + 12, 3.5, LAMP_AMBER);
}

/** Refinery: a distillation column and two stepped storage tanks. */
export function refineryParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== REFINERY_PARTS.count) return;
  const k = boxes[0]!;
  const col = boxes[REFINERY_PARTS.column]!, [colx] = boxMid(col);
  bridgeToCore(c, k, col, 14, 3);
  const cs = partSlab(c, col, SLAB_LIGHT, 26);
  const rail = insetBox(col, boxShort(col) * 0.22);
  poly(c, boxChamfer(rail, 6), SLAB, 'metal', 6, 2);
  slats(c, { x0: rail.x0 + 6, y0: rail.y0 + 20, x1: rail.x1 - 6, y1: rail.y1 }, 30, true, RUNG);
  wornStripe(c, cs, Math.PI / 2, col.y1 - 22, 8, 140);
  partLamp(c, colx, rail.y0 + 10, 5, COLUMN_BEACON);
  // Tanks: an outer blue slab, an octagonal cap on its nested tier, piped to the core.
  REFINERY_PARTS.tanks.forEach((ti, n) => {
    const b = boxes[ti]!, cap = boxes[REFINERY_PARTS.caps[n]!]!, [cx, cy] = boxMid(cap), r = (cap.x1 - cap.x0) / 2;
    bridgeToCore(c, k, b, 14, 2);
    const slab = partSlab(c, b, TANK_BLUE, 18);
    ringGauge(c, cap, 0, GAUGE_TANK);
    core(c, ngon(cx, cy, r * 0.78, 8, Math.PI / 8), TANK_CAP, 12, 0);
    poly(c, ngon(cx, cy, r * 0.5, 8, Math.PI / 8), mixColor(TANK_CAP, SLAB_DARK, 0.45), 'metal', 2, 2);
    poly(c, ngon(cx, cy, r * 0.18, 8), SLAB_DARK, 'metal', 4, 1);
    wornStripe(c, slab, 0, n === 0 ? b.x1 - 12 : b.x0 + 12, 6, 142 + n);
    partLamp(c, b.x1 - 12, n === 0 ? b.y0 + 12 : b.y1 - 12, 3.5, LAMP_AMBER);
  });
  const [ta, tb] = [boxes[REFINERY_PARTS.caps[0]]!, boxes[REFINERY_PARTS.caps[1]]!];
  const [px] = boxMid(ta);
  pipe(c, [px, ta.y1 - 6], [px, tb.y0 + 6], 10);
}

/** Silicon works: two wafer bays, a clean room, a scrubber stack. */
export function siliconWorksParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== SILICON_PARTS.count) return;
  const k = boxes[0]!;
  SILICON_PARTS.bays.forEach((i, n) => {
    const b = boxes[i]!, m = boxShort(b);
    bridgeToCore(c, k, b, 14, 1);
    partSlab(c, b, WAFER_TEAL, 18);
    const cell = insetBox(b, m * 0.27);
    poly(c, boxChamfer(cell, m * 0.04), WAFER_VIOLET, 'paint', 4, 1.5, { seams: m / 10, seamAngle: 0 });
    partLamp(c, n === 0 ? b.x0 + 10 : b.x1 - 10, b.y0 + 10, 3.5, LAMP_AMBER);
  });
  const room = boxes[SILICON_PARTS.room]!, tier = boxes[SILICON_PARTS.roomTier]!;
  bridgeToCore(c, k, room, 14, 3);
  const rs = partSlab(c, room, SLAB, 20);
  partTier(c, tier, 0, WAFER_TEAL, 10);
  const tw = tier.x1 - tier.x0, th = (tier.y1 - tier.y0) / 3;
  for (let j = 0; j < 3; j++) {
    const s = tw * 0.5;
    poly(c, chamferBox(tier.x0 + (tw - s) / 2, tier.y0 + j * th + (th - s) / 2, s, s, 2), WAFER_VIOLET, 'paint', 4, 1.2);
  }
  wornStripe(c, rs, Math.PI / 2, room.y0 + 14, 8, 150);
  partLamp(c, room.x0 + 12, room.y1 - 12, 3.5, LAMP_WHITE);
  const sc = boxes[SILICON_PARTS.scrubber]!, [sx, sy] = boxMid(sc);
  bridgeToCore(c, k, sc, 14, 2);
  partSlab(c, sc, SLAB_DARK, 16);
  slats(c, insetBox(sc, boxShort(sc) * 0.14), 20, true, SOOT);
  core(c, ngon(sx, sy, boxShort(sc) * 0.24, 8, Math.PI / 8), SLAB_LIGHT, 22, 0);
  poly(c, ngon(sx, sy, boxShort(sc) * 0.14, 8, Math.PI / 8), SOOT, 'metal', -3, 1.5);
  partLamp(c, sc.x1 - 12, sc.y0 + 12, 3.5, LAMP_AMBER);
}

/** Hydroponics: a nutrient tank each end, its window ringed by a gauge. */
export function hydroponicsParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== HYDRO_PARTS.count) return;
  const k = boxes[0]!;
  HYDRO_PARTS.tanks.forEach((ti, n) => {
    const t = boxes[ti]!, w = boxes[HYDRO_PARTS.windows[n]!]!, [cx, cy] = boxMid(w), r = boxShort(w) / 2;
    bridgeToCore(c, k, t, 16, 1);
    const slab = partSlab(c, t, SLAB_DARK, 16);
    ringGauge(c, t, 0, GAUGE_TANK);
    core(c, ngon(cx, cy, r / Math.cos(Math.PI / 8), 8, Math.PI / 8), SLAB, 14, 0);
    poly(c, ngon(cx, cy, r * 0.82, 8, Math.PI / 8), SLAB_LIGHT, 'metal', 3, 2);
    poly(c, ngon(cx, cy, r * 0.6, 8, Math.PI / 8), WINDOW_BLUE, 'paint', 4, 2);
    pipe(c, [cx - r * 0.55, cy], [cx + r * 0.55, cy], 4);
    wornStripe(c, slab, 0, n === 0 ? t.x0 + 10 : t.x1 - 10, 6, 160 + n);
    partLamp(c, n === 0 ? t.x0 + 12 : t.x1 - 12, t.y0 + 12, 3.5, LAMP_AMBER);
  });
}

/** Fabricator: a press head, a stamping column, the output pad, a gauge. */
export function fabricatorParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== FAB_PARTS.count) return;
  const k = boxes[0]!;
  const p = boxes[FAB_PARTS.press]!, pm = boxShort(p);
  bridgeToCore(c, k, p, (p.x1 - p.x0) * 0.25, 1);
  const ps = partSlab(c, p, SLAB, 20);
  const pt = insetBox(p, pm * 0.16);
  core(c, boxChamfer(pt, boxShort(pt) * 0.3), SLATE, 10, 0);
  const [px, py] = boxMid(p);
  for (const dx of [-0.22, 0, 0.22]) {
    const x = px + dx * (pt.x1 - pt.x0);
    poly(c, chamferBox(x - 4, py - pm * 0.16, 8, pm * 0.32, 2), SOOT, 'metal', -2, 1);
  }
  wornStripe(c, ps, Math.PI / 2, p.y0 + 12, 7, 170);
  partLamp(c, p.x1 - 14, p.y0 + 14, 3.5, LAMP_WHITE);
  const col = boxes[FAB_PARTS.column]!, cm = boxShort(col);
  bridgeToCore(c, k, col, 26, 1);
  partSlab(c, col, SLAB_DARK, 18);
  partTier(c, col, cm * 0.12, SLAB, 12);
  const inner = insetBox(col, cm * 0.24);
  core(c, boxChamfer(inner, boxShort(inner) * 0.35), SLATE, 14, Math.PI / 2);
  const [cx] = boxMid(col);
  for (let j = 0; j < 4; j++) {
    const y = inner.y0 + (inner.y1 - inner.y0) * (0.2 + 0.2 * j);
    poly(c, chamferBox(cx - 7, y - 2.5, 14, 5, 1), SOOT, 'metal', 1, 0.5);
  }
  partLamp(c, col.x1 - 14, col.y1 - 14, 3.5, LAMP_AMBER);
  // The output pad: a low dark apron, its edge dashed in hazard paint.
  const pad = boxes[FAB_PARTS.pad]!;
  bridgeToCore(c, k, pad, (pad.x1 - pad.x0) * 0.25, 1);
  partSlab(c, pad, SLAB_DARK, 6);
  const e = insetBox(pad, boxShort(pad) * 0.12), dash = 22, gap = 14;
  for (let x = e.x0 + 18; x + dash <= e.x1 - 18; x += dash + gap) {
    for (const y of [e.y0, e.y1]) poly(c, chamferBox(x, y - 2.5, dash, 5, 1), HAZARD, 'paint', 0.6, 0.4);
  }
  const g = boxes[FAB_PARTS.gauge]!;
  bridgeToCore(c, k, g, 18, 2);
  partGauge(c, gaugeLayout(g), 0, GAUGE_CYCLE);
  partLamp(c, (g.x0 + g.x1) / 2, g.y0 + 10, 3, LAMP_WHITE);
}

/** Research lab: a dial, a fan housing with two fans, a progress gauge. */
export function researchLabParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== LAB_PARTS.count) return;
  const k = boxes[0]!;
  const d = boxes[LAB_PARTS.dial]!, dm = boxShort(d), [dx, dy] = boxMid(d);
  bridgeToCore(c, k, d, 24, 1);
  const ds = partSlab(c, d, SLAB, 18);
  poly(c, ngon(dx, dy, dm * 0.44, 24), SLAB_DARK, 'metal', 4, 2);
  poly(c, ngon(dx, dy, dm * 0.39, 24), DIAL_FACE, 'paint', 3, 1.5);
  poly(c, ngon(dx, dy, dm * 0.05, 8), SOOT, 'metal', 3, 0.5);
  wornStripe(c, ds, 0, d.x0 + 12, 7, 180);
  partLamp(c, dx + dm * 0.32, dy - dm * 0.32, 5, LAMP_AMBER);
  const h = boxes[LAB_PARTS.housing]!;
  bridgeToCore(c, k, h, (h.x1 - h.x0) * 0.3, 1);
  const hs = partSlab(c, h, SLAB, 16);
  wornStripe(c, hs, Math.PI / 2, h.y1 - 10, 6, 181);
  for (const i of LAB_PARTS.fans) partFan(c, boxes[i]!);
  partLamp(c, h.x1 - 12, h.y0 + 12, 3.5, LAMP_WHITE);
  const g = boxes[LAB_PARTS.gauge]!;
  bridgeToCore(c, k, g, 22, 1);
  partGauge(c, gaugeLayout(g), 0, GAUGE_VIOLET);
}
