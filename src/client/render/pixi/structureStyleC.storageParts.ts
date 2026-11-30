/**
 * Style C storage family, option-B parts (structure shapes A-storage1): the
 * parts a live storage vault and cargo bay gain around their core art
 * (`withCoreParts`, structurePartsArt.ts). Every part is drawn inside its own
 * box from `structureParts` (`partBoxesPx`), in `structureParts` order, never
 * a copy of the coordinates. Design: diag/structure-shapes option B, redrawn
 * in the machined vocabulary of the core art (structurePartsKit.ts).
 *  - storage vault: two side silo stacks (a slab with a teal tank whose
 *    orange ring gauge the live overlay lights with the fill, `VAULT_GAUGES`),
 *    a loading dock below with a hazard sill and a dock lamp, a gantry rail
 *    above with its crane cab.
 *  - cargo bay: two crane booms out to the sides, each ending in a cap block
 *    carrying a container, a control cabin above.
 *  - habitat module: an airlock hatch on one end; on the other a garden pod
 *    (a green dome) and a small upkeep gauge (`CREW_GAUGES`).
 *  - residential spire: a beacon truss on one end, the garden pod and the
 *    upkeep gauge on the other.
 * Build time only.
 */
import {
  CRANE, HAZARD, LAMP_AMBER, LAMP_WHITE, RIVET, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, STEEL, chamferBox, core, mixColor, ngon, poly,
  rivets, strip, truss, wornStripe, type StyleCtx,
} from './structureStyleKit.js';
import type { PartBox } from './structurePartsArt.js';
import {
  boxChamfer, boxMid, boxShort, bridgeToCore, gaugeLayout, insetBox, PART_LIP, partDeckLip, partGauge, partLamp, partSlab, partTier, pipe, ringGauge, slats,
} from './structurePartsKit.js';
import type { PartGaugeSpec } from './structurePartsGauges.js';

/** Panel colours (the design's teal hatches, slate-blue and orange
 *  containers), toned into the gunmetal palette. */
export const VAULT_TEAL = mixColor(SLAB, 0x5a9a98, 0.55);
const VAULT_HATCH = mixColor(SLAB_LIGHT, 0x5a9a98, 0.4);
export const BAY_BLUE = mixColor(SLAB, 0x5a6a9a, 0.6);
export const BAY_ORANGE = mixColor(SLAB, 0xb87333, 0.6);
const CAB_GLASS = 0x24384a;

/** Each part's index in `structureParts` (0 is the core). Silo stacks are an
 *  outer slab with a nested tier. */
export const VAULT_PARTS = { tiers: [1, 3], stacks: [2, 4], dock: 5, rail: 6, cab: 7, count: 8 } as const;
export const BAY_PARTS = { booms: [1, 3], caps: [2, 4], cabin: 5, count: 6 } as const;
export const HABITAT_PARTS = { pod: 1, hatch: 2, gauge: 3, count: 4 } as const;
export const SPIRE_PARTS = { truss: 1, pod: 2, gauge: 3, count: 4 } as const;

/** Gauge colours: the vault's fill orange (the core silos' lit amber), the
 *  crew modules' upkeep green. */
export const VAULT_RING = 0xffb24a;
export const CREW_GREEN = 0x6fd88a;
const POD_GLASS = mixColor(SLAB, 0x4caf62, 0.7);
const HATCH_BLUE = mixColor(SLAB_LIGHT, 0x5a6a9a, 0.35);
const BEACON_RED = 0xff3b4a;

/** The live part gauges (`withPartGauges`, structurePartsKit.ts): the
 *  vault's tank rings show its fill, the crew modules' bar their upkeep. */
export const VAULT_GAUGES: readonly PartGaugeSpec[] = VAULT_PARTS.tiers.map((part) => ({ part, shape: 'ring' as const, color: VAULT_RING }));
export const HABITAT_GAUGES: readonly PartGaugeSpec[] = [{ part: HABITAT_PARTS.gauge, shape: 'bar', color: CREW_GREEN }];
export const SPIRE_GAUGES: readonly PartGaugeSpec[] = [{ part: SPIRE_PARTS.gauge, shape: 'bar', color: CREW_GREEN }];

/** A grid of square hatch panels across a box (`cols` × `rows`). */
function hatches(c: StyleCtx, b: PartBox, cols: number, rows: number, color: number): void {
  const pad = boxShort(b) * 0.12, gap = pad * 0.7;
  const w = (b.x1 - b.x0 - 2 * pad - gap * (cols - 1)) / cols, h = (b.y1 - b.y0 - 2 * pad - gap * (rows - 1)) / rows;
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const x = b.x0 + pad + i * (w + gap), y = b.y0 + pad + j * (h + gap);
      poly(c, chamferBox(x, y, w, h, Math.min(w, h) * 0.12), color, 'paint', 3, 1.5, { seams: Math.min(w, h) / 4, seamAngle: 0 });
    }
  }
}

/** Storage vault: silo stacks either side, a loading dock, a gantry rail
 *  with a crane cab. */
export function storageVaultParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== VAULT_PARTS.count) return;
  const k = boxes[0]!;
  VAULT_PARTS.stacks.forEach((si, n) => {
    const outer = boxes[si]!, inner = boxes[VAULT_PARTS.tiers[n]!]!;
    bridgeToCore(c, k, outer, 12, 2);
    const slab = partSlab(c, outer, SLAB, 18);
    rivets(c, [outer.x0 + 12, outer.y0 + 10], [outer.x0 + 12, outer.y1 - 10], 14);
    // The tank: its ring gauge (lit live with the fill), a teal cap with a hatch.
    ringGauge(c, inner, 0, VAULT_RING);
    const [tx, ty] = boxMid(inner), tr = (inner.x1 - inner.x0) * 0.36;
    core(c, ngon(tx, ty, tr, 8, Math.PI / 8), VAULT_TEAL, 12, 0);
    poly(c, ngon(tx, ty, tr * 0.55, 8, Math.PI / 8), VAULT_HATCH, 'paint', 3, 1.5, { seams: tr / 4, seamAngle: 0 });
    wornStripe(c, slab, Math.PI / 2, n === 0 ? outer.y0 + 12 : outer.y1 - 12, 8, 91 + n);
  });
  // Loading dock: a dark slab, three hatches, a hazard sill on its outer edge, the dock lamp.
  const dock = boxes[VAULT_PARTS.dock]!;
  bridgeToCore(c, k, dock, 14, 2);
  const ds = partSlab(c, dock, SLAB_DARK, 14);
  hatches(c, { x0: dock.x0, y0: dock.y0, x1: dock.x1, y1: dock.y1 - 26 }, 3, 1, VAULT_TEAL);
  for (let x = dock.x0 + 24; x < dock.x1 - 30; x += 28) {
    poly(c, [[x, dock.y1 - 8], [x + 12, dock.y1 - 8], [x + 22, dock.y1 - 20], [x + 10, dock.y1 - 20]], HAZARD, 'hazard', 0.6, 0.4);
  }
  wornStripe(c, ds, Math.PI / 2, dock.y0 + 12, 8, 95);
  const [dx] = boxMid(dock);
  partLamp(c, dx, dock.y1 - 34, 5, LAMP_AMBER);
  // Gantry rail: a slab with two steel rails and sleepers; the crane cab on its end.
  const rail = boxes[VAULT_PARTS.rail]!, cab = boxes[VAULT_PARTS.cab]!;
  bridgeToCore(c, k, rail, 10, 2);
  partSlab(c, rail, SLAB, 12);
  slats(c, insetBox(rail, 6), 22, false, SOOT);
  for (const t of [0.3, 0.7]) {
    const y = rail.y0 + (rail.y1 - rail.y0) * t;
    poly(c, strip([rail.x0 + 8, y], [rail.x1 - 8, y], 6), STEEL, 'metal', 6, 1.5);
  }
  partSlab(c, cab, SLAB_LIGHT, 24);
  partTier(c, cab, boxShort(cab) * 0.16, SLAB, 12);
  poly(c, chamferBox(cab.x0 + 14, cab.y1 - 28, cab.x1 - cab.x0 - 28, 10, 3), CAB_GLASS, 'paint', 1, 0.6);
  const [cx, cy] = boxMid(cab);
  partLamp(c, cx, cy - 10, 4, LAMP_WHITE);
}

/** Cargo bay: crane booms to cap blocks with a container each, a cabin. */
export function cargoBayParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== BAY_PARTS.count) return;
  const k = boxes[0]!;
  BAY_PARTS.booms.forEach((bi, n) => {
    const boom = boxes[bi]!, cap = boxes[BAY_PARTS.caps[n]!]!, [, my] = boxMid(boom);
    const out = boom.x0 > 0 ? 1 : -1;
    // The boom: a crane-yellow truss on a dark sleeper, tucked under the core and the cap.
    poly(c, boxChamfer({ x0: boom.x0 - 14, y0: boom.y0 + 4, x1: boom.x1 + 14, y1: boom.y1 - 4 }, 4), SLAB_DARK, 'metal', 4, 1);
    truss(c, [out > 0 ? boom.x0 - 14 : boom.x1 + 14, my], [out > 0 ? boom.x1 + 14 : boom.x0 - 14, my], boom.y1 - boom.y0 - 6, CRANE, 9);
    // The cap: a block with one container on it and a lamp at its outer corner.
    partSlab(c, cap, SLAB, 18);
    const box = insetBox(cap, boxShort(cap) * 0.16);
    poly(c, boxChamfer(box, 2), n === 0 ? BAY_ORANGE : BAY_BLUE, 'paint', 10, 1.5, { seams: 5, seamAngle: Math.PI / 2 });
    rivets(c, [box.x0 + 3, box.y0 + 3], [box.x1 - 3, box.y0 + 3], 8);
    partLamp(c, out > 0 ? cap.x1 - 7 : cap.x0 + 7, cap.y0 + 7, 3.5, LAMP_AMBER);
  });
  // Control cabin: a raised slab with a glass strip facing the hold, a white lamp.
  const cabin = boxes[BAY_PARTS.cabin]!;
  bridgeToCore(c, k, cabin, 12, 2);
  const cs = partSlab(c, cabin, SLAB_LIGHT, 20);
  partTier(c, cabin, boxShort(cabin) * 0.18, SLAB, 10);
  poly(c, chamferBox(cabin.x0 + 12, cabin.y1 - 14, cabin.x1 - cabin.x0 - 24, 7, 2), CAB_GLASS, 'paint', 1, 0.5);
  poly(c, strip([cabin.x0 + 10, cabin.y0 + 8], [cabin.x1 - 10, cabin.y0 + 8], 3), RIVET, 'metal', 1, 0.4);
  wornStripe(c, cs, Math.PI / 2, cabin.y0 + 18, 6, 97);
  const [cx] = boxMid(cabin);
  partLamp(c, cx, cabin.y0 + 10, 3.5, LAMP_WHITE);
}

/** An octagon filling box `b` (flat sides on its edges). */
const octIn = (b: PartBox, k = 1) => { const [x, y] = boxMid(b); return ngon(x, y, (boxShort(b) / 2) * k / Math.cos(Math.PI / 8), 8, Math.PI / 8); };

/** The crew modules' garden pod: an octagonal housing, a collar, a green
 *  dome with a dark rib, piped to the core; then the small upkeep gauge
 *  (lit live) piped to the pod. */
function gardenPod(c: StyleCtx, k: PartBox, pod: PartBox, gauge: PartBox, salt: number): void {
  bridgeToCore(c, k, pod, 14, 2);
  const pl = partDeckLip(c, pod), hull = core(c, octIn(pl), SLAB, 18, 0);
  poly(c, octIn(pl, 0.8), SLAB_DARK, 'metal', 3, 2);
  poly(c, octIn(pod, 0.62), POD_GLASS, 'paint', 4, 2);
  const [px, py] = boxMid(pod), m = boxShort(pod);
  poly(c, strip([px - m * 0.2, py], [px + m * 0.2, py], 5), SOOT, 'metal', 5, 0.8);
  wornStripe(c, hull, Math.PI / 2, pod.y0 + m * 0.12, 7, salt);
  partLamp(c, pod.x1 - m * 0.2, pod.y0 + m * 0.2, 3.5, LAMP_WHITE);
  const [, gy] = boxMid(gauge);
  pipe(c, [pod.x1 - 8, gy], [gauge.x0 + 8, gy], 10);
  partGauge(c, gaugeLayout(gauge), 0, CREW_GREEN);
}

/** Habitat module: an airlock hatch, the garden pod and its upkeep gauge. */
export function habitatParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== HABITAT_PARTS.count) return;
  const k = boxes[0]!, h = boxes[HABITAT_PARTS.hatch]!, m = boxShort(h);
  bridgeToCore(c, k, h, 12, 2);
  const hl = partDeckLip(c, h);
  core(c, octIn(hl), SLAB, 16, 0);
  poly(c, octIn(hl, 0.72), HATCH_BLUE, 'metal', 4, 2);
  const [hx, hy] = boxMid(h);
  poly(c, strip([hx, hy - m * 0.24], [hx, hy + m * 0.24], 5), SOOT, 'metal', 5, 0.8);
  partLamp(c, h.x0 + m * 0.2, h.y0 + m * 0.2, 3, LAMP_AMBER);
  gardenPod(c, k, boxes[HABITAT_PARTS.pod]!, boxes[HABITAT_PARTS.gauge]!, 98);
}

/** Residential spire: a beacon truss, the garden pod and its upkeep gauge. */
export function spireParts(c: StyleCtx, boxes: readonly PartBox[]): void {
  if (boxes.length !== SPIRE_PARTS.count) return;
  const k = boxes[0]!, t = boxes[SPIRE_PARTS.truss]!, [, ty] = boxMid(t), w = t.y1 - t.y0;
  partDeckLip(c, t);
  poly(c, boxChamfer({ x0: t.x0 + w * 0.6, y0: t.y0, x1: Math.min(t.x1 + 10, k.x0 + 10), y1: t.y1 }, 3), SLAB_DARK, 'metal', 4, 1);
  truss(c, [t.x0 + w * 0.6, ty], [Math.min(t.x1 + 10, k.x0 + 10), ty], w - 6, CRANE, 9);
  // The beacon on the truss tip (in by the deck lip): a dark collar, the red lamp.
  const bx = t.x0 + PART_LIP + w / 2;
  poly(c, ngon(bx, ty, w / 2, 8, Math.PI / 8), SLAB_DARK, 'metal', 10, 1);
  partLamp(c, bx, ty, w * 0.3, BEACON_RED);
  gardenPod(c, k, boxes[SPIRE_PARTS.pod]!, boxes[SPIRE_PARTS.gauge]!, 99);
}
