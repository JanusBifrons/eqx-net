/**
 * Structure outline — the per-kind outline family and `structureOutline`.
 */
import { DEFAULT_STRUCTURE_KIND, getStructureKind, isStructureKindId } from './lookup.js';
import type { StructureKindId } from './types.js';

// ── Structure outline (structure-restyle plan §2, §8) ──────────────────────
// A structure's FORM is an OUTLINE polygon inside its footprint box: never a
// square or rectangle; line nodes (`connector`) are flat-top hexagons. The
// family table below is the single piece of per-kind shape data;
// `structureOutline` turns it into points. It is THE shape seam: the art draws
// it, and Stage 3 flips `structureHullPoints` (the collider) onto it, so what
// you SEE is what you HIT. Outlines may be CONCAVE (the `cluster` family), so
// the collider flip must run them through `convexParts` in
// `core/geometry/shipHullDecomp.ts` (shared-types cannot import core, so that
// call lives on the core side).

/** The outline families. `hex`: a regular flat-top hexagon. `chamfer`: the
 *  footprint box with all four corners cut (each cut seeded, so it can be
 *  asymmetric). `cluster`: an irregular faceted blob (star-shaped about the
 *  origin, may be concave). */
export type StructureOutlineFamily = 'hex' | 'chamfer' | 'cluster';

/** Per-kind outline family. A full `Record`, so a new kind cannot ship without
 *  a shape. Style variants vary the seeded details via `styleId`. */
export const STRUCTURE_OUTLINE_FAMILY: Readonly<Record<StructureKindId, StructureOutlineFamily>> =
  Object.freeze({
    capital: 'cluster',
    connector: 'hex',
    solar: 'chamfer',
    miner: 'cluster',
    turret: 'chamfer',
    battery: 'chamfer',
    shield_pylon: 'chamfer',
    laser_bolt_turret: 'chamfer',
    missile_turret: 'hex',
    cargo_bay: 'chamfer',
    shield_gate: 'chamfer',
    shield_airlock: 'chamfer',
    gas_collector: 'cluster',
    reclaimer: 'cluster',
    smelter: 'cluster',
    refinery: 'cluster',
    silicon_works: 'chamfer',
    hydroponics: 'cluster',
    fabricator: 'chamfer',
    munitions_works: 'chamfer',
    freight_dock: 'chamfer',
    deep_core_rig: 'cluster',
    ore_processing_complex: 'cluster',
    assembly_plant: 'chamfer',
    research_lab: 'cluster',
    autocannon_turret: 'chamfer',
    reactor: 'chamfer',
    battery_bank: 'chamfer',
    storage_vault: 'chamfer',
    shipyard: 'chamfer',
    habitat_module: 'cluster',
    tower_module: 'chamfer',
    mine_layer: 'chamfer',
    teleporter: 'hex',
    teleporter_large: 'hex',
    alien_gate: 'cluster',
    pocket_pad: 'chamfer',
    aa_quad_40mm: 'chamfer',
    dp_mount_5in: 'chamfer',
    coastal_casemate_8in: 'chamfer',
    coastal_turret_11in: 'chamfer',
    coastal_barbette_16in: 'chamfer',
    coastal_lindemann: 'chamfer',
    siege_gun_80cm: 'chamfer',
    territory_lock: 'chamfer',
    road: 'hex',
  });

/** FNV-1a 32-bit: a stable seed from the kind + style ids. */
function outlineSeed(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** mulberry32: a tiny deterministic PRNG (same seed, same stream on every
 *  Node / Chromium load). */
function outlineRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type OutlinePoint = { x: number; y: number };

/** Regular flat-top hexagon, the largest that fits in `hw × hh`. CCW from +x. */
function hexOutline(hw: number, hh: number): OutlinePoint[] {
  const r = Math.min(hw, hh / (Math.sqrt(3) / 2));
  const pts: OutlinePoint[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    pts.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
  }
  return pts;
}

/** The footprint box with each corner cut by 18–32 % of the short half-side
 *  (seeded per corner, so asymmetric). 8 vertices, convex, CCW. */
function chamferOutline(hw: number, hh: number, rand: () => number): OutlinePoint[] {
  const s = Math.min(hw, hh);
  const cut = (): number => s * (0.18 + 0.14 * rand());
  const c0 = cut();
  const c1 = cut();
  const c2 = cut();
  const c3 = cut();
  return [
    { x: hw - c0, y: -hh }, // bottom-right corner
    { x: hw, y: -hh + c0 },
    { x: hw, y: hh - c1 }, // top-right corner
    { x: hw - c1, y: hh },
    { x: -hw + c2, y: hh }, // top-left corner
    { x: -hw, y: hh - c2 },
    { x: -hw, y: -hh + c3 }, // bottom-left corner
    { x: -hw + c3, y: -hh },
  ];
}

/** An irregular faceted cluster: 9–12 vertices at increasing polar angle on a
 *  squarish superellipse inscribed in the box, each pulled in by a seeded
 *  0–22 %. Star-shaped about the origin with strictly increasing angles, so
 *  simple and CCW; every point is on/inside the superellipse, so inside the
 *  box. */
function clusterOutline(hw: number, hh: number, rand: () => number): OutlinePoint[] {
  const n = 9 + Math.floor(rand() * 4);
  const step = (Math.PI * 2) / n;
  const phase = rand() * step;
  const pts: OutlinePoint[] = [];
  for (let i = 0; i < n; i++) {
    const a = phase + i * step + (rand() - 0.5) * step * 0.5;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const k = 1 - 0.22 * rand();
    pts.push({
      x: k * hw * Math.sign(c) * Math.abs(c) ** 0.6,
      y: k * hh * Math.sign(s) * Math.abs(s) ** 0.6,
    });
  }
  return pts;
}

/** Style C ("shipyard brutalist", restyle 1i): ORDER, not chaos. The footprint
 *  box with all four corners cut by the SAME amount, so the outline is convex
 *  and symmetric about both axes (8 vertices, CCW). Cluster-family kinds get a
 *  deeper cut (a near-regular octagon) instead of a lumpy blob. */
function symmetricChamferOutline(hw: number, hh: number, deep: boolean): OutlinePoint[] {
  const c = Math.min(hw, hh) * (deep ? 0.36 : 0.22);
  return [
    { x: hw - c, y: -hh },
    { x: hw, y: -hh + c },
    { x: hw, y: hh - c },
    { x: hw - c, y: hh },
    { x: -hw + c, y: hh },
    { x: -hw, y: hh - c },
    { x: -hw, y: -hh + c },
    { x: -hw + c, y: -hh },
  ];
}

/**
 * The structure's OUTLINE: a deterministic polygon in local GAME space (Y-up,
 * centred on the structure, unrotated), CCW (positive shoelace area), simple,
 * at least 5 vertices, never an axis-aligned rectangle, and inside the kind's
 * footprint box. `styleId` (optional) re-seeds the irregular details (chamfer
 * cuts, cluster facets) so a style can vary its look; the family is per kind.
 * Style `c` is the exception: clean symmetric chamfers (hex stays the hex),
 * never seeded or lumpy (`symmetricChamferOutline`).
 * Unknown kind ⇒ the Capital's outline, the same forgiving stance as
 * `getStructureKind`. Returns a FRESH array (callers may mutate it). Called at
 * sprite-create / entity-spawn, never in a hot loop.
 */
export function structureOutline(
  kindId: string | null | undefined,
  styleId?: string,
): OutlinePoint[] {
  const id = kindId != null && isStructureKindId(kindId) ? kindId : DEFAULT_STRUCTURE_KIND;
  const { w, h } = getStructureKind(id).footprint;
  const hw = w / 2;
  const hh = h / 2;
  const family = STRUCTURE_OUTLINE_FAMILY[id];
  if (styleId === 'c' && family !== 'hex') return symmetricChamferOutline(hw, hh, family === 'cluster');
  const rand = outlineRng(outlineSeed(`${id}/${styleId ?? ''}`));
  switch (family) {
    case 'hex':
      return hexOutline(hw, hh);
    case 'chamfer':
      return chamferOutline(hw, hh, rand);
    case 'cluster':
      return clusterOutline(hw, hh, rand);
  }
}

// ── Structure parts (structure-shapes option B) ────────────────────────────
// A kind's solid shape is a LIST OF PARTS: polygons in the kind frame (local
// GAME space, Y-up, unrotated). Each part may itself be concave; the core
// side splits each one with `convexParts` (shipHullDecomp.ts). The parts come
// from the outline family above (the one shape seam; there is no separate
// parts table). S0: every kind had ONE part, its house-style outline. S2a: the
// power family gains its option-B shape (`STRUCTURE_B_SHAPES`); every other
// kind keeps the single outline part. S2b: a B shape is only LIVE (returned
// by `structureParts`, so hit by weapons) once its kind is in
// `STRUCTURE_B_SHAPES_LIVE`, the one per-kind switch the footprint slices flip.

/** The style whose outline the parts follow: the house look (the same id as
 *  `SOCKET_OUTLINE_STYLE`; a test keeps them equal). */
export const STRUCTURE_PARTS_STYLE = 'c';

type BBox = readonly [number, number, number, number];

/** One kind's option-B shape, from `diag/structure-shapes/src/fp11.json`
 *  (game units, kind frame). `coreScale`: the house outline scaled about the
 *  centre is the core part. `boxes`: the extra parts, each `[x0, y0, x1, y1]`
 *  with Y DOWN exactly as written there (the design board is SVG, and
 *  `gen8fp.cjs` flips y the same way for `off`), so the builder negates y
 *  into game space. */
interface StructureBShape {
  readonly coreScale: number;
  readonly boxes: readonly BBox[];
}

/** S2a, the power family. Art, sockets and the hologram still follow the
 *  outline (later slices). Nothing reads these parts for a rule yet: the
 *  footprint slice wires them into placement, hits and the collider. */
export const STRUCTURE_B_SHAPES: Readonly<Partial<Record<StructureKindId, StructureBShape>>> = Object.freeze({
  reactor: { coreScale: 0.956, boxes: [[-512, -287, -348, -41], [-512, 41, -348, 287], [338, -215, 481, -72], [300, -253, 519, -34], [338, 72, 481, 215], [300, 34, 519, 253], [-123, 328, 123, 430]] },
  battery_bank: { coreScale: 1.011, boxes: [[-498, -260, -379, 260], [379, -260, 498, 260], [-173, -498, 173, -346], [-173, 346, 173, 498], [-135, 363, -16, 482], [16, 363, 135, 482]] },
  solar: { coreScale: 0.832, boxes: [[-520, -270, -343, 270], [343, -270, 520, 270], [-146, 333, 146, 458], [-125, -458, 125, -364]] },
  battery: { coreScale: 1.45, boxes: [[-317, -41, -165, 41], [165, -41, 317, 41]] },
  connector: { coreScale: 3.708, boxes: [[-285, -36, -214, 36], [214, -36, 285, 36], [-59, -190, 59, -142]] },
  // S3, storage + light production.
  storage_vault: { coreScale: 1.169, boxes: [[-481, -221, -321, -60], [-518, -258, -284, -23], [-481, 60, -321, 221], [-518, 23, -284, 258], [-200, 311, 200, 451], [-241, -421, 241, -351], [150, -431, 241, -341]] },
  cargo_bay: { coreScale: 0.816, boxes: [[142, -18, 261, 18], [261, -36, 309, 36], [-261, -18, -142, 18], [-309, -36, -261, 36], [-59, -190, 59, -142]] },
  habitat_module: { coreScale: 0.696, boxes: [[137, -57, 262, 57], [-216, -40, -137, 40], [273, -34, 330, 34]] },
  tower_module: { coreScale: 0.949, boxes: [[-251, -17, -125, 17], [137, -57, 262, 57], [273, -34, 330, 34]] },
  gas_collector: { coreScale: 2.021, boxes: [[357, -65, 509, 65], [222, 222, 379, 379], [-65, 357, 65, 509], [-379, 222, -222, 379], [-509, -65, -357, 65], [-379, -379, -222, -222], [-65, -509, 65, -357], [222, -379, 379, -222]] },
  refinery: { coreScale: 1.493, boxes: [[-486, -142, -324, 142], [329, -208, 481, -56], [292, -245, 519, -18], [329, 56, 481, 208], [292, 18, 519, 245]] },
  smelter: { coreScale: 1.618, boxes: [[-146, -478, 146, -333], [343, -83, 489, 83], [-520, -125, -343, 125]] },
  silicon_works: { coreScale: 1.895, boxes: [[-195, -487, -43, -336], [43, -487, 195, -336], [-520, -173, -346, 173], [-476, -108, -390, 108], [346, -108, 520, 108]] },
  hydroponics: { coreScale: 0.6, boxes: [[-252, -46, -160, 46], [-273, -67, -139, 67], [160, -46, 252, 46], [139, -67, 273, 67]] },
  fabricator: { coreScale: 1.263, boxes: [[-130, -498, 130, -346], [346, -173, 520, 173], [-152, 346, 152, 476], [-509, -130, -401, 130]] },
  research_lab: { coreScale: 1.478, boxes: [[-517, -95, -327, 95], [-169, 338, 169, 475], [-127, 354, -21, 459], [21, 354, 127, 459], [370, -148, 475, 148]] },
});

/** Kinds whose option-B parts are live: `structureParts` returns them (and so
 *  weapon hits land on them), and their footprint is the parts' bbox
 *  (`structureFootprintHalf`). S3: storage + light production; each footprint
 *  slice flips its kinds, with placement and the collider, in one go. */
export const STRUCTURE_B_SHAPES_LIVE: ReadonlySet<StructureKindId> = new Set<StructureKindId>([
  'storage_vault', 'cargo_bay', 'habitat_module', 'tower_module',
  'gas_collector', 'smelter', 'refinery', 'silicon_works', 'hydroponics', 'fabricator', 'research_lab',
]);

type StructurePart = readonly Readonly<OutlinePoint>[];

function freezePart(poly: readonly OutlinePoint[]): StructurePart {
  return Object.freeze(poly.map((p) => Object.freeze({ x: p.x, y: p.y })));
}

/** A Y-down `[x0, y0, x1, y1]` box as a CCW game-space (Y-up) rectangle. */
function bBoxPart([x0, y0, x1, y1]: BBox): OutlinePoint[] {
  const gy0 = -y1;
  const gy1 = -y0;
  return [{ x: x0, y: gy0 }, { x: x1, y: gy0 }, { x: x1, y: gy1 }, { x: x0, y: gy1 }];
}

/** A kind's option-B parts (core + boxes), or null without a B shape. */
function buildBParts(id: StructureKindId): readonly StructurePart[] | null {
  const b = STRUCTURE_B_SHAPES[id];
  if (b === undefined) return null;
  const outline = structureOutline(id, STRUCTURE_PARTS_STYLE);
  const core = outline.map((p) => ({ x: p.x * b.coreScale, y: p.y * b.coreScale }));
  return Object.freeze([freezePart(core), ...b.boxes.map((box) => freezePart(bBoxPart(box)))]);
}

function buildParts(id: StructureKindId): readonly StructurePart[] {
  const b = STRUCTURE_B_SHAPES_LIVE.has(id) ? buildBParts(id) : null;
  return b ?? Object.freeze([freezePart(structureOutline(id, STRUCTURE_PARTS_STYLE))]);
}

const KIND_IDS = Object.keys(STRUCTURE_OUTLINE_FAMILY) as StructureKindId[];

/** Per-kind parts, built once at module load (never in a hot loop). */
const STRUCTURE_PARTS: Readonly<Record<StructureKindId, readonly StructurePart[]>> = Object.freeze(
  Object.fromEntries(KIND_IDS.map((id) => [id, buildParts(id)])) as Record<StructureKindId, readonly StructurePart[]>,
);

/** Per-kind option-B parts whether live or not (tests, later slices). */
const STRUCTURE_B_PARTS: Readonly<Partial<Record<StructureKindId, readonly StructurePart[]>>> = Object.freeze(
  Object.fromEntries(KIND_IDS.flatMap((id) => { const b = buildBParts(id); return b ? [[id, b]] : []; })),
);

/** A kind's option-B parts from `STRUCTURE_B_SHAPES`, live or not (frozen,
 *  shared); null for a kind without one. Rules read `structureParts`. */
export function structureBParts(kindId: string | null | undefined): readonly StructurePart[] | null {
  return kindId != null && isStructureKindId(kindId) ? (STRUCTURE_B_PARTS[kindId] ?? null) : null;
}

/** The kind's solid parts in the kind frame (frozen, shared; do not mutate):
 *  its option-B parts once live (`STRUCTURE_B_SHAPES_LIVE`), else its outline.
 *  Unknown kind ⇒ the Capital's parts, as `structureOutline`. */
export function structureParts(kindId: string | null | undefined): readonly StructurePart[] {
  const id = kindId != null && isStructureKindId(kindId) ? kindId : DEFAULT_STRUCTURE_KIND;
  return STRUCTURE_PARTS[id];
}

type HalfBox = Readonly<{ hw: number; hh: number }>;

/** A kind's unrotated footprint half extents: a LIVE B-shape kind's is the
 *  SYMMETRIC bbox of all its parts (max |x|, max |y|); every other kind keeps
 *  its catalogue footprint box. */
function footprintHalf(id: StructureKindId): HalfBox {
  const { w, h } = getStructureKind(id).footprint;
  if (!STRUCTURE_B_SHAPES_LIVE.has(id)) return Object.freeze({ hw: w / 2, hh: h / 2 });
  let hw = 0;
  let hh = 0;
  for (const part of STRUCTURE_PARTS[id]) {
    for (const p of part) {
      hw = Math.max(hw, Math.abs(p.x));
      hh = Math.max(hh, Math.abs(p.y));
    }
  }
  return Object.freeze({ hw, hh });
}

/** Per-kind footprint half extents, built once at module load. */
const STRUCTURE_FOOTPRINT_HALF: Readonly<Record<StructureKindId, HalfBox>> = Object.freeze(
  Object.fromEntries(KIND_IDS.map((id) => [id, footprintHalf(id)])) as Record<StructureKindId, HalfBox>,
);

/** A kind's unrotated footprint half extents (frozen, shared): the ONE source
 *  `structureHalfExtentsInto` and `structureHullPoints` read. Unknown kind ⇒ the Capital's. */
export function structureFootprintHalf(kindId: string | null | undefined): HalfBox {
  const id = kindId != null && isStructureKindId(kindId) ? kindId : DEFAULT_STRUCTURE_KIND;
  return STRUCTURE_FOOTPRINT_HALF[id];
}
