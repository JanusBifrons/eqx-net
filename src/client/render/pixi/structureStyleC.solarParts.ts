/**
 * The Solar's option-B parts (structure shapes, round 11 board, `fp11.json`)
 * in style C, around the array (`structureStyleC.power.ts` `solarArray`).
 *  - Core: today's 700 × 300 array drawn whole, then scaled to the core part
 *    (`drawScaled`, by `SOLAR_ARRAY_SCALE`, the shape's `coreScale`), so its
 *    pedestals stay on the tracker rig's (scaled) anchors.
 *  - Side panel wings (game ±x): fixed photovoltaic slabs, a pale-blue glass
 *    panel in a rounded gunmetal frame, under a dark lattice (two rails, the
 *    rungs across them), a bright lip on the outer edge.
 *  - Spine (two halves, gauge to core and core to inverter) and arms (wing to
 *    core end): dark seamed walkways joining the parts into one building,
 *    drawn before the core (`drawSolarLinks`) so the core and the end parts
 *    cover their overlaps.
 *  - Inverter (Pixi +y): a vented cabinet with a lit readout port.
 *  - Output gauge (Pixi -y): a row of amber cells, lit to the board's 85 %.
 * Every part is placed from its own geometry (`partsPx('solar')`), never a
 * copy of its coordinates; every slab is inset from its part's edge (a poly
 * must fit inside one part). Bake-time only: nothing per frame.
 */
import {
  DECK, LAMP_AMBER, LAMP_WHITE, RIVET, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, chamferBox, core, glow, lamp, partsPx,
  poly, polyBounds, rivets, scalePts, stripe, wornStripe, type PolyOp, type Pts, type StyleBand, type StyleCtx,
  type StyleSigilSlot,
} from './structureStyleKit.js';

/** The wings' glass and the lattice over it. */
export const SOLAR_WING_GLASS = 0x7ea6e2;
export const SOLAR_WING_LATTICE = 0x26344a;
const WING_RIM = 0xb4cdf0;
/** Lattice rungs per wing (the rails are two). */
export const SOLAR_WING_RUNGS = 9;
const WING_LIP = 0xa3acb5;
const WING_FRAME = 0x2a2f35;
/** The inverter's readout port, live and dark (as the array's cabinets). */
const PORT_LIVE = 0x7fd4ff;
const PORT_DEAD = 0x142430;
/** The output gauge's cells: lit amber, dark glass. */
export const SOLAR_GAUGE_LIT = 0xffb547;
const GAUGE_DARK = 0x24180c;
/** Gauge cells, and how many are lit (the board's 0.85 fill). */
export const SOLAR_GAUGE_CELLS = 10;
export const SOLAR_GAUGE_LIT_CELLS = 8;

type Box = { x: number; y: number; w: number; h: number };

/** The Solar's extra parts (Pixi bounds), by role. Built once. */
export interface SolarParts { wings: readonly Box[]; inverter: Box; gauge: Box; spine: readonly Box[]; arms: readonly Box[] }
let parts: SolarParts | null = null;

/** The Solar's parts other than the core (the one around the centre):
 *  beside it the wings (slender, tall) and the arms (stubby); along y the
 *  inverter (Pixi +y) and the gauge (-y), the farthest part each way, with
 *  the spine halves between them and the core. */
export function solarParts(): SolarParts {
  if (parts !== null) return parts;
  const wings: Box[] = [], arms: Box[] = [], down: Box[] = [], up: Box[] = [];
  for (const pts of partsPx('solar')) {
    const b = polyBounds(pts);
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    if (b.x < 0 && b.x + b.w > 0 && b.y < 0 && b.y + b.h > 0) continue; // the core
    if (Math.abs(cx) > Math.abs(cy)) (b.h > 2 * b.w ? wings : arms).push(b);
    else (cy > 0 ? down : up).push(b);
  }
  const far = (bs: Box[]): Box | undefined => [...bs].sort((a, b) => Math.abs(b.y + b.h / 2) - Math.abs(a.y + a.h / 2))[0];
  const inverter = far(down), gauge = far(up);
  if (inverter === undefined || gauge === undefined || wings.length !== 2 || arms.length !== 2 || down.length !== 2 || up.length !== 2) {
    throw new Error('solar parts: unexpected option-B shape');
  }
  const spine = [...up, ...down].filter((b) => b !== inverter && b !== gauge);
  parts = Object.freeze({ wings: Object.freeze(wings), inverter, gauge, spine: Object.freeze(spine), arms: Object.freeze(arms) });
  return parts;
}

/** Run `draw` on a copy of `c`, then push everything it drew scaled by `k`
 *  about the centre (plan extents, bevels, seams, roof runs, lamps, sigils,
 *  bands; heights stay). Its polys fit-check against the unscaled frame, so
 *  scaled they fit the frame scaled by `k` (the Solar's core part). */
export function drawScaled(c: StyleCtx, k: number, draw: (c: StyleCtx) => void): void {
  const polys: PolyOp[] = [], sigils: StyleSigilSlot[] = [], bands: StyleBand[] = [];
  const lit = (x: number, y: number, r: number, color: number): void => c.lit(x * k, y * k, r * k, color);
  draw({ ...c, polys, sigils, bands, lit });
  for (const p of polys) {
    const q: PolyOp = { ...p, pts: scalePts(p.pts, k), bevel: p.bevel * k };
    if (p.roof) q.roof = [p.roof[0], p.roof[1] * k];
    if (p.seams !== undefined) q.seams = p.seams * k;
    c.polys.push(q);
  }
  for (const s of sigils) c.sigils.push({ ...s, x: s.x * k, y: s.y * k, r: s.r * k });
  for (const b of bands) {
    const q: StyleBand = { x: b.x * k, y: b.y * k, w: b.w * k, h: b.h * k };
    if (b.pts) q.pts = scalePts(b.pts, k);
    c.bands.push(q);
  }
}

/** A part's deck plate and base slab, `inset` in from its edge. */
function shell(c: StyleCtx, b: Box, color: number, inset: number, seamAngle: number): Pts {
  poly(c, chamferBox(b.x + 1, b.y + 1, b.w - 2, b.h - 2, 10), DECK, 'metal', 4, 3, { seams: 32, seamAngle });
  return core(c, chamferBox(b.x + inset, b.y + inset, b.w - 2 * inset, b.h - 2 * inset, 12), color, 16, seamAngle);
}

/** A side panel wing: frame slab, a pale glass panel (rounded corners: a
 *  deep chamfer) with a pale rim, the dark lattice over it (two rails, the
 *  rungs across them), the lip on its outer edge, rivets down its inner
 *  edge, lamps at its outer corners. */
function wing(c: StyleCtx, b: Box, salt: number): void {
  const out = b.x > 0 ? 1 : -1;
  const slab = shell(c, b, WING_FRAME, 8, Math.PI / 2);
  const sb = polyBounds(slab);
  const m = 12, gx = sb.x + m, gy = sb.y + m, gw = sb.w - 2 * m, gh = sb.h - 2 * m;
  poly(c, chamferBox(gx, gy, gw, gh, 22), WING_RIM, 'metal', 2, 1);
  poly(c, chamferBox(gx + 4, gy + 4, gw - 8, gh - 8, 19), SOLAR_WING_GLASS, 'metal', 2.5, 1.2);
  const rail = 6, rung = 5, ry0 = gy + 18, ry1 = gy + gh - 18;
  for (const f of [0.3, 0.7]) {
    poly(c, chamferBox(gx + gw * f - rail / 2, ry0, rail, ry1 - ry0, 1), SOLAR_WING_LATTICE, 'metal', 3, 0.6);
  }
  const rx0 = gx + gw * 0.18, rx1 = gx + gw * 0.82;
  for (let j = 0; j < SOLAR_WING_RUNGS; j++) {
    const y = ry0 + 10 + (j * (ry1 - ry0 - 20)) / (SOLAR_WING_RUNGS - 1);
    poly(c, chamferBox(rx0, y - rung / 2, rx1 - rx0, rung, 1), SOLAR_WING_LATTICE, 'metal', 3, 0.6);
  }
  const lipX = out > 0 ? sb.x + sb.w - 6 : sb.x + 2;
  poly(c, chamferBox(lipX, sb.y + 14, 4, sb.h - 28, 1), WING_LIP, 'metal', 3, 0.6);
  const inX = out > 0 ? b.x + 4 : b.x + b.w - 4;
  rivets(c, [inX, b.y + 24], [inX, b.y + b.h - 24], 22);
  wornStripe(c, slab, 0, out > 0 ? sb.x + 5 : sb.x + sb.w - 5, 6, salt);
  const lx = out > 0 ? b.x + b.w - 16 : b.x + 16;
  for (const ly of [b.y + 16, b.y + b.h - 16]) lamp(c, lx, ly, 3.5, LAMP_AMBER);
}

/** The inverter: a vented cabinet, a lit readout port, corner lamps. */
function inverter(c: StyleCtx, b: Box): void {
  const slab = shell(c, b, SLAB, 9, 0);
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  for (let k = -7; k <= 7; k++) {
    if (Math.abs(k) <= 1) continue; // the port's column
    poly(c, scalePts(stripe(slab, 0, cx + k * 16, 4), 1, 0.7, cx, cy), SOOT, 'metal', 2, 0.6);
  }
  poly(c, chamferBox(cx - 22, cy - 34, 44, 68, 6), SLAB_DARK, 'metal', 6, 1.5);
  glow(c, chamferBox(cx - 10, cy - 26, 20, 52, 3), c.live ? PORT_LIVE : PORT_DEAD, 0.85);
  wornStripe(c, slab, Math.PI / 2, b.y + 16, 6, 47);
  rivets(c, [b.x + 24, b.y + b.h - 5], [b.x + b.w - 24, b.y + b.h - 5], 16);
  lamp(c, b.x + 18, b.y + 18, 3.5, LAMP_AMBER);
  lamp(c, b.x + b.w - 18, b.y + 18, 3.5, LAMP_AMBER);
  lamp(c, cx, b.y + b.h - 18, 3, LAMP_WHITE);
}

/** The output gauge: a dark window of cells, the first lit amber. */
function gauge(c: StyleCtx, b: Box): void {
  shell(c, b, SLAB_LIGHT, 8, 0);
  const wx = b.x + 22, wy = b.y + 24, ww = b.w - 44, wh = b.h - 48;
  poly(c, chamferBox(wx, wy, ww, wh, 6), SLAB_DARK, 'metal', 4, 1.5);
  const gap = 4, cw = (ww - 12 - gap * (SOLAR_GAUGE_CELLS - 1)) / SOLAR_GAUGE_CELLS;
  for (let i = 0; i < SOLAR_GAUGE_CELLS; i++) {
    const on = c.live && i < SOLAR_GAUGE_LIT_CELLS;
    glow(c, chamferBox(wx + 6 + i * (cw + gap), wy + 6, cw, wh - 12, 2), on ? SOLAR_GAUGE_LIT : GAUGE_DARK, on ? 0.9 : 0.6);
  }
  rivets(c, [b.x + 20, b.y + 13], [b.x + b.w - 20, b.y + 13], 14, 1.8);
  poly(c, chamferBox(b.x + 20, b.y + b.h - 15, b.w - 40, 4, 1), RIVET, 'metal', 2, 0.5);
  lamp(c, b.x + 14, b.y + b.h / 2, 3, LAMP_AMBER);
  lamp(c, b.x + b.w - 14, b.y + b.h / 2, 3, LAMP_AMBER);
}

/** A walkway link (a spine half or an arm): a dark seamed plate, a soot
 *  centre seam along its long axis, rivets down both long edges. */
function link(c: StyleCtx, b: Box): void {
  const tall = b.h >= b.w;
  poly(c, chamferBox(b.x + 1, b.y + 1, b.w - 2, b.h - 2, 3), SLAB_DARK, 'metal', 4, 1.5, { seams: 36, seamAngle: tall ? 0 : Math.PI / 2 });
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  if (tall) {
    poly(c, chamferBox(cx - 1.5, b.y + 6, 3, b.h - 12, 0.5), SOOT, 'metal', 4.5, 0.4);
    for (const x of [b.x + 8, b.x + b.w - 8]) rivets(c, [x, b.y + 14], [x, b.y + b.h - 14], 24, 1.8);
  } else {
    poly(c, chamferBox(b.x + 6, cy - 1.5, b.w - 12, 3, 0.5), SOOT, 'metal', 4.5, 0.4);
    for (const y of [b.y + 8, b.y + b.h - 8]) rivets(c, [b.x + 10, y], [b.x + b.w - 10, y], 16, 1.8);
  }
}

/** Draw the arms and the spine halves (before the core, which covers their
 *  overlap with it). */
export function drawSolarLinks(c: StyleCtx): void {
  const p = solarParts();
  for (const b of p.arms) link(c, b);
  for (const b of p.spine) link(c, b);
}

/** Draw the wings, inverter and gauge into the Solar's plan. */
export function drawSolarParts(c: StyleCtx): void {
  const p = solarParts();
  p.wings.forEach((b, i) => wing(c, b, 52 + i));
  inverter(c, p.inverter);
  gauge(c, p.gauge);
}
