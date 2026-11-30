/**
 * The Capital's option-B shape (structure shapes, slice SCAP): the owner's
 * pick "Ring fortress (B · PICKED)" from the design board. It fills the whole
 * 7-hex deck plate: a faceted ring wall in three segments, three bastions,
 * three gates (each an opening between two posts), a hex keep in the middle.
 * The three yard bays inside the ring are flat floor (art only, not solid).
 *
 * The numbers are the board's SVG (`bseg`, `bbast`, `bgate`, `capB` with the
 * keep `hx` at scale 46), drawn on the board's `plate60` hex grid: hex
 * circumradius 60, centre spacing 103.9. Board → game is one scale: the
 * board's plate hex is the game's deck hex (`DECK_HEX_SIZE` = 1300 / √3 ≈
 * 750.6, `core/hex/plates.ts`; a core test keeps them equal), so 1 board unit
 * ≈ 12.51 u. Both are pointy-top hex grids with a neighbour at 0°, so the
 * board's angles carry over. The board is Y-down; the game frame is Y-up, so
 * y is negated. The design is symmetric under that flip (bastions at 0 / 120
 * / 240°, gates at 60 / 180 / 300°), so the flip only re-winds polygons.
 *
 * Pure data, built once at module load. These polygons are the Capital's
 * entry in `STRUCTURE_B_SHAPES` (`outline.ts`, the one shape seam).
 */

type Pt = { x: number; y: number };

/** Board units → game units: the deck hex circumradius over the board's 60. */
export const CAPITAL_BOARD_SCALE = 1300 / Math.sqrt(3) / 60;

/** `bseg`: one faceted wall segment, ±46° about +x, band radius 92..118. */
const SEG: readonly (readonly [number, number])[] = [
  [82.0, -84.9], [108.6, -46.1], [118.0, 0.0], [108.6, 46.1], [82.0, 84.9],
  [63.9, 66.2], [84.7, 35.9], [92.0, 0.0], [84.7, -35.9], [63.9, -66.2],
];
/** `bbast`: one bastion on +x, x 100..150. */
const BAST: readonly (readonly [number, number])[] = [
  [100, -32], [132, -32], [150, -14], [150, 14], [132, 32], [100, 32],
];
/** `bgate`: the two posts of a gate on +x (rects x 86..122; the opening is
 *  |y| < 13 between them). */
const POSTS: readonly (readonly [number, number, number, number])[] = [
  [86, 13, 122, 29],
  [86, -29, 122, -13],
];

/** Board angles (degrees) of the wall segments / bastions and the gates. */
const WALL_DEG = [0, 120, 240] as const;
const GATE_DEG_BOARD = [60, 180, 300] as const;

/** The keep's circumradius on the board (`hx` at scale 46). */
const KEEP_R_BOARD = 46;
/** Half the gate opening on the board (the posts' inner edge, |y| = 13). */
const GATE_HALF_BOARD = 13;

/** The gate directions in the GAME frame (degrees, CCW): the board's angles
 *  negated by the y flip, which maps the set to itself. */
export const CAPITAL_GATE_DEG: readonly number[] = Object.freeze(GATE_DEG_BOARD.map((d) => (360 - d) % 360).sort((a, b) => a - b));
/** Half the width of a gate opening, game units (≈ 163 u; opening ≈ 325 u). */
export const CAPITAL_GATE_HALF_WIDTH = GATE_HALF_BOARD * CAPITAL_BOARD_SCALE;
/** The keep's circumradius, game units (≈ 575 u); its flats face the gates. */
export const CAPITAL_KEEP_RADIUS = KEEP_R_BOARD * CAPITAL_BOARD_SCALE;
/** The ring wall's inner radius, game units (≈ 1151 u): the yard between the
 *  keep and the wall is where a ship hovers to drop cargo. */
export const CAPITAL_WALL_INNER_RADIUS = 92 * CAPITAL_BOARD_SCALE;

/** A board polygon turned `deg` (board frame), scaled to game units, y
 *  flipped into the game frame, wound CCW. */
function place(poly: readonly (readonly [number, number])[], deg: number): Pt[] {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const out = poly.map(([x, y]) => ({
    x: (x * c - y * s) * CAPITAL_BOARD_SCALE + 0,
    y: -(x * s + y * c) * CAPITAL_BOARD_SCALE + 0,
  }));
  let area = 0;
  for (let i = 0; i < out.length; i++) {
    const p = out[i]!;
    const q = out[(i + 1) % out.length]!;
    area += p.x * q.y - q.x * p.y;
  }
  return area < 0 ? out.reverse() : out;
}

function rect([x0, y0, x1, y1]: readonly [number, number, number, number]): (readonly [number, number])[] {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

/** The keep: a pointy-top hex (corners at 30° + 60°·k), flats facing the gates. */
const KEEP: readonly (readonly [number, number])[] = Array.from({ length: 6 }, (_, k) => {
  const a = ((30 + 60 * k) * Math.PI) / 180;
  return [KEEP_R_BOARD * Math.cos(a), KEEP_R_BOARD * Math.sin(a)] as const;
});

/** The ring fortress's solid parts in the Capital's kind frame (game units,
 *  Y-up, CCW; a wall segment is concave, the rest convex). Order: the three
 *  wall segments, the three bastions, the six gate posts, the keep. */
export const CAPITAL_FORTRESS_PARTS: readonly (readonly Pt[])[] = [
  ...WALL_DEG.map((d) => place(SEG, d)),
  ...WALL_DEG.map((d) => place(BAST, d)),
  ...GATE_DEG_BOARD.flatMap((d) => POSTS.map((p) => place(rect(p), d))),
  place(KEEP, 0),
];

/** A board polygon turned `deg` (board frame) and scaled, kept Y DOWN (the
 *  board's own frame, as `StructureBShape.zones` takes them). */
function boardScaled(poly: readonly (readonly [number, number])[], deg: number): [number, number][] {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return poly.map(([x, y]) => [(x * c - y * s) * CAPITAL_BOARD_SCALE, (x * s + y * c) * CAPITAL_BOARD_SCALE]);
}

/** The yard's circumradius on the board: the wall segments' inner facet
 *  corners (92), so the yard meets the walls with no sliver between (it
 *  overlaps the posts, whose inner edge is x = 86: zones may overlap parts). */
const YARD_R_BOARD = 92;
/** The yard: inside the ring, a 12-gon at {@link YARD_R_BOARD}. */
const YARD: readonly (readonly [number, number])[] = Array.from({ length: 12 }, (_, k) => {
  const a = ((15 + 30 * k) * Math.PI) / 180;
  return [YARD_R_BOARD * Math.cos(a), YARD_R_BOARD * Math.sin(a)] as const;
});
/** A gate's mouth and apron: the opening between its two posts and the
 *  approach out towards the bastions' reach (x 86..141), as wide as the posts
 *  (|y| < 29), so no building stands in or before a gate. 141 keeps the
 *  turned apron inside the solid parts' bounding box (the footprint does not
 *  grow: 141·sin 60° + 29·cos 60° < the parts' 136.9 board half-height). */
const MOUTH: readonly (readonly [number, number])[] = [[86, -29], [141, -29], [141, 29], [86, 29]];

/** The ring fortress's ZONES (`StructureBShape.zones`, Y DOWN, not solid):
 *  the yard and the three gate mouths with their aprons. Ships fly through them (the drop
 *  yard); no building may stand on one, so the Capital takes its whole plate
 *  for placement (`structurePlacementParts`). */
export const CAPITAL_FORTRESS_ZONES: readonly (readonly (readonly [number, number])[])[] = [
  boardScaled(YARD, 0),
  ...GATE_DEG_BOARD.map((d) => boardScaled(MOUTH, d)),
];
