/**
 * Machined part vocabulary for option-B parts (structure shapes): the small
 * shared pieces a family's parts drawer (`PartsDrawer`, structurePartsArt.ts)
 * builds a part from inside its own box (`partBoxesPx`). Gunmetal slabs with
 * a stepped roof tier, soot slats, conduits to the core, lamps that sit on the
 * part, and the status-overlay wrapper that keeps a kind's live overlay on its
 * scaled core art. Build time only (bake / module load); nothing per frame.
 */
import type { GraphicsContext } from 'pixi.js';
import {
  SLAB, SLAB_DARK, SLAB_LIGHT, SOOT, LAMP_AMBER, chamferBox, core, poly, strip, type Pt, type Pts, type StyleCtx,
} from './structureStyleKit.js';
import { structureArtCoreScale, type PartBox } from './structurePartsArt.js';
import type { BodyStatusHook } from './structureSocketNubs.js';
import type { StructureKindId } from '../../../shared-types/structureKinds.js';

/** A part box as a chamfered polygon. */
export const boxChamfer = (b: PartBox, c: number): Pts => chamferBox(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0, c);
/** A box shrunk by `d` on every side. */
export const insetBox = (b: PartBox, d: number): PartBox => ({ x0: b.x0 + d, y0: b.y0 + d, x1: b.x1 - d, y1: b.y1 - d });
/** A box's centre. */
export const boxMid = (b: PartBox): Pt => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
/** A box's short side. */
export const boxShort = (b: PartBox): number => Math.min(b.x1 - b.x0, b.y1 - b.y0);
/** True when `inner` lies inside `outer` (a nested part: a raised tier). */
export const boxInside = (inner: PartBox, outer: PartBox): boolean =>
  inner !== outer && inner.x0 >= outer.x0 && inner.x1 <= outer.x1 && inner.y0 >= outer.y0 && inner.y1 <= outer.y1;

/** A raised slab over the whole part box, seams along its long side.
 *  Returns the slab polygon. */
export function partSlab(c: StyleCtx, b: PartBox, color = SLAB, lift = 16): Pts {
  return core(c, boxChamfer(b, boxShort(b) * 0.12), color, lift, (b.y1 - b.y0) > (b.x1 - b.x0) ? Math.PI / 2 : 0);
}

/** A stepped roof tier `d` in from the box edge (lower than its slab). */
export function partTier(c: StyleCtx, b: PartBox, d: number, color: number, lift = 8): Pts {
  const t = insetBox(b, d);
  return core(c, boxChamfer(t, boxShort(t) * 0.1), color, lift, 0);
}

/** Soot slats across a box: rows (`rows` true, lines along x) or columns. */
export function slats(c: StyleCtx, b: PartBox, pitch: number, rows: boolean, color = SOOT): void {
  const L = rows ? b.y1 - b.y0 : b.x1 - b.x0, n = Math.max(2, Math.round(L / pitch));
  for (let j = 1; j < n; j++) {
    const t = j / n;
    if (rows) { const y = b.y0 + L * t; poly(c, strip([b.x0, y], [b.x1, y], 4), color, 'metal', 1, 0.6); }
    else { const x = b.x0 + L * t; poly(c, strip([x, b.y0], [x, b.y1], 4), color, 'metal', 1, 0.6); }
  }
}

/** A conduit from `a` to `b`: a dark sleeve, a lighter run. */
export function pipe(c: StyleCtx, a: Pt, b: Pt, w: number): void {
  poly(c, strip(a, b, w + 6), SLAB_DARK, 'metal', 5, 1);
  poly(c, strip(a, b, w), SLAB_LIGHT, 'metal', 7, w * 0.3);
}

/** Conduits bridging the gap between the core box `k` and a part `b` that
 *  sits clear of it on one axis (`n` runs, spread over the shared span); a
 *  part that overlaps the core box needs none. Each run tucks 8 units under
 *  both ends. */
export function bridgeToCore(c: StyleCtx, k: PartBox, b: PartBox, w: number, n = 1): void {
  const tuck = 8;
  if (b.x0 > k.x1 || b.x1 < k.x0) {
    const lo = Math.max(b.y0, k.y0), hi = Math.min(b.y1, k.y1);
    if (hi <= lo) return;
    const xa = b.x0 > k.x1 ? k.x1 - tuck : k.x0 + tuck, xb = b.x0 > k.x1 ? b.x0 + tuck : b.x1 - tuck;
    for (let j = 0; j < n; j++) { const y = lo + ((hi - lo) * (j + 1)) / (n + 1); pipe(c, [xa, y], [xb, y], w); }
  } else if (b.y0 > k.y1 || b.y1 < k.y0) {
    const lo = Math.max(b.x0, k.x0), hi = Math.min(b.x1, k.x1);
    if (hi <= lo) return;
    const ya = b.y0 > k.y1 ? k.y1 - tuck : k.y0 + tuck, yb = b.y0 > k.y1 ? b.y0 + tuck : b.y1 - tuck;
    for (let j = 0; j < n; j++) { const x = lo + ((hi - lo) * (j + 1)) / (n + 1); pipe(c, [x, ya], [x, yb], w); }
  }
}

/** A small hard work lamp on a part (the core's `lamp` checks the outline,
 *  which the parts lie outside). */
export function partLamp(c: StyleCtx, x: number, y: number, r: number, color = LAMP_AMBER): void {
  c.lit(x, y, r, color);
}

/** A kind's live body-status overlay drawn on its core art: scaled by the
 *  kind's core scale (`structureArtCoreScale`) about the centre, the same
 *  scale `withCoreParts` gives the baked core. Built once at module load. */
export function coreScaledStatus(kind: StructureKindId, hook: BodyStatusHook): BodyStatusHook {
  const s = structureArtCoreScale(kind);
  if (s === 1) return hook;
  return {
    code: hook.code,
    draw: (g: GraphicsContext, code: number, k: StructureKindId) => {
      g.save().scale(s, s);
      hook.draw(g, code, k);
      g.restore();
    },
  };
}
