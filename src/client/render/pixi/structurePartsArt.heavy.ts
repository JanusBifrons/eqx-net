/**
 * Structure shapes parts art, heavy industry + mining (S4 live kinds): the
 * miner's twin outriggers and chunk-bin gauge, the reclaimer's four grab jaws
 * and bin gauge, the assembly plant's intake racks and output pad, the ore
 * complex's funnel hopper and sorted-ore bins, and the deep core rig's three
 * braced legs and feet, winch house, pump tank and ore bin (designs:
 * diag/structure-shapes, `fp11.json` / `span11.json`). Every plate is placed
 * from its part's own polygon (`structureParts`, `PartsCtx.parts`), never a
 * hard-coded coordinate; the part index order is the B table's
 * (core, boxes, polys). Gauge glass is baked dead: the level it shows is
 * live state (structurePartsGauges.ts).
 */
import {
  CONTAINERS, CRANE, HAZARD, LAMP_AMBER, LAMP_WHITE, RIVET, RUST, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, STEEL, STENCIL,
  centroid, chamferBox, chevron, clipHalf, edgeTrim, mixColor, ngon, polyBounds, rng, stripe, strip,
  type Pt, type Pts, type StyleCtx,
} from './structureStyleKit.js';
import type { StructureKindId } from '../../../shared-types/structureKinds.js';
import {
  gaugeIn, hazardDashes, hubIn, rivetsIn, shrink, slabPart, trussIn, polyParts, type PartsCtx, type PolyPartsDrawer,
} from './structurePartsKit.js';

/** Dead gauge glass (amber level windows) and the hopper throat's glow. */
const GAUGE_DEAD = 0x2a1a10;
const THROAT_LIT = 0xffa040;
/** Muted coolant teal for the rig's pump tank (nothing pastel). */
const TEAL = 0x24403e;
/** Sorted-ore bins: a worn ochre plate. */
const BIN_TAN = mixColor(CONTAINERS[3], SLAB, 0.25);
/** The hopper's rusted plate. */
const HOPPER = mixColor(RUST, SLAB, 0.35);
/** Ore lumps heaped in bins. */
const ORE = [0x4a3324, 0x3b352e, 0x56472a, 0x2e2a26] as const;

const sgn = (v: number): number => (v < 0 ? -1 : 1);

/** A part's centre and bounds. */
function frameOf(f: Pts): { b: ReturnType<typeof polyBounds>; cx: number; cy: number } {
  const b = polyBounds(f);
  return { b, cx: b.x + b.w / 2, cy: b.y + b.h / 2 };
}

/** A seeded heap of ore lumps over the box (x, y, w, h) inside `f`. */
function oreHeap(c: PartsCtx, f: Pts, x: number, y: number, w: number, h: number, n: number, salt: number): void {
  const r = rng(c.seed * 6151 + salt);
  const s = Math.min(w, h);
  for (let k = 0; k < n; k++) {
    const rr = s * (0.06 + 0.08 * r());
    const px = x + rr + r() * Math.max(1, w - 2 * rr), py = y + rr + r() * Math.max(1, h - 2 * rr);
    c.put(f, ngon(px, py, rr, 5 + Math.floor(r() * 3), r() * Math.PI), ORE[Math.floor(r() * ORE.length)]!, 'metal', 2 + r() * 4, rr * 0.3);
  }
}

/** A gauge housing filling part `f`: slab, rivets, a level window. */
function gaugeHouse(c: PartsCtx, f: Pts, salt: number): void {
  const { b } = frameOf(f);
  slabPart(c, f, SLAB, 16, Math.PI / 2);
  gaugeIn(c, f, b.x + b.w * 0.12, b.y + b.h * 0.2, b.w * 0.76, b.h * 0.6, SLAB_LIGHT, GAUGE_DEAD, 18);
  rivetsIn(c, f, [b.x + 6, b.y + 4], [b.x + b.w - 6, b.y + 4], 10, 1.6);
  c.worn(f, Math.PI / 2, b.y + b.h - 5, 4, salt);
}

// ── Miner: twin outriggers bracing the drill, a chunk-bin gauge ────────────

/** An outrigger arm along the part's long axis: an under-plate, a lattice
 *  girder and a hydraulic ram. */
function outrigger(c: PartsCtx, f: Pts): void {
  const { b, cy } = frameOf(f);
  c.put(f, chamferBox(b.x + 2, b.y + b.h * 0.2, b.w - 4, b.h * 0.6, b.h * 0.15), SLAB_DARK, 'metal', 5, 1.5);
  trussIn(c, f, [b.x + b.h * 0.3, cy], [b.x + b.w - b.h * 0.3, cy], b.h * 0.8, STEEL, 10);
  c.put(f, strip([b.x + b.w * 0.2, cy], [b.x + b.w * 0.8, cy], b.h * 0.2), SLAB_LIGHT, 'metal', 13, 1);
}

/** A bolted foot block; its outer face (away from the core) hazard-striped. */
function footBlock(c: PartsCtx, f: Pts, lamp: number): void {
  const { b, cx, cy } = frameOf(f);
  const out = sgn(cx), m = Math.min(b.w, b.h);
  slabPart(c, f, SLAB_LIGHT, 14);
  c.put(f, chamferBox(b.x + m * 0.2, b.y + m * 0.2, b.w - m * 0.4, b.h - m * 0.4, m * 0.12), SLAB_DARK, 'metal', 2, 1.5);
  for (const sy of [-1, 1]) hubIn(c, f, cx - out * m * 0.1, cy + sy * (b.h / 2 - m * 0.28), m * 0.14, SLAB_LIGHT, 16);
  const ex = out > 0 ? b.x + b.w - m * 0.18 : b.x + m * 0.06;
  c.put(f, chamferBox(ex, b.y + m * 0.25, m * 0.12, b.h - m * 0.5, m * 0.04), HAZARD, 'hazard', 15, 0.6);
  c.lamp(f, cx - out * m * 0.1, cy, m * 0.08, lamp);
}

function miner(c: PartsCtx): void {
  const p = c.parts;
  outrigger(c, p[1]!);
  footBlock(c, p[2]!, LAMP_AMBER);
  outrigger(c, p[3]!);
  footBlock(c, p[4]!, LAMP_WHITE);
  gaugeHouse(c, p[5]!, 91);
}

// ── Reclaimer: four grab jaws (two each end), a bin gauge ──────────────────

/** A grab jaw: a crane-yellow arm with its outer far corner cut, a pin hub
 *  at the root, a ram along it, serrated teeth on the edge facing its
 *  partner and a hazard band at the tip. */
function jaw(c: PartsCtx, f: Pts): void {
  const { b, cx, cy } = frameOf(f);
  const out = sgn(cx), side = sgn(cy), h = b.h;
  const x0 = b.x, x1 = b.x + b.w, y0 = b.y, y1 = b.y + b.h;
  const xo = out > 0 ? x1 : x0, xi = out > 0 ? x0 : x1;
  const yAway = side > 0 ? y1 : y0, yNear = side > 0 ? y0 : y1;
  const cut = h * 0.6;
  const arm: Pt[] = [[xi, yNear], [xo, yNear], [xo, yAway - side * cut], [xo - out * cut, yAway], [xi, yAway]];
  c.put(f, arm, CRANE, 'metal', 14, 2, { seams: 14, seamAngle: 0 });
  const tip = chamferBox(out > 0 ? xo - h * 0.9 : xo + h * 0.6, b.y + h * 0.15, h * 0.3, h * 0.55, 1);
  c.put(f, tip, HAZARD, 'hazard', 15, 0.6);
  for (let k = 0; k < 4; k++) {
    const tx = xo - out * (h * 1.3 + k * h * 0.4);
    c.put(f, [[tx - h * 0.14, yNear - side * 1], [tx + h * 0.14, yNear - side * 1], [tx, yNear - side * h * 0.3]] as Pt[], SLAB_LIGHT, 'metal', 16, 0.5);
  }
  const hx = xi + out * h * 0.5;
  c.put(f, strip([hx, cy], [xo - out * h * 1.4, cy], h * 0.2), STEEL, 'metal', 17, 0.8);
  hubIn(c, f, hx, cy, h * 0.36, SLAB_LIGHT, 18);
}

function reclaimer(c: PartsCtx): void {
  for (let i = 1; i <= 4; i++) jaw(c, c.parts[i]!);
  gaugeHouse(c, c.parts[5]!, 93);
}

// ── Wedges (the one-hex designs' top and bottom corners) ───────────────────

/** A wedge's facts: which side of the core it is on (pixi y sign), its near
 *  edge (facing the core) and far edge y. */
function wedgeOf(f: Pts): { side: number; nearY: number; farY: number; b: ReturnType<typeof polyBounds> } {
  const b = polyBounds(f), side = sgn(centroid(f)[1]);
  return { b, side, nearY: side < 0 ? b.y + b.h : b.y, farY: side < 0 ? b.y : b.y + b.h };
}

/** The wedge band between `t0` and `t1` (fractions from the near edge),
 *  pulled in so it sits clear of the wedge edges. */
function wedgeBand(f: Pts, t0: number, t1: number, k = 0.94): Pt[] {
  const { nearY, farY } = wedgeOf(f);
  const ya = nearY + (farY - nearY) * t0, yb = nearY + (farY - nearY) * t1;
  const band = stripe(f, Math.PI / 2, (ya + yb) / 2, Math.abs(yb - ya));
  return band.length >= 3 ? shrink(band, k) : [];
}

/** Assembly intake racks: a steel wedge, three rows of parts bins with
 *  stacked crates, three stock-bar gauges in the middle, a hazard lip on
 *  the core side, a worn stripe and lamps. */
function intakeRacks(c: PartsCtx, f: Pts): void {
  const { b, side, nearY, farY } = wedgeOf(f);
  slabPart(c, f, SLAB, 18, Math.PI / 2);
  const r = rng(c.seed * 7243 + 5);
  for (const [t0, t1] of [[0.14, 0.36], [0.42, 0.64], [0.7, 0.88]] as const) {
    const row = wedgeBand(f, t0, t1);
    if (row.length < 3) continue;
    c.put(f, row, SLAB_DARK, 'metal', 3, 1.5, { seams: 22, seamAngle: 0 });
    const rb = polyBounds(row);
    for (let x = rb.x + 18; x < rb.x + rb.w - 30; x += 30 + r() * 10) {
      c.put(f, chamferBox(x, rb.y + rb.h * 0.2, 22, rb.h * 0.6, 3), CONTAINERS[Math.floor(r() * CONTAINERS.length)]!, 'metal', 8 + r() * 6, 1.2, { seams: 5, seamAngle: 0 });
    }
  }
  const gw = b.w * 0.09, gy = Math.min(nearY, farY) + (side < 0 ? b.h * 0.33 : b.h * 0.13);
  for (const k of [-1, 0, 1]) gaugeIn(c, f, k * b.w * 0.14 - gw / 2, gy, gw, b.h * 0.53, SLAB_LIGHT, GAUGE_DEAD, 20);
  hazardDashes(c, f, b.x + b.w * 0.15, nearY - (side < 0 ? 14 : -6), b.w * 0.7, 8, 19);
  c.worn(f, Math.PI / 2, farY - side * 14, 9, 61);
  c.sigil(f, -b.w * 0.3, nearY + side * b.h * 0.22, 16);
  for (const sx of [-1, 1]) c.lamp(f, sx * b.w * 0.14, farY - side * 10, 4, LAMP_AMBER);
}

/** The assembly output pad (a ZONE, not solid): a flat deck plate with a
 *  dashed hazard border, chevrons pointing out the way goods leave, and
 *  white edge lamps. */
function outputPad(c: PartsCtx, f: Pts): void {
  const { b, side, nearY, farY } = wedgeOf(f);
  c.put(f, f, 0x0d0e0f, 'metal', 2, 2, { seams: 30, seamAngle: 0 });
  for (let i = 0; i < f.length; i++) {
    for (let t = 0.04; t < 0.96; t += 0.16) c.put(f, edgeTrim(f, i, t, Math.min(0.96, t + 0.09), 3, 5), HAZARD, 'hazard', 1, 0.5);
  }
  const mid = (nearY + farY) / 2;
  for (let k = -1; k <= 1; k++) c.put(f, chevron(0, mid + side * k * b.h * 0.16, b.w * 0.18, b.h * 0.12, 6, side > 0 ? 1 : -1), STENCIL, 'mark', 0.5, 0.5);
  for (const [x, y] of shrink(f, 0.86)) c.lamp(f, x, y, 3.5, LAMP_WHITE);
}

/** Ore funnel hopper: a rusted wedge with horizontal plate seams, a sunken
 *  funnel narrowing toward the core, its mouth on the core side with the
 *  throat's work glow, a hazard rim, rivets and lamps. */
function funnelHopper(c: PartsCtx, f: Pts): void {
  const { b, side, nearY, farY } = wedgeOf(f);
  slabPart(c, f, HOPPER, 22, Math.PI / 2);
  c.put(f, shrink(f, 0.8), mixColor(HOPPER, SOOT, 0.45), 'metal', -6, 6);
  c.put(f, shrink(f, 0.56), SOOT, 'metal', -6, 4);
  const mw = b.w * 0.11, y1 = nearY - side * 6, y2 = nearY - side * b.h * 0.2;
  const mouth: Pt[] = side < 0 ? [[-mw, y2], [mw, y2], [mw * 0.5, y1], [-mw * 0.5, y1]] : [[-mw * 0.5, y1], [mw * 0.5, y1], [mw, y2], [-mw, y2]];
  c.put(f, mouth, SLAB_DARK, 'metal', 4, 2);
  c.put(f, chamferBox(-mw * 0.4, Math.min(y1, y2) + b.h * 0.05, mw * 0.8, b.h * 0.06, 2), c.live ? THROAT_LIT : GAUGE_DEAD, 'glow', -0.8, 1, { alpha: 0.85 });
  hazardDashes(c, f, b.x + b.w * 0.2, farY - (side < 0 ? -8 : 16), b.w * 0.6, 8, 24);
  rivetsIn(c, f, [b.x + b.w * 0.12, nearY - side * 8], [b.x + b.w * 0.88, nearY - side * 8], 14, 2);
  c.worn(f, Math.PI / 2, nearY - side * 22, 8, 63);
  for (const sx of [-1, 1]) c.lamp(f, sx * b.w * 0.36, nearY - side * 16, 4, LAMP_AMBER);
}

/** Sorted-ore bins: an ochre wedge split by two divider walls into three
 *  sunken bins heaped with ore, a level window over each. */
function oreBins(c: PartsCtx, f: Pts): void {
  const { b, side, nearY, farY } = wedgeOf(f);
  slabPart(c, f, BIN_TAN, 16, 0);
  const dx = b.w * 0.083;
  const regions = [clipHalf(f, 1, 0, -dx), clipHalf(clipHalf(f, 1, 0, dx), -1, 0, dx), clipHalf(f, -1, 0, -dx)];
  regions.forEach((reg, i) => {
    if (reg.length < 3) return;
    const pit = shrink(reg, 0.8);
    c.put(f, pit, SOOT, 'metal', -5, 3);
    const pb = polyBounds(pit);
    oreHeap(c, pit, pb.x, pb.y, pb.w, pb.h, 10, 40 + i);
  });
  for (const sx of [-1, 1]) c.put(f, strip([sx * dx, nearY - side * 4], [sx * dx, farY + side * 4], 10), SLAB_LIGHT, 'metal', 18, 1.5);
  const top = Math.min(nearY, farY) + (side > 0 ? 32 : b.h - 32 - b.h * 0.53);
  for (const [x, hk] of [[-b.w * 0.208, 0.35], [0, 0.53], [b.w * 0.208, 0.35]] as const) {
    gaugeIn(c, f, x - b.w * 0.028, side > 0 ? top : top + b.h * (0.53 - hk), b.w * 0.056, b.h * hk, SLAB_LIGHT, GAUGE_DEAD, 20);
  }
  c.worn(f, Math.PI / 2, farY - side * 12, 8, 64);
  c.sigil(f, -b.w * 0.2, farY - side * 30, 12);
}

function assemblyPlant(c: PartsCtx): void {
  intakeRacks(c, c.parts[1]!);
  for (const z of c.zones) outputPad(c, z);
}

function oreProcessing(c: PartsCtx): void {
  funnelHopper(c, c.parts[1]!);
  oreBins(c, c.parts[2]!);
}

// ── Deep core rig: three braced legs and feet, winch, pump, ore bin ────────

/** A round anchor foot inside the part: pad, sunken ring, bolt hubs on a
 *  ring, a centre pin and an amber lamp. */
function anchorFoot(c: PartsCtx, f: Pts): void {
  const { b, cx, cy } = frameOf(f);
  const r = Math.min(b.w, b.h) / 2;
  c.put(f, ngon(cx, cy, r * 0.97, 12, Math.PI / 12), SLAB_LIGHT, 'metal', 14, r * 0.12, { roof: [2, r * 0.15] });
  c.put(f, ngon(cx, cy, r * 0.68, 12, Math.PI / 12), SLAB_DARK, 'metal', 2, 2);
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    hubIn(c, f, cx + Math.cos(a) * r * 0.83, cy + Math.sin(a) * r * 0.83, r * 0.09, SLAB, 16);
  }
  hubIn(c, f, cx, cy, r * 0.26, SLAB, 18);
  c.lamp(f, cx, cy, r * 0.1, LAMP_AMBER);
}

/** A braced leg along the quad's long axis (between its two short edges'
 *  midpoints): an under-plate and a lattice girder. */
function bracedLeg(c: PartsCtx, f: Pts): void {
  let s = 0;
  const len = (i: number): number => Math.hypot(f[(i + 1) % 4]![0] - f[i]![0], f[(i + 1) % 4]![1] - f[i]![1]);
  if (len(1) < len(0)) s = 1;
  const mid = (i: number): Pt => [(f[i]![0] + f[(i + 1) % 4]![0]) / 2, (f[i]![1] + f[(i + 1) % 4]![1]) / 2];
  const a = mid(s), b = mid(s + 2), w = len(s);
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
  const pull = w * 0.2;
  c.put(f, shrink(f, 0.9), SLAB_DARK, 'metal', 5, 1.5);
  trussIn(c, f, [a[0] + ux * pull, a[1] + uy * pull], [b[0] - ux * pull, b[1] - uy * pull], w * 0.78, STEEL, 12);
}

/** The winch house: a rusted slab, the cable drum across its top end and
 *  the string's tension gauge (a tall level window) down its middle. */
function winchHouse(c: PartsCtx, f: Pts): void {
  const { b } = frameOf(f);
  slabPart(c, f, HOPPER, 22, Math.PI / 2);
  const dy = b.y + b.h * 0.075;
  c.put(f, strip([b.x + b.w * 0.14, dy], [b.x + b.w * 0.86, dy], b.h * 0.09), STEEL, 'metal', 26, 1.5, { seams: 4, seamAngle: 0 });
  for (const x of [b.x + b.w * 0.12, b.x + b.w * 0.88]) hubIn(c, f, x, dy, b.h * 0.05, SLAB_LIGHT, 27);
  gaugeIn(c, f, b.x + b.w * 0.33, b.y + b.h * 0.15, b.w * 0.34, b.h * 0.7, SLAB_LIGHT, GAUGE_DEAD, 24);
  c.worn(f, 0, b.x + b.w * 0.14, 8, 65);
  rivetsIn(c, f, [b.x + b.w * 0.85, b.y + b.h * 0.2], [b.x + b.w * 0.85, b.y + b.h * 0.9], 14, 2);
}

/** The drill-coolant pump tank: a teal drum with a bolt ring, a pipe stub
 *  toward the derrick and a hatch hub on top. */
function pumpTank(c: PartsCtx, f: Pts): void {
  const { b, cx, cy } = frameOf(f);
  const r = Math.min(b.w, b.h) / 2;
  const toward = -sgn(cx);
  c.put(f, strip([cx, cy], [toward > 0 ? b.x + b.w - 2 : b.x + 2, cy], r * 0.28), STEEL, 'metal', 12, 1);
  c.put(f, ngon(cx, cy, r * 0.86, 16), TEAL, 'metal', 26, r * 0.12, { roof: [3, r * 0.2], seams: 18, seamAngle: Math.PI / 2 });
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    c.put(f, ngon(cx + Math.cos(a) * r * 0.72, cy + Math.sin(a) * r * 0.72, 2.2, 6), RIVET, 'metal', 28, 0.6);
  }
  hubIn(c, f, cx, cy, r * 0.28, SLAB_LIGHT, 30);
  c.sigil(f, cx, cy + r * 0.45, r * 0.16);
}

/** The ore bin: a raised slab with a sunken ore pit and its level window on
 *  the outer face. */
function rigOreBin(c: PartsCtx, f: Pts): void {
  const { b, cy } = frameOf(f);
  const out = sgn(cy);
  slabPart(c, f, SLAB, 18, 0);
  const py = out > 0 ? b.y + b.h * 0.12 : b.y + b.h * 0.36;
  const pit = chamferBox(b.x + b.w * 0.1, py, b.w * 0.8, b.h * 0.52, 6);
  c.put(f, pit, SOOT, 'metal', -5, 3);
  oreHeap(c, pit, b.x + b.w * 0.12, py + 2, b.w * 0.76, b.h * 0.48, 12, 71);
  gaugeIn(c, f, b.x + b.w * 0.2, out > 0 ? b.y + b.h * 0.7 : b.y + b.h * 0.06, b.w * 0.6, b.h * 0.24, SLAB_LIGHT, GAUGE_DEAD, 20);
}

function deepCoreRig(c: PartsCtx): void {
  const p = c.parts;
  for (const i of [7, 8, 9]) bracedLeg(c, p[i]!);
  for (const i of [1, 2, 3]) anchorFoot(c, p[i]!);
  winchHouse(c, p[4]!);
  pumpTank(c, p[5]!);
  rigOreBin(c, p[6]!);
}

/** The polygon parts drawers by kind (the gauge collector, structurePartsGauges.ts, reruns them). */
export const HEAVY_POLY_PARTS: Readonly<Partial<Record<StructureKindId, PolyPartsDrawer>>> = {
  miner,
  reclaimer,
  assembly_plant: assemblyPlant,
  ore_processing_complex: oreProcessing,
  deep_core_rig: deepCoreRig,
};

/** Parts drawers by kind, for the one parts seam (`withCoreParts`): the
 *  miner and reclaimer wrap their style C core, the rest the rect plan. */
export const HEAVY_PARTS: Readonly<Partial<Record<StructureKindId, (c: StyleCtx) => void>>> = {
  miner: polyParts('miner', miner),
  reclaimer: polyParts('reclaimer', reclaimer),
  assembly_plant: polyParts('assembly_plant', assemblyPlant),
  ore_processing_complex: polyParts('ore_processing_complex', oreProcessing),
  deep_core_rig: polyParts('deep_core_rig', deepCoreRig),
};
