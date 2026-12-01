/**
 * Structure outline — the per-kind outline family and `structureOutline`.
 */
import { DEFAULT_STRUCTURE_KIND, getStructureKind, isStructureKindId } from './lookup.js';
import type { StructureKindId } from './types.js';
import { CAPITAL_FORTRESS_PARTS, CAPITAL_FORTRESS_ZONES } from './capitalFortress.js';
import { FLOWER_CHAMBER_PARTS, HEX_CHAMBER_PARTS } from '../teleportPadFloor.js';
import { TERMINAL_B_SHAPE } from './freightTerminal.js';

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
    pocket_pad: 'hex', // S7: the teleporter's one-hex chamber
    aa_quad_40mm: 'chamfer',
    dp_mount_5in: 'chamfer',
    coastal_casemate_8in: 'chamfer',
    coastal_turret_11in: 'chamfer',
    coastal_barbette_16in: 'chamfer',
    coastal_lindemann: 'chamfer',
    siege_gun_80cm: 'chamfer',
    territory_lock: 'chamfer',
    road: 'hex',
    freight_terminal: 'chamfer', // freight dock D6: the core is the dock house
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
 *  centre is the core part; absent or `null`: no outline core (`null`: the
 *  boxes ARE the core, the Shipyard: today's frame with its slipway open;
 *  absent: e.g. the open chamber floor). `boxes`: the extra parts, each
 *  `[x0, y0, x1, y1]` with Y DOWN exactly as written there (the design board
 *  is SVG, and `gen8fp.cjs` flips y the same way for `off`), so the builder
 *  negates y into game space. `polys`: extra non-box parts, Y-down vertex
 *  lists as `span11.json` `wedges` writes them. `gamePolys`: extra parts as
 *  polygons already in GAME space (Y-up, CCW), e.g. the hex chamber's slanted
 *  walls and towers (`span11.json`, turned flat-top), and the Capital's ring
 *  fortress (`capitalFortress.ts`). */
interface StructureBShape {
  readonly coreScale?: number | null;
  readonly boxes?: readonly BBox[];
  /** Extra solid parts that are not boxes (the `span11.json` wedges, a
   *  slanted leg): each a simple polygon of `[x, y]`, Y DOWN like `boxes`. */
  readonly polys?: readonly YDownPoly[];
  /** Extra solid parts already in game space (Y-up, CCW), used as given:
   *  the hex chamber (`HEX_CHAMBER_PARTS`, shared with the collider). */
  readonly gamePolys?: ReadonlyArray<ReadonlyArray<Readonly<OutlinePoint>>>;
  /** Zones: part of the building's slot but NOT solid (the assembly output
   *  pad). Never in `structureParts`; the footprint box still covers them,
   *  so no other building can be placed on one. */
  readonly zones?: readonly YDownPoly[];
  /** A keep-clear ZONE round the parts (not solid): a pointy-top hex with
   *  this inradius, centred on the kind (the freight dock's apron). */
  readonly apronInradius?: number;
  /** Crane pivots, `[x, y]` Y DOWN like `boxes`: each sits on a crane base
   *  box's centre, or on the core where no base box is there (the freight
   *  dock's one centre crane, 360°). */
  readonly cranes?: readonly (readonly [number, number])[];
  /** Freight dock D6: the apron centres, `[x, y]` Y DOWN, one per crane in
   *  the cranes' order (an apron hex of `apronInradius` round each). Absent =
   *  one apron on the kind's centre. */
  readonly bays?: readonly (readonly [number, number])[];
}

type YDownPoly = readonly (readonly [number, number])[];

/** S5, the Shipyard (`span11.json`, round 9, one hex): today's 960 × 600
 *  yard (its stern headhouse and two sides; the slipway, |y| < 100 from the
 *  stern end x = -340 out of the bow, stays open: `gateGeometry.ts`
 *  `SHIPYARD_BOXES` is derived from these parts and a parity test pins them to
 *  the slip constants), plus the two corner wedges the hex leaves: the parts
 *  store (+y) and the control room (-y). Its five bay bars and lights are
 *  gauges inside those parts, not parts. */
const SHIPYARD_B_SHAPE: StructureBShape = {
  coreScale: null,
  boxes: [[-480, -300, -340, 300], [-340, -300, 480, -100], [-340, 100, 480, 300]],
  polys: [
    [[-334, -316], [334, -316], [366, -348], [124, -504], [-124, -504], [-366, -348]],
    [[-334, 316], [334, 316], [366, 348], [143, 493], [-143, 493], [-366, 348]],
  ],
};

/** S2a, the power family. S4, heavy industry + mining: the miner and
 *  reclaimer are near-fits (`fp11.json`); the assembly plant, ore complex and
 *  deep core rig are their `fp11.json` designs at 0.96 (their gauges are
 *  parts, on stubs). S5, the Shipyard
 *  (above). Art, sockets and the hologram still follow the outline (later
 *  slices). A kind's parts become rules (hits, footprint) only once it is in
 *  `STRUCTURE_B_SHAPES_LIVE`. */
export const STRUCTURE_B_SHAPES: Readonly<Partial<Record<StructureKindId, StructureBShape>>> = Object.freeze({
  // A-power: the reactor and bank are fp11 scaled by 0.96 (core and boxes
  // alike), so no part reaches past 500 u toward a deck-hex edge (150 inside
  // its 650 inradius). The battery and connector fit their small slot (a
  // third of a hex) with 130 u room as fp11 drew them.
  reactor: { coreScale: 0.918, boxes: [[-492, -276, -334, -39], [-492, 39, -334, 276], [324, -206, 462, -69], [288, -243, 498, -33], [324, 69, 462, 206], [288, 33, 498, 243], [-118, 315, 118, 413]] },
  battery_bank: { coreScale: 0.971, boxes: [[-478, -250, -364, 250], [364, -250, 478, 250], [-166, -478, 166, -332], [-166, 332, 166, 478], [-130, 348, -15, 463], [15, 348, 130, 463]] },
  // Wings, inverter, gauge; then the spine (a 140 u walkway, a quarter of the
  // core's width, from the gauge through the core to the inverter, in two
  // halves overlapping each end by 4 u) and the two arms joining the wings to
  // the core's ends at mid-height.
  solar: {
    coreScale: 0.8,
    boxes: [[-500, -260, -330, 260], [330, -260, 500, 260], [-140, 320, 140, 440], [-120, -440, 120, -350],
      [-70, -354, 70, -116], [-70, 116, 70, 324], [-334, -32, -276, 32], [276, -32, 334, 32]],
  },
  battery: { coreScale: 1.45, boxes: [[-317, -41, -165, 41], [165, -41, 317, 41]] },
  connector: { coreScale: 3.708, boxes: [[-285, -36, -214, 36], [214, -36, 285, 36], [-59, -190, 59, -142]] },
  shipyard: SHIPYARD_B_SHAPE,
  // A-heavy: the miner and reclaimer are their S4 shapes scaled by 0.89 (core
  // and boxes alike), so every part keeps 150 u inside its small slot
  // (rhombus 1300 x 750: |x|/650 + |y|/375 <= 0.5385).
  miner: { coreScale: 0.88, boxes: [[-232, -21, -106, 21], [-264, -42, -222, 42], [117, -21, 232, 21], [222, -42, 264, 42], [-53, -169, 53, -126]] },
  reclaimer: { coreScale: 0.874, boxes: [[124, -57, 247, -19], [124, 19, 247, 57], [-247, -57, -124, -19], [-247, 19, -124, 57], [-48, -152, 48, -114]] },
  // The big three are their fp11 designs scaled by 0.96 like the reactor
  // (fp11 kept 130 u to the hex edge; 150 now), core and parts alike: the
  // core is today's outline at fp11's size x 0.96. Stubs join a part to the
  // core where the design draws one.
  // Assembly plant: top tank on its stub, the level gauge on its stub (left);
  // the dashed output bay (right) is a zone, not solid.
  assembly_plant: {
    coreScale: 0.622,
    boxes: [[-200, -459, 200, -320], [-67, -324, 67, -195], [-459, -140, -359, 140], [-363, -67, -276, 67]],
    zones: [[[280, -140], [455, -140], [479, -116], [479, 116], [455, 140], [280, 140]]],
  },
  // Ore complex: ribbed tank on its stub (top); below, the truss column to the
  // lower tank, and the small gauge on its own stub.
  ore_processing_complex: {
    coreScale: 0.667,
    boxes: [[-140, -459, 140, -320], [-66, -324, 66, -196], [-120, 196, -40, 363], [-200, 359, 60, 459], [116, 196, 174, 344], [100, 340, 200, 459]],
  },
  // Deep core rig: a truss arm and capsule pod each side, the capsule sensor
  // (top), the tank and gauge (bottom), each housing reaching the core.
  deep_core_rig: {
    coreScale: 0.735,
    boxes: [[-440, -40, -275, 40], [-499, -120, -420, 120], [275, -40, 440, 40], [420, -120, 499, 120],
      [-140, -459, 140, -275], [-180, 275, 40, 449], [60, 275, 180, 449]],
  },
  // S8a, the freight dock (`span11.json`): today's dock at half size is the
  // island (core) and three tubs with their gauge rings; one crane stands on
  // the island's centre (freight dock D1: one arm, one ship at a time). The
  // whole slot inside the keep line (inradius 650 − 130) is the apron.
  // span11's two arm-tip boxes are left out: the arm is the crane rig
  // (moving, cosmetic), so a fixed solid at its drawn tip would block the
  // apron ships park on.
  freight_dock: {
    coreScale: 0.5,
    boxes: [[-161, -279, -32, -150], [-195, -313, 2, -116], [32, -279, 161, -150], [-2, -313, 195, -116],
      [-64, 139, 64, 268], [-99, 105, 99, 302]],
    apronInradius: 520,
    cranes: [[0, 0]],
  },
  // S7 — the one-hex teleporter chamber and the transit pad (the same
  // chamber): walls on the keep line, six towers, no core (the floor is open).
  // THE one source is `HEX_CHAMBER_PARTS` (`teleportPadFloor.ts`), which the
  // collider (`gateColliderParts`) also reads.
  teleporter: { gamePolys: HEX_CHAMBER_PARTS },
  pocket_pad: { gamePolys: HEX_CHAMBER_PARTS },
  // S3, storage + light production.
storage_vault: { coreScale: 1.128, boxes: [[-464, -213, -310, -58], [-500, -249, -274, -22], [-464, 58, -310, 213], [-500, 22, -274, 249], [-193, 300, 193, 435], [-233, -406, 233, -339], [145, -416, 233, -329]] },
  cargo_bay: { coreScale: 0.816, boxes: [[142, -18, 261, 18], [261, -36, 309, 36], [-261, -18, -142, 18], [-309, -36, -261, 36], [-59, -190, 59, -142]] },
  habitat_module: { coreScale: 0.696, boxes: [[137, -57, 262, 57], [-216, -40, -137, 40], [273, -34, 330, 34]] },
  tower_module: { coreScale: 0.949, boxes: [[-251, -17, -125, 17], [137, -57, 262, 57], [273, -34, 330, 34]] },
  gas_collector: { coreScale: 1.952, boxes: [[345, -63, 492, 63], [214, 214, 366, 366], [-63, 345, 63, 492], [-366, 214, -214, 366], [-492, -63, -345, 63], [-366, -366, -214, -214], [-63, -492, 63, -345], [214, -366, 366, -214]] },
  refinery: { coreScale: 1.438, boxes: [[-468, -137, -312, 137], [317, -200, 463, -54], [281, -236, 500, -17], [317, 54, 463, 200], [281, 17, 500, 236]] },
  smelter: { coreScale: 1.556, boxes: [[-140, -460, 140, -320], [330, -80, 470, 80], [-500, -120, -330, 120]] },
  silicon_works: { coreScale: 1.822, boxes: [[-188, -468, -41, -323], [41, -468, 188, -323], [-500, -166, -333, 166], [-458, -104, -375, 104], [333, -104, 500, 104]] },
  hydroponics: { coreScale: 0.6, boxes: [[-252, -46, -160, 46], [-273, -67, -139, 67], [160, -46, 252, 46], [139, -67, 273, 67]] },
  fabricator: { coreScale: 1.214, boxes: [[-125, -479, 125, -333], [333, -166, 500, 166], [-146, 333, 146, 458], [-489, -125, -386, 125]] },
  research_lab: { coreScale: 1.429, boxes: [[-500, -92, -316, 92], [-163, 327, 163, 459], [-123, 342, -20, 444], [20, 342, 123, 444], [358, -143, 459, 143]] },
  // S7b — the Large Teleporter's plate chamber: the seven-hex deck plate's
  // flower, walls on its keep line, eight towers on the petal tips, a doorway
  // at each end. THE one source is `FLOWER_CHAMBER_PARTS` (`teleportPadFloor.ts`).
  teleporter_large: { gamePolys: FLOWER_CHAMBER_PARTS },
  // S6, turrets + defence (`fp11.json`; turret, the gates, the other coastal
  // guns, aa_quad_40mm and siege_gun_80cm keep their outline as one part).
  // Every box after a kind's fp11 boxes is a NECK: the design's mount plates
  // join each pod to the core (or the next pod), so the building is one solid
  // piece, not pods floating on bare deck. A neck spans the gap with a little
  // overlap, half as tall as the smaller part it joins. The small kinds fit
  // their rhombus with 130 u room as designed; the two hex kinds are fp11
  // scaled uniformly so their parts reach 500 u (150 inside the hex inradius).
  shield_pylon: { coreScale: 1.955, boxes: [[141, -53, 246, 53], [258, -35, 328, 35], [-270, -18, -129, 18]] },
  laser_bolt_turret: { coreScale: 1.61, boxes: [[133, -60, 241, 60], [253, -36, 326, 36], [-229, -48, -133, 48], [117, -30, 137, 30], [237, -18, 257, 18], [-137, -24, -117, 24]] },
  // Core: the flat-top hex (vertex at x = ±114, the necks meet its slanted sides).
  missile_turret: { coreScale: 1.199, boxes: [[-262, -51, -137, 51], [137, -51, 262, 51], [273, -34, 330, 34], [-141, -25, -96, 25], [96, -25, 141, 25], [258, -17, 277, 17]] },
  autocannon_turret: { coreScale: 1.475, boxes: [[-248, -47, -153, 47], [-270, -69, -132, 69], [153, -47, 248, 47], [132, -69, 270, 69], [-136, -35, -114, 35], [114, -35, 136, 35]] },
  dp_mount_5in: { coreScale: 1.173, boxes: [[129, -59, 258, 59], [270, -35, 328, 35], [-211, -41, -129, 41], [113, -30, 133, 30], [254, -18, 274, 18], [-133, -20, -113, 20]] },
  mine_layer: { coreScale: 1.066, boxes: [[129, -59, 258, 59], [270, -35, 328, 35], [-270, -23, -129, 23], [113, -30, 133, 30], [254, -18, 274, 18], [-133, -12, -113, 12]] },
  // fp11 × 0.8402 (footprint 1022×1044 → 858×876): beacon pod on a long neck, two
  // emitter pods on the core's lower corners.
  territory_lock: { coreScale: 1.28, boxes: [[-73, -438, 73, -310], [-429, 127, -283, 256], [283, 127, 429, 256], [-39, -314, 39, -188], [-286, 131, -252, 173], [252, 131, 286, 173]] },
  // fp11 × 0.9257 (footprint 1040×956 → 962×884): magazines left and right, the
  // director above, the ammo gauge below.
  coastal_barbette_16in: { coreScale: 1.037, boxes: [[-481, -135, -327, 135], [327, -135, 481, 135], [-76, -442, 76, -308], [-135, 308, 135, 394], [-331, -37, -265, 37], [265, -37, 331, 37], [-37, -311, 37, -265], [-37, 265, 37, 311]] },
  // SCAP, the Capital: the ring fortress (wall, three bastions, three gates,
  // a hex keep) filling its whole deck plate, no outline core (`capitalFortress.ts`).
  capital: { gamePolys: CAPITAL_FORTRESS_PARTS, zones: CAPITAL_FORTRESS_ZONES },
  // Freight dock D6, the Freight Terminal: the whole 7-hex plate (`freightTerminal.ts`).
  freight_terminal: TERMINAL_B_SHAPE,
});

/** A kind's B-shape apron `bay` (a keep-clear zone, never solid): a
 *  pointy-top hex in the kind frame (game space, Y up), CCW from the top
 *  vertex, round that bay's centre (`structureBBays`); null without one.
 *  Fresh array. S8b: the freight dock's crane bay (`craneRig.ts`); D6: the
 *  Freight Terminal's six. */
export function structureBApron(kindId: string | null | undefined, bay = 0): OutlinePoint[] | null {
  const r = kindId != null && isStructureKindId(kindId) ? STRUCTURE_B_SHAPES[kindId]?.apronInradius : undefined;
  if (r === undefined) return null;
  const c = structureBBays(kindId)[bay];
  if (c === undefined) return null;
  const R = r / (Math.sqrt(3) / 2);
  const pts: OutlinePoint[] = [];
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 3;
    pts.push({ x: c.x + R * Math.cos(a), y: c.y + R * Math.sin(a) });
  }
  return pts;
}

/** Freight dock D6: a kind's apron centres in the kind frame (game space,
 *  Y up), in its cranes' order: the kind's centre alone when it has one
 *  apron and no `bays`; empty without an apron. Fresh array. */
export function structureBBays(kindId: string | null | undefined): OutlinePoint[] {
  const b = kindId != null && isStructureKindId(kindId) ? STRUCTURE_B_SHAPES[kindId] : undefined;
  if (b?.apronInradius === undefined) return [];
  return b.bays === undefined ? [{ x: 0, y: 0 }] : b.bays.map(([x, y]) => ({ x: x + 0, y: 0 - y }));
}

/** A kind's B-shape crane pivots in the kind frame (game space, Y up), one
 *  per crane; empty without cranes. Fresh array. S8b: the freight dock's centre
 *  crane arm (`craneRig.ts`). */
export function structureBCranes(kindId: string | null | undefined): OutlinePoint[] {
  const c = kindId != null && isStructureKindId(kindId) ? STRUCTURE_B_SHAPES[kindId]?.cranes : undefined;
  return c === undefined ? [] : c.map(([x, y]) => ({ x: x + 0, y: 0 - y }));
}

/** Kinds whose option-B parts are live: `structureParts` returns them (and so
 *  weapon hits land on them) and their footprint is the parts' bbox
 *  (`structureFootprintHalf`), and their physics collider is the parts
 *  (`structureColliderPolygons`). The footprint slices flip each kind, with
 *  placement and the collider, in one go. */
export const STRUCTURE_B_SHAPES_LIVE: ReadonlySet<StructureKindId> = new Set<StructureKindId>([
  // S4, heavy industry + mining.
  'miner', 'reclaimer', 'assembly_plant', 'ore_processing_complex', 'deep_core_rig',
  // S5, the Shipyard.
  'shipyard',
  // S7, the hex chamber pads.
  'teleporter', 'pocket_pad',
  // S7b, the Large Teleporter's plate chamber.
  'teleporter_large',
  // S8b, the freight dock (its crane bay is the apron, one centre arm).
  'freight_dock',
  // S2c / A-power, the power family; A-solar, the Solar.
  'reactor', 'battery_bank', 'battery', 'solar',
  // S6, turrets + defence. shield_pylon has B data but is NOT live: it is the
  // deck fence post, and its 656 u arms would block the gates and roads at
  // the plate corners.
  'laser_bolt_turret', 'missile_turret', 'autocannon_turret', 'dp_mount_5in', 'mine_layer', 'coastal_barbette_16in', 'territory_lock',
  // S3, storage + light production.
  'storage_vault', 'cargo_bay', 'habitat_module', 'tower_module',
  'gas_collector', 'smelter', 'refinery', 'silicon_works', 'hydroponics', 'fabricator', 'research_lab',
  // SCAP, the Capital's ring fortress.
  'capital',
  // Freight dock D6, the Freight Terminal.
  'freight_terminal',
]);

/** Is the kind's option-B shape live (`STRUCTURE_B_SHAPES_LIVE`)? The one
 *  test the fittings (cable sockets, placement ghost, build hologram) read to
 *  switch from the outline to `structureParts`. Unknown kind ⇒ false. */
export function isBShapeLive(kindId: string | null | undefined): boolean {
  return kindId != null && isStructureKindId(kindId) && STRUCTURE_B_SHAPES_LIVE.has(kindId);
}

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

/** A Y-down polygon as a CCW game-space (Y-up) polygon. */
function bPolyPart(poly: YDownPoly): OutlinePoint[] {
  const pts = poly.map(([x, y]) => ({ x, y: -y }));
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
    area2 += a.x * b.y - b.x * a.y;
  }
  return area2 < 0 ? pts.reverse() : pts;
}

/** A kind's option-B parts (core + boxes + polys), or null without a B shape. */
function buildBParts(id: StructureKindId): readonly StructurePart[] | null {
  const b = STRUCTURE_B_SHAPES[id];
  if (b === undefined) return null;
  const parts: StructurePart[] = [];
  if (b.coreScale != null) {
    const s = b.coreScale;
    parts.push(freezePart(structureOutline(id, STRUCTURE_PARTS_STYLE).map((p) => ({ x: p.x * s, y: p.y * s }))));
  }
  for (const box of b.boxes ?? []) parts.push(freezePart(bBoxPart(box)));
  for (const poly of b.polys ?? []) parts.push(freezePart(bPolyPart(poly)));
  for (const poly of b.gamePolys ?? []) parts.push(freezePart(poly));
  return Object.freeze(parts);
}

const KIND_IDS = Object.keys(STRUCTURE_OUTLINE_FAMILY) as StructureKindId[];

/** Per-kind option-B parts whether live or not (tests, later slices). */
const STRUCTURE_B_PARTS: Readonly<Partial<Record<StructureKindId, readonly StructurePart[]>>> = Object.freeze(
  Object.fromEntries(KIND_IDS.flatMap((id) => { const b = buildBParts(id); return b ? [[id, b]] : []; })),
);

function buildParts(id: StructureKindId): readonly StructurePart[] {
  const b = STRUCTURE_B_SHAPES_LIVE.has(id) ? STRUCTURE_B_PARTS[id] : undefined;
  return b ?? Object.freeze([freezePart(structureOutline(id, STRUCTURE_PARTS_STYLE))]);
}

/** Per-kind parts, built once at module load (never in a hot loop). */
const STRUCTURE_PARTS: Readonly<Record<StructureKindId, readonly StructurePart[]>> = Object.freeze(
  Object.fromEntries(KIND_IDS.map((id) => [id, buildParts(id)])) as Record<StructureKindId, readonly StructurePart[]>,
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
 *  SYMMETRIC bbox of all its parts, zones and outline (max |x|, max |y|); every other
 *  kind keeps its catalogue footprint box. */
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
  for (const zone of STRUCTURE_B_SHAPES[id]?.zones ?? []) {
    for (const [x, y] of zone) {
      hw = Math.max(hw, Math.abs(x));
      hh = Math.max(hh, Math.abs(y));
    }
  }
  // The house-look outline too: the wreck (and a non-part-face kind's
  // sockets) still follow it, so it stays inside the box (the ore complex's
  // parts are narrower than it).
  for (const p of structureOutline(id, STRUCTURE_PARTS_STYLE)) {
    hw = Math.max(hw, Math.abs(p.x));
    hh = Math.max(hh, Math.abs(p.y));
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
