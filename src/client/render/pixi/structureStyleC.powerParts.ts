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
  LAMP_AMBER, LAMP_WHITE, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, chamferBox, core, glow, ngon, poly, rivets,
  strip, strut, wornStripe, type Pt, type Pts, type StyleCtx,
} from './structureStyleKit.js';
import { partBoxesPx, type PartBox } from './structurePartsArt.js';
import type { StructureKindId } from '../../../shared-types/structureKinds.js';

/** Gauge colours (the design's: reactor output orange, bank charge green,
 *  coolant cyan, the defence magazines' ammo amber) and the unlit segment slot. */
export const GAUGE_ORANGE = 0xff8a5c;
export const GAUGE_GREEN = 0x7fe0a4;
export const GAUGE_AMBER = 0xffb547;
export const RING_CYAN = 0x6fd3ff;
export const GAUGE_SLOT = 0x262a30;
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

// ── Machined part vocabulary ────────────────────────────────────────────────

export const ptsOf = (b: PartBox, c: number): Pts => chamferBox(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0, c);
export const inset = (b: PartBox, d: number): PartBox => ({ x0: b.x0 + d, y0: b.y0 + d, x1: b.x1 - d, y1: b.y1 - d });
export const mid = (b: PartBox): Pt => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];

/** The deck lip every part stands on (the core's deck plate, lift 4): its
 *  raised art steps in by `LIP`, so a cable stud on the part's outer face
 *  sits on the deck edge, never under a raised slab (stud audit). */
const LIP = 7;
function deckLip(c: StyleCtx, b: PartBox): PartBox {
  const m = Math.min(b.x1 - b.x0, b.y1 - b.y0);
  poly(c, ptsOf(b, m * 0.14), SLAB_DARK, 'metal', 4, 2);
  return inset(b, LIP);
}

/** A raised slab on the whole part box (the core's `core` slab), with an
 *  optional stepped roof tier `up` in from its edge. Returns the slab. */
export function slab(c: StyleCtx, part: PartBox, color = SLAB, lift = 16, up?: { d: number; color: number }): Pts {
  const b = deckLip(c, part);
  const m = Math.min(b.x1 - b.x0, b.y1 - b.y0);
  const out = core(c, ptsOf(b, m * 0.12), color, lift, (b.y1 - b.y0) > (b.x1 - b.x0) ? Math.PI / 2 : 0);
  if (up) core(c, ptsOf(inset(b, up.d), m * 0.1), up.color, lift * 0.5, 0);
  return out;
}

/** Soot slats across a box: horizontal (`along` x) or vertical. */
export function slats(c: StyleCtx, b: PartBox, pitch: number, horizontal: boolean): void {
  const L = horizontal ? b.y1 - b.y0 : b.x1 - b.x0, n = Math.max(2, Math.round(L / pitch));
  for (let j = 1; j < n; j++) {
    const t = j / n;
    if (horizontal) { const y = b.y0 + L * t; poly(c, strip([b.x0, y], [b.x1, y], 4), SOOT, 'metal', 1, 0.6); }
    else { const x = b.x0 + L * t; poly(c, strip([x, b.y0], [x, b.y1], 4), SOOT, 'metal', 1, 0.6); }
  }
}

/** A small hard work lamp (the core's `lamp`; parts lie outside the outline
 *  `lamp` checks, so they place their own, always on the part). */
export function partLamp(c: StyleCtx, x: number, y: number, r: number, color = LAMP_AMBER): void {
  c.lit(x, y, r, color);
}

/** A coolant pipe (or conduit) from `a` to `b`: a dark sleeve, a steel run. */
export function pipe(c: StyleCtx, a: Pt, b: Pt, w: number): void {
  poly(c, strip(a, b, w + 6), SLAB_DARK, 'metal', 5, 1);
  poly(c, strip(a, b, w), SLAB_LIGHT, 'metal', 7, w * 0.3);
}

/** A segmented level gauge in its box: housing, dark well, segments; the
 *  first `lit` segments glow `color` (the rest are dark slots). */
export function gauge(c: StyleCtx, g: GaugeLayout, lit: number, color: number): void {
  const b = deckLip(c, g.box), m = Math.min(b.x1 - b.x0, b.y1 - b.y0);
  core(c, ptsOf(b, m * 0.25), SLAB_DARK, 10, 0);
  poly(c, ptsOf(inset(b, m * 0.14), m * 0.15), SOOT, 'metal', -2, 2);
  for (let j = 0; j < g.n; j++) {
    const s = g.segs, x = s[4 * j]!, y = s[4 * j + 1]!, w = s[4 * j + 2]!, h = s[4 * j + 3]!;
    const p = chamferBox(x, y, w, h, Math.min(w, h) * 0.12);
    if (j < lit) glow(c, p, color, 0.9);
    else poly(c, p, GAUGE_SLOT, 'metal', 0.5, 0.5);
  }
}

/** An octagonal tank filling box `b` (flat sides on the box edges): a slab
 *  shell, a lighter collar, a coolant cap. */
export function tank(c: StyleCtx, part: PartBox): void {
  const b = deckLip(c, part);
  const [cx, cy] = mid(b), r = (b.x1 - b.x0) / 2, R = r / Math.cos(Math.PI / 8);
  core(c, ngon(cx, cy, R, 8, Math.PI / 8), SLAB, 20, 0);
  poly(c, ngon(cx, cy, R * 0.78, 8, Math.PI / 8), SLAB_LIGHT, 'metal', 3, 2);
  poly(c, ngon(cx, cy, R * 0.5, 8, Math.PI / 8), COOLANT, 'paint', 2, 2);
  poly(c, strip([cx - r * 0.3, cy - r * 0.3], [cx + r * 0.1, cy - r * 0.3], 4), LAMP_WHITE, 'mark', 0.3, 0.3);
}

/** A ring gauge filling box `b`: a dark plinth disc, its rim cut into 36
 *  segments from the top, clockwise; the first `frac` glow `color`. */
export function ringGauge(c: StyleCtx, b: PartBox, frac: number, color: number): void {
  const [cx, cy] = mid(b), ro = (b.x1 - b.x0) / 2;
  poly(c, ngon(cx, cy, ro, RING_SEGS, -Math.PI / 2), SLAB_DARK, 'metal', 6, 2);
  const lit = c.live ? Math.round(frac * RING_SEGS) : 0;
  for (let j = 0; j < RING_SEGS; j++) {
    const p = ringSegment(b, j);
    if (j < lit) glow(c, p, color, 0.85);
    else poly(c, p, GAUGE_SLOT, 'metal', 0.5, 0.5);
  }
}

/** A ring gauge's segment count (`ringGauge`). */
export const RING_SEGS = 36;

/** Segment `j` of the ring gauge in box `b` (from the top, clockwise): the
 *  bake and a live overlay light the same quads. */
export function ringSegment(b: PartBox, j: number): Pts {
  const [cx, cy] = mid(b), ro = (b.x1 - b.x0) / 2, ri = ro * 0.82, da = (2 * Math.PI) / RING_SEGS, gap = da * 0.12;
  const a0 = -Math.PI / 2 + j * da + gap, a1 = a0 + da - 2 * gap, r0 = ri + 3, r1 = ro - 4;
  return [
    [cx + r0 * Math.cos(a0), cy + r0 * Math.sin(a0)], [cx + r1 * Math.cos(a0), cy + r1 * Math.sin(a0)],
    [cx + r1 * Math.cos(a1), cy + r1 * Math.sin(a1)], [cx + r0 * Math.cos(a1), cy + r0 * Math.sin(a1)],
  ];
}

/** A cooling fan filling box `b`: an octagonal housing, a dark well, six
 *  gunmetal blades round a hub (static: the bank's fans have no rig). */
function fan(c: StyleCtx, part: PartBox): void {
  const b = deckLip(c, part);
  const [cx, cy] = mid(b), h = (b.x1 - b.x0) / 2, R = h / Math.cos(Math.PI / 8), r = h / 1.08;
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

// ── Per-kind parts ──────────────────────────────────────────────────────────

/** The core's half width / height (its part box). */
const coreHalf = (boxes: readonly PartBox[]): Pt => [boxes[0]!.x1, boxes[0]!.y1];

/** Reactor: split radiator wings piped to the core, two coolant tanks with
 *  ring gauges (coolant left) piped to the core, an output gauge. */
export function reactorParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== REACTOR_PARTS.count) return;
  const [hw, hh] = coreHalf(boxes);
  REACTOR_PARTS.wings.forEach((i, k) => {
    const b = boxes[i]!, [, my] = mid(b);
    pipe(c, [-hw + 8, my], [b.x1 + 4, my], 14);
    const s = slab(c, b, SLAB, 16);
    slats(c, inset(b, 12), 22, true);
    wornStripe(c, s, 0, b.x0 + 18, 12, 70 + k);
    rivets(c, [b.x1 - 10, b.y0 + 14], [b.x1 - 10, b.y1 - 14], 16);
    partLamp(c, b.x0 + 14, k === 0 ? b.y0 + 14 : b.y1 - 14, 4);
  });
  REACTOR_PARTS.tanks.forEach((i, k) => {
    const ring = boxes[REACTOR_PARTS.rings[k]!]!, t = boxes[i]!, [, my] = mid(t);
    pipe(c, [hw - 8, my], [ring.x0 + 10, my], 16);
    ringGauge(c, ring, 0, RING_CYAN); // no coolant data: a plain ring
    tank(c, t);
  });
  const g = boxes[REACTOR_PARTS.gauge]!;
  pipe(c, [0, hh - 8], [0, g.y0 + 6], 10);
  // Lit in full while it runs; a dry reactor's overlay darkens it (drawReactorGaugeDark).
  gauge(c, kindGauges('reactor')[0]!, c.live ? kindGauges('reactor')[0]!.n : 0, GAUGE_ORANGE);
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
    gauge(c, g, 0, GAUGE_GREEN);
  }
  const inv = boxes[BANK_PARTS.inverter]!, hs = boxes[BANK_PARTS.housing]!;
  for (const x of [-0.5, 0.5]) {
    strut(c, [x * (inv.x1 - inv.x0) * 0.6, inv.y1 - 4], [x * (inv.x1 - inv.x0) * 0.6, -hh + 6], 14, 10);
    strut(c, [x * (hs.x1 - hs.x0) * 0.6, hs.y0 + 4], [x * (hs.x1 - hs.x0) * 0.6, hh - 6], 14, 10);
  }
  const s = slab(c, inv, SLAB, 18, { d: 26, color: SLAB_LIGHT });
  slats(c, inset(inv, 34), 22, false);
  wornStripe(c, s, Math.PI / 2, inv.y1 - 14, 10, 80);
  partLamp(c, inv.x0 + 14, inv.y0 + 14, 4);
  partLamp(c, inv.x1 - 14, inv.y0 + 14, 3.5, LAMP_WHITE);
  slab(c, hs, SLAB, 14);
  rivets(c, [hs.x0 + 14, hs.y1 - 8], [hs.x1 - 14, hs.y1 - 8], 16);
  for (const i of BANK_PARTS.fans) fan(c, boxes[i]!);
}

/** Battery: a charge pod each side of the core (its gauge lit live by the
 *  overlay), a terminal rod out to an amber tip lamp. */
export function batteryParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== BATTERY_PARTS.count) return;
  for (const g of kindGauges('battery')) {
    const b = g.box, sx = Math.sign(b.x0 + b.x1);
    const part = boxes[BATTERY_PARTS.pods[sx < 0 ? 0 : 1]!] ?? boxes[1]!;
    const [, my] = mid(part), h = part.y1 - part.y0;
    // The pod cradle fills the whole part (the solid part is the drawn one).
    core(c, ptsOf(part, h * 0.22), SLAB_DARK, 6, 0);
    const tip = sx > 0 ? part.x1 - h * 0.28 : part.x0 + h * 0.28;
    pipe(c, [sx > 0 ? b.x1 - 4 : b.x0 + 4, my], [tip, my], h * 0.22);
    gauge(c, g, 0, GAUGE_GREEN);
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

