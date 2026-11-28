/**
 * Style C storage family, option-B parts (structure shapes A-storage1): the
 * parts a live storage vault and cargo bay gain around their core art
 * (`withCoreParts`, structurePartsArt.ts). Every part is drawn inside its own
 * box from `structureParts` (`partBoxesPx`), in `structureParts` order, never
 * a copy of the coordinates. Design: diag/structure-shapes option B, redrawn
 * in the machined vocabulary of the core art (structurePartsKit.ts).
 *  - storage vault: two side silo stacks (a slab with a teal hatch tier),
 *    a loading dock below with a hazard sill and a dock lamp, a gantry rail
 *    above with its crane cab.
 *  - cargo bay: two crane booms out to the sides, each ending in a cap block
 *    carrying a container, a control cabin above.
 * Build time only.
 */
import {
  CRANE, HAZARD, LAMP_AMBER, LAMP_WHITE, RIVET, SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, STEEL, chamferBox, mixColor, poly,
  rivets, strip, truss, wornStripe, type StyleCtx,
} from './structureStyleKit.js';
import type { PartBox } from './structurePartsArt.js';
import {
  boxChamfer, boxMid, boxShort, bridgeToCore, insetBox, partLamp, partSlab, partTier, slats,
} from './structurePartsKit.js';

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
    partTier(c, inner, 0, VAULT_TEAL, 10);
    hatches(c, inner, 2, 2, VAULT_HATCH);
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
