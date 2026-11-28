/**
 * Structure shapes, the art of a kind's option-B PARTS (docs: the structure
 * shapes plan; designs in diag/structure-shapes). A live B kind
 * (`STRUCTURE_B_SHAPES_LIVE`) is solid wherever `structureParts` says, so its
 * art draws there too: today's core art (the style drawer, or the legacy rect
 * plan) stays in the core part, and each extra part gets machined plates in
 * the style C vocabulary (structureStyleKit.ts), fitted to THAT part's polygon
 * and never past it. Zones (the assembly output pad) are drawn as flat deck.
 *
 * Hooked into `buildStructureVisual` (structureVisuals.ts) on every styled
 * plan, so the forge, the sprite fallback, the hologram and the socket edge
 * all see the same parts. `?restyle=off` stays byte-identical to today.
 * Built once per sprite / bake (never per frame); pure, no Pixi.
 */
import { structureFootprintHalf, structureParts } from '../../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES, STRUCTURE_B_SHAPES_LIVE } from '../../../shared-types/structureKinds/outline.js';
import type { StructureKindId } from '../../../shared-types/structureKinds.js';
import { SLAB_DARK, clipHalf, fits, mixColor, polyBounds, polyEdgeDist, rng, stripe, type PolyOp, type Pt, type Pts } from './structureStyleKit.js';
import type { LightOp, LiveryBandOp, SigilSlotOp, StructureVisual, StructureVisualOpts } from './structureVisuals.js';
import type { PartsCtx } from './structurePartsKit.js';
import { PARTS_DRAWERS } from './structurePartsArt.heavy.js';

/** Bump with any change to the parts art: it joins the bake key of every
 *  kind drawn here (`structureStyleVersion`), so cached bakes re-bake. */
export const PARTS_ART_VERSION = 'b1';

type XY = Readonly<{ x: number; y: number }>;
const toPx = (part: readonly XY[]): Pt[] => part.map((p) => [p.x, -p.y] as const);

/** True when `kindId` is a live B kind with parts art (and so a version). */
export function hasPartsArt(kindId: string): kindId is StructureKindId {
  return (STRUCTURE_B_SHAPES_LIVE as ReadonlySet<string>).has(kindId) && PARTS_DRAWERS[kindId as StructureKindId] !== undefined;
}

/** The parts art's bake-key version for a kind ('' when it has none). */
export function structurePartsArtVersion(kindId: string): string {
  return hasPartsArt(kindId) ? PARTS_ART_VERSION : '';
}

/**
 * A styled plan plus its kind's parts art, when it is a live B kind with a
 * drawer (else the plan unchanged). The footprint grows to the parts bbox
 * (`structureFootprintHalf`) so the bake grid holds the parts. Parts plates
 * go first in `polys`, so where an arm meets the core it tucks under it.
 * The core art stays full size even where the B core is a shrink (the rig's
 * derrick, 0.85): cable sockets and the hologram still follow the full
 * outline (outline.ts, later slices), so a shrunk core would leave the studs
 * off the drawn edge. Scale it when the sockets move.
 */
export function withStructureParts(kindId: string, opts: StructureVisualOpts, plan: StructureVisual): StructureVisual {
  if (!opts.style || opts.style === 'current' || !hasPartsArt(kindId)) return plan;
  const half = structureFootprintHalf(kindId);
  plan.footprint = { w: Math.max(plan.footprint.w, 2 * half.hw), h: Math.max(plan.footprint.h, 2 * half.hh) };
  const livery = opts.livery === true;
  const polys: PolyOp[] = [];
  const lights: LightOp[] = plan.lights;
  const sigils: SigilSlotOp[] = plan.sigils ?? [];
  const bands: LiveryBandOp[] = plan.bands ?? [];
  const live = opts.powered !== false;
  const seed = opts.seed ?? 1;
  const put: PartsCtx['put'] = (f, pts, color, mat, lift, bevel, extra) => {
    if (pts.length >= 3 && fits(f, pts, 0)) polys.push({ pts, color, mat, lift, bevel, ...extra });
  };
  const c: PartsCtx = {
    kindId, accent: opts.accent, seed, live, livery,
    parts: structureParts(kindId).map(toPx),
    zones: (STRUCTURE_B_SHAPES[kindId]?.zones ?? []).map((z) => z.map(([x, y]) => [x, y] as const)),
    put,
    lamp: (f, x, y, r, color) => { if (live && polyEdgeDist(f, x, y) > r * 0.5) lights.push({ x, y, r, color }); },
    sigil: (f, x, y, r) => { if (livery && polyEdgeDist(f, x, y) > r) sigils.push({ x, y, r }); },
    worn: (f, ang, off, w, salt) => wornIn(c, f, ang, off, w, salt, bands),
  };
  PARTS_DRAWERS[kindId]!(c);
  if (opts.built === false) for (const p of polys) p.alpha = (p.alpha ?? 1) * 0.45;
  plan.polys = [...polys, ...(plan.polys ?? [])];
  if (livery) { plan.sigils = sigils; plan.bands = bands; }
  return plan;
}

/** `wornStripe` for a part: the band of `f`, cut into seeded segments of
 *  worn accent paint, each also an owner band when livery is on. */
function wornIn(c: PartsCtx, f: Pts, ang: number, off: number, w: number, salt: number, bands: LiveryBandOp[]): void {
  const band = stripe(f, ang, off, w);
  if (band.length < 3) return;
  const tx = -Math.sin(ang), ty = Math.cos(ang);
  let lo = Infinity, hi = -Infinity;
  for (const [x, y] of band) { const s = x * tx + y * ty; lo = Math.min(lo, s); hi = Math.max(hi, s); }
  const r = rng(c.seed * 104729 + salt);
  let s = lo;
  while (s < hi - 2) {
    const len = Math.min(hi - s, 14 + r() * 30);
    const seg = clipHalf(clipHalf(band, tx, ty, s + len), -tx, -ty, -s);
    if (seg.length >= 3 && fits(f, seg, 0)) {
      c.put(f, seg, mixColor(c.accent, SLAB_DARK, 0.7), 'paint', 0.8, 0.8);
      if (c.livery) bands.push({ ...polyBounds(seg), pts: seg });
    }
    s += len + 3 + r() * 7;
  }
}
