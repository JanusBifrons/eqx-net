/**
 * Structure shapes parts art, heavy industry + mining (S4 live kinds), drawn
 * to the approved `fp11.json` designs (diag/structure-shapes/outline-check/
 * design): the miner's two capsule pods on lattice arms and its bin gauge;
 * the reclaimer's four flat wing pods and bin gauge; the assembly plant's
 * top tank and left level gauge on stubs and its dashed output bay (right);
 * the ore complex's ribbed copper tank (top), and below it the lattice
 * column to the lower tank and the small gauge on its stub; the deep core
 * rig's capsule pods on lattice arms, capsule sensor (top), copper tank and
 * gauge (bottom). Every plate is placed from its part's own polygon
 * (`structureParts`, `PartsCtx.parts`), never a hard-coded coordinate; the
 * part index order is the B table's (core, boxes). Machined finish: slab
 * housings, bevels, seams, rivets, hazard dashes, worn stripes and lamps.
 * Gauge glass is baked dead: the level it shows is live state
 * (structurePartsGauges.ts).
 */
import {
  HAZARD, LAMP_AMBER, LAMP_WHITE, RIVET, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, STEEL,
  chamferBox, edgeTrim, mixColor, polyBounds, strip,
  type Pts, type StyleCtx,
} from './structureStyleKit.js';
import type { StructureKindId } from '../../../shared-types/structureKinds.js';
import {
  gaugeIn, hazardDashes, hubIn, rivetsIn, shrink, slabPart, trussIn, polyParts, type PartsCtx, type PolyPartsDrawer,
} from './structurePartsKit.js';

/** Dead gauge glass (amber level windows). */
const GAUGE_DEAD = 0x2a1a10;
/** The design's slate-blue tank and sensor shell, machined down. */
const SHELL_BLUE = mixColor(0x4a5672, SLAB, 0.3);
/** The design's pale capsule pods and wing plates, machined down. */
const POD_GREY = mixColor(0x8a96aa, SLAB, 0.38);
/** The design's copper tanks (ore complex, rig), machined down. */
const COPPER = mixColor(0xb86a3a, SLAB, 0.3);
/** The lattice arms: pale rails and an olive X lace (the design's). */
const RAIL = mixColor(0x8a96aa, SLAB, 0.45);
const LACE = mixColor(HAZARD, SLAB, 0.15);

const sgn = (v: number): number => (v < 0 ? -1 : 1);

/** A part's centre and bounds. */
function frameOf(f: Pts): { b: ReturnType<typeof polyBounds>; cx: number; cy: number } {
  const b = polyBounds(f);
  return { b, cx: b.x + b.w / 2, cy: b.y + b.h / 2 };
}

/** The deck lip a housing stands on (lift 4, under the stud audit's raised
 *  line, like the power family's): its raised art steps in by `LIP`, so a
 *  cable stud on the part's outer face sits on the lip, never under a slab.
 *  Returns the part's box stepped in by `LIP` (the housing's frame). */
const LIP = 7;
function deckLip(c: PartsCtx, f: Pts): Pts {
  const { b } = frameOf(f);
  c.put(f, f, SLAB_DARK, 'metal', 4, 2);
  return chamferBox(b.x + LIP, b.y + LIP, b.w - 2 * LIP, b.h - 2 * LIP, 1);
}

/** A gauge housing filling part `f`: slab, rivets, a level window (along the
 *  part's long axis: cells left to right, or bottom up when tall). */
function gaugeHouse(c: PartsCtx, part: Pts, salt: number): void {
  const f = deckLip(c, part);
  const { b } = frameOf(f);
  const tall = b.h > b.w;
  slabPart(c, f, SLAB, 16, tall ? 0 : Math.PI / 2);
  if (tall) gaugeIn(c, f, b.x + b.w * 0.2, b.y + b.h * 0.12, b.w * 0.6, b.h * 0.76, SLAB_LIGHT, GAUGE_DEAD, 18);
  else gaugeIn(c, f, b.x + b.w * 0.12, b.y + b.h * 0.2, b.w * 0.76, b.h * 0.6, SLAB_LIGHT, GAUGE_DEAD, 18);
  const m = Math.min(b.w, b.h);
  rivetsIn(c, f, [b.x + m * 0.14, b.y + 4], [b.x + b.w - m * 0.14, b.y + 4], 10, 1.6);
  c.worn(f, Math.PI / 2, b.y + b.h - 5, 4, salt);
}

/** A capsule in a housing filling part `f`: a slab housing, a dark collar, a
 *  chamfered shell (along the part's long axis) with a lit top edge; `slot`:
 *  a dark slot down its middle; `ribs`: that many dark bands across it.
 *  Returns the shell's box. */
function capsule(c: PartsCtx, part: Pts, body: number, lift: number, salt: number, slot: boolean, ribs = 0): { x: number; y: number; w: number; h: number } {
  const f = deckLip(c, part);
  const { b, cx, cy } = frameOf(f);
  const m = Math.min(b.w, b.h), along = b.w >= b.h;
  slabPart(c, f, SLAB, lift - 6, along ? Math.PI / 2 : 0);
  const ix = b.x + m * 0.13, iy = b.y + m * 0.13, iw = b.w - m * 0.26, ih = b.h - m * 0.26;
  c.put(f, chamferBox(ix, iy, iw, ih, Math.min(iw, ih) * 0.3), SLAB_DARK, 'metal', lift - 2, 2);
  const s = { x: ix + m * 0.05, y: iy + m * 0.05, w: iw - m * 0.1, h: ih - m * 0.1 };
  const sm = Math.min(s.w, s.h);
  c.put(f, chamferBox(s.x, s.y, s.w, s.h, sm * 0.3), body, 'metal', lift, Math.max(2, sm * 0.06), { roof: [3, sm * 0.1], seams: Math.max(12, sm * 0.4), seamAngle: along ? 0 : Math.PI / 2 });
  const hi = mixColor(body, LAMP_WHITE, 0.35);
  if (along) c.put(f, strip([s.x + sm * 0.35, s.y + sm * 0.12], [s.x + s.w - sm * 0.35, s.y + sm * 0.12], Math.max(2, sm * 0.05)), hi, 'mark', 0.3, 0.3);
  else c.put(f, strip([s.x + sm * 0.12, s.y + sm * 0.35], [s.x + sm * 0.12, s.y + s.h - sm * 0.35], Math.max(2, sm * 0.05)), hi, 'mark', 0.3, 0.3);
  if (slot) {
    const t = Math.max(3, sm * 0.08);
    if (along) c.put(f, strip([s.x + sm * 0.3, cy], [s.x + s.w - sm * 0.3, cy], t), SOOT, 'metal', lift + 2, 0.6);
    else c.put(f, strip([cx, s.y + sm * 0.3], [cx, s.y + s.h - sm * 0.3], t), SOOT, 'metal', lift + 2, 0.6);
  }
  for (let k = 0; k < ribs; k++) {
    const t = (k + 1) / (ribs + 1), w = Math.max(3, sm * 0.07);
    if (along) {
      const x = s.x + s.w * (0.18 + 0.64 * t);
      c.put(f, strip([x, s.y + s.h * 0.25], [x, s.y + s.h * 0.75], w), mixColor(body, SOOT, 0.7), 'metal', lift + 2, 0.6);
    } else {
      const y = s.y + s.h * (0.18 + 0.64 * t);
      c.put(f, strip([s.x + s.w * 0.25, y], [s.x + s.w * 0.75, y], w), mixColor(body, SOOT, 0.7), 'metal', lift + 2, 0.6);
    }
  }
  if (along) rivetsIn(c, f, [b.x + m * 0.3, b.y + b.h - m * 0.06], [b.x + b.w - m * 0.3, b.y + b.h - m * 0.06], 14, 1.8);
  else rivetsIn(c, f, [b.x + b.w - m * 0.06, b.y + m * 0.3], [b.x + b.w - m * 0.06, b.y + b.h - m * 0.3], 14, 1.8);
  c.worn(f, along ? Math.PI / 2 : 0, along ? b.y + m * 0.06 : b.x + m * 0.06, Math.max(3, m * 0.05), salt);
  return s;
}

/** A lattice arm along the part's long axis: a dark under-plate, an olive
 *  X-braced girder between two pale rails, and a bolt hub at each end. */
function latticeArm(c: PartsCtx, f: Pts): void {
  const { b, cx, cy } = frameOf(f);
  const along = b.w >= b.h, m = Math.min(b.w, b.h);
  c.put(f, chamferBox(b.x + 1, b.y + 1, b.w - 2, b.h - 2, m * 0.1), SLAB_DARK, 'metal', 5, 1.5);
  const e = Math.max(4, m * 0.06);
  const a: [number, number] = along ? [b.x + e, cy] : [cx, b.y + e];
  const z: [number, number] = along ? [b.x + b.w - e, cy] : [cx, b.y + b.h - e];
  trussIn(c, f, a, z, m * 0.68, LACE, 10);
  for (const s of [-1, 1]) {
    const o = s * m * 0.34;
    const p: [number, number] = along ? [a[0], cy + o] : [cx + o, a[1]];
    const q: [number, number] = along ? [z[0], cy + o] : [cx + o, z[1]];
    c.put(f, strip(p, q, m * 0.12), RAIL, 'metal', 13, 1.2);
  }
}

/** A plain stub joining a part to the core: a slab with a conduit down it. */
function stubPlate(c: PartsCtx, part: Pts): void {
  const f = deckLip(c, part);
  const { b, cx, cy } = frameOf(f);
  const along = b.w >= b.h, m = Math.min(b.w, b.h);
  slabPart(c, f, SLAB_DARK, 8, along ? Math.PI / 2 : 0);
  const p: [number, number] = along ? [b.x + 4, cy] : [cx, b.y + 4];
  const q: [number, number] = along ? [b.x + b.w - 4, cy] : [cx, b.y + b.h - 4];
  c.put(f, strip(p, q, m * 0.22), STEEL, 'metal', 10, 1);
}

/** A flat wing pod (the reclaimer): a housing slab, a pale chamfered plate
 *  with a lit top edge, a hazard band at the outer end. */
function wingPod(c: PartsCtx, part: Pts): void {
  const f = deckLip(c, part);
  const { b, cx } = frameOf(f);
  const m = b.h, out = sgn(cx);
  slabPart(c, f, SLAB, 12, Math.PI / 2);
  const ix = b.x + m * 0.14, iy = b.y + m * 0.16, iw = b.w - m * 0.28, ih = b.h - m * 0.32;
  c.put(f, chamferBox(ix, iy, iw, ih, ih * 0.35), POD_GREY, 'metal', 16, 1.5, { seams: 18, seamAngle: 0 });
  c.put(f, strip([ix + ih * 0.5, iy + ih * 0.16], [ix + iw - ih * 0.5, iy + ih * 0.16], 2), mixColor(POD_GREY, LAMP_WHITE, 0.35), 'mark', 0.3, 0.3);
  const hx = out > 0 ? b.x + b.w - m * 0.12 : b.x + m * 0.04;
  c.put(f, chamferBox(hx, b.y + m * 0.24, m * 0.08, b.h - m * 0.48, 1), HAZARD, 'hazard', 14, 0.6);
}

// ── Miner: two capsule pods on lattice arms, a bin gauge on top ────────────

function miner(c: PartsCtx): void {
  const p = c.parts;
  latticeArm(c, p[1]!);
  capsule(c, p[2]!, POD_GREY, 18, 81, false);
  latticeArm(c, p[3]!);
  capsule(c, p[4]!, POD_GREY, 18, 82, false);
  for (const i of [2, 4]) {
    const { b, cx } = frameOf(p[i]!);
    c.lamp(p[i]!, cx, b.y + b.h * 0.1, 3, i === 2 ? LAMP_AMBER : LAMP_WHITE);
  }
  gaugeHouse(c, p[5]!, 91);
}

// ── Reclaimer: four flat wing pods (two each side), a bin gauge ────────────

function reclaimer(c: PartsCtx): void {
  for (let i = 1; i <= 4; i++) wingPod(c, c.parts[i]!);
  gaugeHouse(c, c.parts[5]!, 93);
}

// ── Assembly plant: top tank and left gauge on stubs, output bay (right) ───

/** The assembly output bay (a ZONE, not solid): a flat dark deck plate with
 *  a dashed hazard border and white corner lamps. */
function outputBay(c: PartsCtx, f: Pts): void {
  c.put(f, f, 0x0d0e0f, 'metal', 2, 2, { seams: 30, seamAngle: 0 });
  const inner = shrink(f, 0.9);
  for (let i = 0; i < inner.length; i++) {
    const a = inner[i]!, z = inner[(i + 1) % inner.length]!;
    const len = Math.hypot(z[0] - a[0], z[1] - a[1]);
    const n = Math.max(1, Math.round(len / 28));
    for (let k = 0; k < n; k++) c.put(f, edgeTrim(inner, i, (k + 0.2) / n, (k + 0.8) / n, 0, 6), HAZARD, 'hazard', 1, 0.5);
  }
  for (const [x, y] of shrink(f, 0.8)) c.lamp(f, x, y, 3.5, LAMP_WHITE);
}

function assemblyPlant(c: PartsCtx): void {
  const p = c.parts;
  stubPlate(c, p[2]!);
  stubPlate(c, p[4]!);
  const s = capsule(c, p[1]!, SHELL_BLUE, 22, 61, true);
  c.sigil(p[1]!, s.x + s.w * 0.15, s.y + s.h * 0.5, 12);
  gaugeHouse(c, p[3]!, 62);
  const g = frameOf(p[3]!);
  c.lamp(p[3]!, g.cx, g.b.y + g.b.h * 0.06, 3.5, LAMP_AMBER);
  for (const z of c.zones) outputBay(c, z);
}

// ── Ore complex: ribbed tank on top; lattice column, tank and gauge below ──

/** The lattice column under the core: a plain stub above, an X-braced
 *  girder box (across) at its foot where it meets the lower tank. */
function latticeColumn(c: PartsCtx, part: Pts): void {
  const f = deckLip(c, part);
  const { b } = frameOf(f);
  slabPart(c, f, SLAB_DARK, 8, 0);
  const y0 = b.y + b.h * 0.56, h = b.h * 0.34;
  c.put(f, chamferBox(b.x + 4, y0, b.w - 8, h, 3), SLAB_DARK, 'metal', 9, 1.2);
  trussIn(c, f, [b.x + 6, y0 + h / 2], [b.x + b.w - 6, y0 + h / 2], h * 0.8, LACE, 11);
  for (const y of [y0 + h * 0.1, y0 + h * 0.9]) c.put(f, strip([b.x + 6, y], [b.x + b.w - 6, y], h * 0.12), RAIL, 'metal', 13, 1);
  hazardDashes(c, f, b.x + b.w * 0.15, b.y + 6, b.w * 0.7, 6, 10);
}

function oreProcessing(c: PartsCtx): void {
  const p = c.parts;
  stubPlate(c, p[2]!);
  stubPlate(c, p[5]!);
  const top = capsule(c, p[1]!, COPPER, 22, 63, false, 4);
  for (const sx of [-1, 1]) c.lamp(p[1]!, top.x + top.w / 2 + sx * top.w * 0.46, top.y + top.h / 2, 3.5, LAMP_AMBER);
  latticeColumn(c, p[3]!);
  const low = capsule(c, p[4]!, COPPER, 20, 64, false);
  c.sigil(p[4]!, low.x + low.w * 0.8, low.y + low.h * 0.5, 12);
  gaugeHouse(c, p[6]!, 65);
}

// ── Deep core rig: capsule pods on lattice arms, sensor, tank and gauge ────

function deepCoreRig(c: PartsCtx): void {
  const p = c.parts;
  latticeArm(c, p[1]!);
  latticeArm(c, p[3]!);
  for (const i of [2, 4]) {
    const s = capsule(c, p[i]!, POD_GREY, 20, 70 + i, false);
    c.lamp(p[i]!, s.x + s.w / 2, s.y + s.h * 0.08, 3.5, i === 2 ? LAMP_AMBER : LAMP_WHITE);
  }
  const top = capsule(c, p[5]!, SHELL_BLUE, 22, 75, true);
  hubIn(c, p[5]!, top.x + top.w * 0.06, top.y + top.h / 2, 5, SLAB_LIGHT, 26);
  hubIn(c, p[5]!, top.x + top.w * 0.94, top.y + top.h / 2, 5, SLAB_LIGHT, 26);
  const tank = capsule(c, p[6]!, COPPER, 20, 76, false, 3);
  c.sigil(p[6]!, tank.x + tank.w * 0.5, tank.y + tank.h * 0.78, 10);
  gaugeHouse(c, p[7]!, 77);
  const g = frameOf(p[7]!);
  c.put(p[7]!, chamferBox(g.b.x + g.b.w * 0.2, g.b.y + g.b.h - 10, g.b.w * 0.6, 5, 1), RIVET, 'metal', 19, 0.5);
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
