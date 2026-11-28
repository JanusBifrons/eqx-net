/**
 * Style C turrets + defence, option-B parts (structure shapes S6): the parts
 * the live turrets, coastal guns and territory lock gain round their core art
 * (`withCoreParts`, structurePartsArt.ts). Every part is drawn inside its own
 * box from `structureParts` (`partBoxesPx`), in `structureParts` order, never
 * a copy of the coordinates; the necks (outline.ts, the boxes after a kind's
 * fp11 boxes) are the mount plates joining each pod to the core. Design:
 * diag/structure-shapes option B (`fp11.json`), in the machined vocabulary
 * of the power parts (structureStyleC.powerParts.ts, reused, not copied):
 *  - laser bolt turret: a lens pod, a two-cell capacitor pod, a sensor pod.
 *  - missile turret: two launcher pods, an ammo gauge.
 *  - autocannon: two feed drums, each in a ring ammo gauge on a plate.
 *  - 5" DP mount: a hatch pod, an ammo gauge, a fire-control lamp pod.
 *  - mine layer: a hatch pod, an ammo gauge, a lattice boom with a lamp.
 *  - territory lock: three claim emitters on necks.
 *  - 16" barbette: two shell bins, a rangefinder, a segmented ammo gauge.
 * Ammo gauges are baked dark; the live overlay (`ammoStatus`) lights them
 * from the decoded `ammoFill` (real data, plan v4 #7). Build time only,
 * except the overlay's per-frame `code` (alloc-free).
 */
import type { GraphicsContext } from 'pixi.js';
import {
  HAZARD, LAMP_WHITE, RUST, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, chamferBox, core, glow, ngon, poly, rivets, strip,
  type StyleCtx,
} from './structureStyleKit.js';
import { partBoxesPx, type PartBox } from './structurePartsArt.js';
import {
  GAUGE_AMBER, RING_SEGS, gauge, gaugeLayout, inset, mid, partLamp, ptsOf, ringGauge, ringSegment, slab, slats,
  type GaugeLayout,
} from './structureStyleC.powerParts.js';
import type { BodyStatusHook } from './structureSocketNubs.js';
import type { StructureRenderState } from '../../../core/contracts/IRenderer.js';
import type { StructureKindId } from '../../../shared-types/structureKinds.js';

/** Lens colours: the bolt turret's blue, the lock's claim cyan, a red
 *  fire-control eye. */
const LENS_BLUE = 0x7fb0ff;
const LENS_DEAD = 0x14202e;
const CLAIM = 0x6fd3ff;
const EYE_RED = 0xff4a4a;
const EYE_DEAD = 0x2e1414;

/** Each kind's part indices in `structureParts` (0 is the core). */
export const DEFENCE_PARTS = {
  laser_bolt_turret: { lens: 1, cells: 2, sensor: 3, necks: [4, 5, 6], count: 7 },
  missile_turret: { pods: [1, 2], ammo: 3, necks: [4, 5, 6], count: 7 },
  autocannon_turret: { feeds: [1, 3], plates: [2, 4], necks: [5, 6], count: 7 },
  dp_mount_5in: { hatch: 1, ammo: 2, eye: 3, necks: [4, 5, 6], count: 7 },
  mine_layer: { hatch: 1, ammo: 2, boom: 3, necks: [4, 5, 6], count: 7 },
  territory_lock: { emitters: [1, 2, 3], necks: [4, 5, 6], count: 7 },
  coastal_barbette_16in: { bins: [1, 2], eye: 3, ammo: 4, necks: [5, 6, 7, 8], count: 9 },
} as const;

// ── Part vocabulary (on top of the power parts') ────────────────────────────

/** An octagonal pod housing filling box `b` (flat sides on the box edges),
 *  its inner deck a step down. Returns the inner radius. */
function octPod(c: StyleCtx, b: PartBox, color = SLAB): number {
  const [cx, cy] = mid(b), r = Math.min(b.x1 - b.x0, b.y1 - b.y0) / 2, R = r / Math.cos(Math.PI / 8);
  core(c, ngon(cx, cy, R, 8, Math.PI / 8), color, 18, 0);
  poly(c, ngon(cx, cy, R * 0.76, 8, Math.PI / 8), SLAB_DARK, 'metal', 4, 2);
  return r * 0.76;
}

/** A mount-plate neck: a low dark slab with a rivet line along it. */
function neck(c: StyleCtx, b: PartBox): void {
  const m = Math.min(b.x1 - b.x0, b.y1 - b.y0);
  poly(c, ptsOf(b, m * 0.1), SLAB_DARK, 'metal', 8, 1.5);
  const [cx, cy] = mid(b);
  if (b.x1 - b.x0 >= b.y1 - b.y0) rivets(c, [b.x0 + 6, cy], [b.x1 - 6, cy], 12, 1.8);
  else rivets(c, [cx, b.y0 + 6], [cx, b.y1 - 6], 12, 1.8);
}

/** A lit lens (or a dead one when not live) in an octagonal bezel. */
function lens(c: StyleCtx, b: PartBox, r: number, color: number, dead: number): void {
  const [cx, cy] = mid(b);
  poly(c, ngon(cx, cy, r * 1.15, 8, Math.PI / 8), SLAB_LIGHT, 'metal', 6, 1.5);
  glow(c, ngon(cx, cy, r, 8, Math.PI / 8), c.live ? color : dead, 0.9);
}

/** A hatch cover on a pod: a chamfered plate, `color`, with a seam. */
function hatch(c: StyleCtx, b: PartBox, k: number, color: number): void {
  const [cx, cy] = mid(b), w = (b.x1 - b.x0) * k, h = (b.y1 - b.y0) * k * 0.7;
  poly(c, chamferBox(cx - w / 2, cy - h / 2, w, h, Math.min(w, h) * 0.3), color, 'paint', 8, 2);
  poly(c, strip([cx - w * 0.4, cy - h * 0.38], [cx + w * 0.4, cy - h * 0.38], 2.5), LAMP_WHITE, 'mark', 0.3, 0.3);
}

const GAUGES = new Map<StructureKindId, GaugeLayout | null>();

/** A kind's segmented ammo gauge (built once, shared by the bake and the
 *  overlay), or null (no gauge part, or the autocannon's rings). */
export function ammoGauge(kind: StructureKindId): GaugeLayout | null {
  let g = GAUGES.get(kind);
  if (g === undefined) {
    const p = DEFENCE_PARTS[kind as keyof typeof DEFENCE_PARTS] as { ammo?: number } | undefined;
    const b = p?.ammo === undefined ? undefined : partBoxesPx(kind)[p.ammo];
    g = b === undefined ? null : gaugeLayout(b);
    GAUGES.set(kind, g);
  }
  return g;
}

/** An ammo pod: its gauge in a dark housing, baked dark (`ammoStatus`). */
function ammoPod(c: StyleCtx, kind: StructureKindId): void {
  const g = ammoGauge(kind);
  if (g !== null) gauge(c, g, 0, GAUGE_AMBER);
}

/** Draw every neck first (they sit under the pods). */
function necks(c: StyleCtx, boxes: readonly PartBox[], idx: readonly number[]): void {
  for (const i of idx) neck(c, boxes[i]!);
}

// ── Per-kind parts ──────────────────────────────────────────────────────────

/** Laser bolt turret: a lens pod, a capacitor pod (two cells), a sensor. */
export function boltParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  const P = DEFENCE_PARTS.laser_bolt_turret;
  if (boxes.length !== P.count) return;
  necks(c, boxes, P.necks);
  const L = boxes[P.lens]!;
  lens(c, L, octPod(c, L) * 0.62, LENS_BLUE, LENS_DEAD);
  const C = boxes[P.cells]!, [cx, cy] = mid(C), r = octPod(c, C, SLAB_DARK);
  for (const sx of [-1, 1]) {
    const x = cx + sx * r * 0.3 - r * 0.14;
    glow(c, chamferBox(x, cy - r * 0.6, r * 0.28, r * 1.2, 1.5), c.live ? LENS_BLUE : LENS_DEAD, 0.85);
  }
  const S = boxes[P.sensor]!, [sx0, sy0] = mid(S), rs = octPod(c, S);
  poly(c, strip([sx0, sy0 - rs * 0.55], [sx0, sy0 + rs * 0.55], 4), SOOT, 'metal', 2, 1);
  partLamp(c, S.x0 + 10, sy0, 3);
}

/** Missile turret: two launcher pods (orange hatches), an ammo gauge. */
export function missileParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  const P = DEFENCE_PARTS.missile_turret;
  if (boxes.length !== P.count) return;
  necks(c, boxes, P.necks);
  for (const i of P.pods) { const b = boxes[i]!; octPod(c, b); hatch(c, b, 0.5, RUST); }
  octPod(c, boxes[P.ammo]!, SLAB_DARK);
  ammoPod(c, 'missile_turret');
}

/** Autocannon: a plate each side carrying a ring ammo gauge round an
 *  octagonal feed drum (rings lit by the overlay). */
export function autocannonParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  const P = DEFENCE_PARTS.autocannon_turret;
  if (boxes.length !== P.count) return;
  necks(c, boxes, P.necks);
  P.plates.forEach((i, k) => {
    const pl = boxes[i]!, f = boxes[P.feeds[k]!]!;
    slab(c, pl, SLAB_DARK, 12);
    ringGauge(c, ringBox(f), 0, GAUGE_AMBER);
    const r = octPod(c, inset(f, (f.x1 - f.x0) * 0.12));
    const [cx, cy] = mid(f);
    poly(c, ngon(cx, cy, r * 0.62, 8, Math.PI / 8), RUST, 'paint', 6, 1.5);
    poly(c, strip([cx - r * 0.62, cy], [cx + r * 0.62, cy], 3), SOOT, 'metal', 7, 0.5);
  });
}

/** The ring gauge's box round an autocannon feed drum (a square on the
 *  drum's centre, as wide as the drum plus a rim). */
function ringBox(f: PartBox): PartBox {
  const [cx, cy] = mid(f), r = Math.max(f.x1 - f.x0, f.y1 - f.y0) / 2 + 12;
  return { x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r };
}

/** 5" DP mount: a hatch pod, an ammo gauge, a fire-control eye. */
export function dpMountParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  const P = DEFENCE_PARTS.dp_mount_5in;
  if (boxes.length !== P.count) return;
  necks(c, boxes, P.necks);
  const h = boxes[P.hatch]!;
  octPod(c, h); hatch(c, h, 0.5, SLAB_LIGHT);
  octPod(c, boxes[P.ammo]!, SLAB_DARK);
  ammoPod(c, 'dp_mount_5in');
  const e = boxes[P.eye]!;
  lens(c, e, octPod(c, e) * 0.5, EYE_RED, EYE_DEAD);
}

/** Mine layer: a hatch pod, an ammo gauge, a lattice boom with an end lamp. */
export function mineLayerParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  const P = DEFENCE_PARTS.mine_layer;
  if (boxes.length !== P.count) return;
  necks(c, boxes, P.necks);
  const h = boxes[P.hatch]!;
  octPod(c, h); hatch(c, h, 0.5, SLAB_LIGHT);
  octPod(c, boxes[P.ammo]!, SLAB_DARK);
  ammoPod(c, 'mine_layer');
  const b = boxes[P.boom]!, H = b.y1 - b.y0;
  core(c, ptsOf(b, H * 0.12), SLAB_LIGHT, 12, 0);
  poly(c, ptsOf(inset(b, H * 0.16), H * 0.08), SOOT, 'metal', -2, 1);
  const n = Math.max(2, Math.round((b.x1 - b.x0) / H)), w = (b.x1 - b.x0 - H * 0.32) / n, y0 = b.y0 + H * 0.2, y1 = b.y1 - H * 0.2;
  for (let j = 0; j < n; j++) {
    const x0 = b.x0 + H * 0.16 + j * w, x1 = x0 + w;
    poly(c, strip([x0, y0], [x1, y1], 2.5), HAZARD, 'paint', 4, 0.5);
    poly(c, strip([x0, y1], [x1, y0], 2.5), HAZARD, 'paint', 4, 0.5);
  }
  partLamp(c, b.x0 + 7, (b.y0 + b.y1) / 2, 5, EYE_RED);
}

/** The lock's claim emitter lens radius in box `b` (bake and dark overlay). */
export function lockLensR(b: PartBox): number {
  return Math.min(b.x1 - b.x0, b.y1 - b.y0) / 2 * 0.76 * 0.45;
}

/** Territory lock: three claim emitters on their necks. */
export function lockParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  const P = DEFENCE_PARTS.territory_lock;
  if (boxes.length !== P.count) return;
  necks(c, boxes, P.necks);
  for (const i of P.emitters) {
    const b = boxes[i]!;
    octPod(c, b, SLAB_DARK);
    lens(c, b, lockLensR(b), CLAIM, LENS_DEAD);
  }
}

/** 16" barbette: two shell bins, a rangefinder eye, a segmented ammo gauge. */
export function barbetteParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  const P = DEFENCE_PARTS.coastal_barbette_16in;
  if (boxes.length !== P.count) return;
  necks(c, boxes, P.necks);
  for (const i of P.bins) {
    const b = boxes[i]!, m = Math.min(b.x1 - b.x0, b.y1 - b.y0);
    slab(c, b, SLAB, 16);
    const s = inset(b, m * 0.22);
    poly(c, ptsOf(s, (s.x1 - s.x0) * 0.4), RUST, 'paint', 8, 2);
    slats(c, inset(s, m * 0.08), 40, true);
  }
  const e = boxes[P.eye]!;
  lens(c, e, octPod(c, e) * 0.42, EYE_RED, EYE_DEAD);
  ammoPod(c, 'coastal_barbette_16in');
}

// ── Live ammo gauges (BodyStatusHook) ───────────────────────────────────────

const _fill = { color: 0, alpha: 0 };

/** Lit segments of a kind's ammo gauge (its rings' for the autocannon). */
function ammoSegs(kind: StructureKindId): number {
  return kind === 'autocannon_turret' ? RING_SEGS : ammoGauge(kind)?.n ?? 0;
}

/** How many ammo segments are lit: the decoded `ammoFill` (0..1) on a built
 *  structure, at least one while any is left. */
export function ammoCode(kind: StructureKindId, st: StructureRenderState | undefined): number {
  if (st === undefined || !st.built || st.ammoFill === undefined || !(st.ammoFill > 0)) return 0;
  const n = ammoSegs(kind);
  return Math.min(n, Math.max(1, Math.round(st.ammoFill * n)));
}

/** Light the first `code` ammo segments (both autocannon rings alike). */
export function drawAmmo(g: GraphicsContext, code: number, kind: StructureKindId): void {
  _fill.color = GAUGE_AMBER; _fill.alpha = 0.9;
  if (kind === 'autocannon_turret') {
    const boxes = partBoxesPx(kind);
    if (boxes.length !== DEFENCE_PARTS.autocannon_turret.count) return;
    for (const i of DEFENCE_PARTS.autocannon_turret.feeds) {
      const rb = ringBox(boxes[i]!);
      for (let j = 0; j < code && j < RING_SEGS; j++) { g.poly(ringSegment(rb, j).flat()); g.fill(_fill); }
    }
    return;
  }
  const gg = ammoGauge(kind);
  if (gg === null) return;
  const s = gg.segs;
  for (let j = 0; j < code && j < gg.n; j++) { g.rect(s[4 * j]!, s[4 * j + 1]!, s[4 * j + 2]!, s[4 * j + 3]!); g.fill(_fill); }
}

/** The ammo gauge's live body state (drawn on the socket-nub overlay). */
export const ammoStatus: BodyStatusHook = { code: ammoCode, draw: drawAmmo };

/** The lock emitters' lens discs, Pixi frame (for the unpowered overlay). */
export function lockEmitterLenses(): ReadonlyArray<readonly [number, number, number]> {
  const boxes = partBoxesPx('territory_lock');
  if (boxes.length !== DEFENCE_PARTS.territory_lock.count) return [];
  return DEFENCE_PARTS.territory_lock.emitters.map((i) => { const b = boxes[i]!, [x, y] = mid(b); return [x, y, lockLensR(b)] as const; });
}
