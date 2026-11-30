/**
 * Style C power family, option-B parts (structure shapes A-power): the parts
 * a live reactor, battery bank and battery gain around their core art
 * (`withCoreParts`, structurePartsArt.ts). Every part is drawn inside its own
 * box from `structureParts` (`partBoxesPx`), in `structureParts` order, never
 * a copy of the coordinates. Design: diag/structure-shapes option B (the
 * `fp11.json` board), redrawn in the machined vocabulary of the core art:
 * gunmetal slabs with a stepped roof tier, soot slats, small hard lamps and
 * the owner's worn livery stripe.
 *  - reactor: two split radiator wings, two coolant tanks with ring gauges
 *    piped to the core, an output gauge under the core.
 *  - battery bank: two charge gauges (lit live with the charge, as the
 *    cells), an inverter with a roof tier, a fan housing with two fans.
 *  - battery: a charge pod each side (a green charge gauge, lit live with
 *    the cells) with its terminal rod and an amber tip lamp.
 * Build time only; the gauge segment layouts are built once per kind and
 * shared by the bake and the live overlays.
 */
import type { GraphicsContext } from 'pixi.js';
import {
  LAMP_AMBER, LAMP_WHITE, SLAB, SLAB_DARK, SLAB_LIGHT, core, ngon, poly, rivets,
  strip, strut, wornStripe, type Pt, type Pts, type StyleCtx,
} from './structureStyleKit.js';
import { partBoxesPx, type PartBox } from './structurePartsArt.js';
import {
  GAUGE_SLOT, PART_LIP, boxChamfer, boxMid, boxShort, gaugeLayout, insetBox, partDeckLip, partFan, partGauge, partLamp, partSlab, pipe, ringGauge, slats,
  type GaugeLayout,
} from './structurePartsKit.js';
// The shared pieces moved to the parts kit; re-exported for old importers
// (the defence parts: structureStyleC.defenceParts.ts).
export {
  GAUGE_SLOT, RING_SEGS, boxChamfer as ptsOf, boxMid as mid, gaugeLayout, insetBox as inset, partGauge as gauge, partLamp, pipe, ringGauge,
  ringSegment, slats, type GaugeLayout,
} from './structurePartsKit.js';
import type { StructureKindId } from '../../../shared-types/structureKinds.js';

/** Gauge colours (the design's: reactor output orange, bank charge green,
 *  coolant cyan, the defence magazines' ammo amber); the unlit segment slot
 *  is the parts kit's `GAUGE_SLOT`. */
export const GAUGE_ORANGE = 0xff8a5c;
export const GAUGE_GREEN = 0x7fe0a4;
export const GAUGE_AMBER = 0xffb547;
export const RING_CYAN = 0x6fd3ff;
const COOLANT = 0x34506e;

/** Each part's index in `structureParts` (0 is the core). */
export const REACTOR_PARTS = { wings: [1, 2], tanks: [3, 5], rings: [4, 6], gauge: 7, count: 8 } as const;
export const BANK_PARTS = { gauges: [1, 2], inverter: 3, housing: 4, fans: [5, 6], count: 7 } as const;
export const BATTERY_PARTS = { pods: [1, 2], count: 3 } as const;
/** A battery pod's share of its part box, from the core side (the rest is
 *  the terminal rod). */
const POD_SHARE = 0.68;

/** The charge pod of battery part box `b` (the end nearest the core). */
export function batteryPod(b: PartBox): PartBox {
  const w = (b.x1 - b.x0) * POD_SHARE;
  return b.x0 + b.x1 > 0 ? { x0: b.x0, y0: b.y0, x1: b.x0 + w, y1: b.y1 } : { x0: b.x1 - w, y0: b.y0, x1: b.x1, y1: b.y1 };
}

// ── Gauge layout (shared by the bake and the live overlays) ────────────────

const GAUGES = new Map<StructureKindId, readonly GaugeLayout[]>();

/** A kind's level gauges (built once, shared): the bank's two charge
 *  gauges, the battery's two pod gauges and the reactor's output gauge. */
export function kindGauges(kind: StructureKindId): readonly GaugeLayout[] {
  let g = GAUGES.get(kind);
  if (g === undefined) {
    const boxes = partBoxesPx(kind);
    const idx: readonly number[] = kind === 'battery_bank' ? BANK_PARTS.gauges : kind === 'reactor' ? [REACTOR_PARTS.gauge] : kind === 'battery' ? BATTERY_PARTS.pods : [];
    // A battery's gauge is the well of its pod; the others fill their part.
    const well = (b: PartBox): PartBox => (kind === 'battery' ? batteryPod(b) : b);
    g = Object.freeze(idx.filter((i) => boxes[i] !== undefined).map((i) => gaugeLayout(well(boxes[i]!))));
    GAUGES.set(kind, g);
  }
  return g;
}

// ── Machined part vocabulary (the shared pieces are structurePartsKit.ts's) ─

/** A raised slab on the whole part box (`partSlab`, on its deck lip), with
 *  an optional stepped roof tier `up` in from its edge. Returns the slab. */
export function slab(c: StyleCtx, b: PartBox, color = SLAB, lift = 16, up?: { d: number; color: number }): Pts {
  const out = partSlab(c, b, color, lift);
  if (up) { const t = insetBox(insetBox(b, PART_LIP), up.d); core(c, boxChamfer(t, boxShort(insetBox(b, PART_LIP)) * 0.1), up.color, lift * 0.5, 0); }
  return out;
}

/** An octagonal tank filling box `b` (flat sides on the box edges): a slab
 *  shell, a lighter collar, a coolant cap. */
export function tank(c: StyleCtx, part: PartBox): void {
  const b = partDeckLip(c, part);
  const [cx, cy] = boxMid(b), r = (b.x1 - b.x0) / 2, R = r / Math.cos(Math.PI / 8);
  core(c, ngon(cx, cy, R, 8, Math.PI / 8), SLAB, 20, 0);
  poly(c, ngon(cx, cy, R * 0.78, 8, Math.PI / 8), SLAB_LIGHT, 'metal', 3, 2);
  poly(c, ngon(cx, cy, R * 0.5, 8, Math.PI / 8), COOLANT, 'paint', 2, 2);
  poly(c, strip([cx - r * 0.3, cy - r * 0.3], [cx + r * 0.1, cy - r * 0.3], 4), LAMP_WHITE, 'mark', 0.3, 0.3);
}

// ── Per-kind parts ──────────────────────────────────────────────────────────

/** The core's half width / height (its part box). */
const coreHalf = (boxes: readonly PartBox[]): Pt => [boxes[0]!.x1, boxes[0]!.y1];

/** Reactor: split radiator wings piped to the core, two coolant tanks with
 *  ring gauges (coolant left) piped to the core, an output gauge. */
export function reactorParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== REACTOR_PARTS.count) return;
  const [hw, hh] = coreHalf(boxes);
  REACTOR_PARTS.wings.forEach((i, k) => {
    const b = boxes[i]!, [, my] = boxMid(b);
    pipe(c, [-hw + 8, my], [b.x1 + 4, my], 14);
    const s = slab(c, b, SLAB, 16);
    slats(c, insetBox(b, 12), 22, true);
    wornStripe(c, s, 0, b.x0 + 18, 12, 70 + k);
    rivets(c, [b.x1 - 10, b.y0 + 14], [b.x1 - 10, b.y1 - 14], 16);
    partLamp(c, b.x0 + 14, k === 0 ? b.y0 + 14 : b.y1 - 14, 4);
  });
  REACTOR_PARTS.tanks.forEach((i, k) => {
    const ring = boxes[REACTOR_PARTS.rings[k]!]!, t = boxes[i]!, [, my] = boxMid(t);
    pipe(c, [hw - 8, my], [ring.x0 + 10, my], 16);
    ringGauge(c, ring, 0, RING_CYAN); // no coolant data: a plain ring
    tank(c, t);
  });
  const g = boxes[REACTOR_PARTS.gauge]!;
  pipe(c, [0, hh - 8], [0, g.y0 + 6], 10);
  // Lit in full while it runs; a dry reactor's overlay darkens it (drawReactorGaugeDark).
  partGauge(c, kindGauges('reactor')[0]!, c.live ? kindGauges('reactor')[0]!.n : 0, GAUGE_ORANGE);
  partLamp(c, g.x1 - 12, g.y0 + 12, 3.5, LAMP_WHITE);
}

/** Battery bank: a charge gauge each side (lit live by the overlay), an
 *  inverter with a roof tier, a fan housing with two fans. */
export function batteryBankParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== BANK_PARTS.count) return;
  const [hw, hh] = coreHalf(boxes);
  for (const g of kindGauges('battery_bank')) {
    const sx = Math.sign(g.box.x0 + g.box.x1);
    for (const y of [-0.55, 0.55]) strut(c, [sx * (hw - 6), y * hh * 0.6], [sx === 1 ? g.box.x0 + 4 : g.box.x1 - 4, y * hh * 0.6], 14, 10);
    partGauge(c, g, 0, GAUGE_GREEN);
  }
  const inv = boxes[BANK_PARTS.inverter]!, hs = boxes[BANK_PARTS.housing]!;
  for (const x of [-0.5, 0.5]) {
    strut(c, [x * (inv.x1 - inv.x0) * 0.6, inv.y1 - 4], [x * (inv.x1 - inv.x0) * 0.6, -hh + 6], 14, 10);
    strut(c, [x * (hs.x1 - hs.x0) * 0.6, hs.y0 + 4], [x * (hs.x1 - hs.x0) * 0.6, hh - 6], 14, 10);
  }
  const s = slab(c, inv, SLAB, 18, { d: 26, color: SLAB_LIGHT });
  slats(c, insetBox(inv, 34), 22, false);
  wornStripe(c, s, Math.PI / 2, inv.y1 - 14, 10, 80);
  partLamp(c, inv.x0 + 14, inv.y0 + 14, 4);
  partLamp(c, inv.x1 - 14, inv.y0 + 14, 3.5, LAMP_WHITE);
  slab(c, hs, SLAB, 14);
  rivets(c, [hs.x0 + 14, hs.y1 - 8], [hs.x1 - 14, hs.y1 - 8], 16);
  for (const i of BANK_PARTS.fans) partFan(c, boxes[i]!);
}

/** Battery: a charge pod each side of the core (its gauge lit live by the
 *  overlay), a terminal rod out to an amber tip lamp. */
export function batteryParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== BATTERY_PARTS.count) return;
  for (const g of kindGauges('battery')) {
    const b = g.box, sx = Math.sign(b.x0 + b.x1);
    const part = boxes[BATTERY_PARTS.pods[sx < 0 ? 0 : 1]!] ?? boxes[1]!;
    const [, my] = boxMid(part), h = part.y1 - part.y0;
    // The pod cradle fills the whole part (the solid part is the drawn one).
    core(c, boxChamfer(part, h * 0.22), SLAB_DARK, 6, 0);
    const tip = sx > 0 ? part.x1 - h * 0.28 : part.x0 + h * 0.28;
    pipe(c, [sx > 0 ? b.x1 - 4 : b.x0 + 4, my], [tip, my], h * 0.22);
    partGauge(c, g, 0, GAUGE_GREEN);
    c.lit(tip, my, h * 0.2, LAMP_AMBER);
  }
}

// ── Live overlays (the socket-nub status layer) ────────────────────────────

const _fill = { color: 0, alpha: 0 };

/** Light a store's charge gauges (the bank's two, the battery's two pods)
 *  to charge fraction `f` (0..1). */
export function drawStoreGauges(g: GraphicsContext, kind: StructureKindId, f: number): void {
  for (const gg of kindGauges(kind)) {
    const lit = Math.min(gg.n, Math.round(f * gg.n));
    for (let j = 0; j < lit; j++) {
      const s = gg.segs;
      g.rect(s[4 * j]!, s[4 * j + 1]!, s[4 * j + 2]!, s[4 * j + 3]!);
      _fill.color = GAUGE_GREEN; _fill.alpha = 0.9; g.fill(_fill);
    }
  }
}

/** A dry reactor's output gauge goes dark (covers its baked lit segments). */
export function drawReactorGaugeDark(g: GraphicsContext): void {
  for (const gg of kindGauges('reactor')) {
    const s = gg.segs;
    for (let j = 0; j < gg.n; j++) {
      g.rect(s[4 * j]!, s[4 * j + 1]!, s[4 * j + 2]!, s[4 * j + 3]!);
      _fill.color = GAUGE_SLOT; _fill.alpha = 0.96; g.fill(_fill);
    }
  }
}

