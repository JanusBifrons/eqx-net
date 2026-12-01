/**
 * Freight dock D6 — the Freight Terminal's option-B shape (the owner's
 * approved mock-up, plan D6): the large dock fills the whole 7-hex deck
 * plate. The centre hex is the HUB (solid): a flat-top hex plinth carrying
 * today's dock house (the core, `coreScale`), four storage tubs and six
 * crane seats, one on each hub corner. Each of the six outer hexes is a BAY:
 * a pointy-top apron hex (a zone, never solid) a ship parks on, served by
 * the crane on the hub corner facing it.
 *
 * Numbers in game units, Y DOWN like every `StructureBShape` field (the
 * design is symmetric under the flip). Bay centres sit one deck-hex step out
 * (`DECK_HEX` centre spacing 1300, a neighbour at 0°, then every 60°); each
 * bay apron has the small dock's inradius (520), so a bay is the small
 * dock's apron, six times. Pure data, built once at module load; the entry
 * in `STRUCTURE_B_SHAPES` (`outline.ts`) reads these.
 */

/** Deck hex centre spacing (`core/hex/plates.ts` `DECK_HEX_SIZE` × √3). */
const BAY_STEP = 1300;
/** Each bay's apron inradius (the small dock's: `FREIGHT_DOCK` apron). */
export const TERMINAL_BAY_INRADIUS = 520;
/** The hub plinth: a flat-top hex of this circumradius on the centre hex. */
const HUB_R = 600;
/** The crane seats: on each hub corner, this far from the centre. */
const PIVOT_R = 520;

type P = readonly [number, number];

/** The six directions, 0° then every 60° (Y down: +60° is clockwise on
 *  screen, so the list runs the same way round in both frames). */
const DIRS: readonly P[] = Array.from({ length: 6 }, (_, i) => {
  const a = (i * Math.PI) / 3;
  return [Math.round(Math.cos(a) * 1e6) / 1e6, Math.round(Math.sin(a) * 1e6) / 1e6] as const;
});

const at = (r: number, [dx, dy]: P): P => [Math.round(dx * r), Math.round(dy * r)] as const;

/** The hub plinth (solid), flat-top: vertices on the six directions. */
export const TERMINAL_HUB: readonly P[] = DIRS.map((d) => at(HUB_R, d));

/** The crane pivots, one per bay, in bay order. */
export const TERMINAL_CRANES: readonly P[] = DIRS.map((d) => at(PIVOT_R, d));

/** The bay (apron) centres, in the cranes' order. */
export const TERMINAL_BAYS: readonly P[] = DIRS.map((d) => at(BAY_STEP, d));

/** The bay aprons as zones (keep-clear, not solid): pointy-top hexes round
 *  each bay centre, so no other building is placed on a bay. */
export const TERMINAL_BAY_ZONES: readonly (readonly P[])[] = TERMINAL_BAYS.map(([cx, cy]) => {
  const R = TERMINAL_BAY_INRADIUS / (Math.sqrt(3) / 2);
  return Array.from({ length: 6 }, (_, i) => {
    const a = Math.PI / 2 + (i * Math.PI) / 3;
    return [Math.round(cx + R * Math.cos(a)), Math.round(cy + R * Math.sin(a))] as const;
  });
});

/** Four storage tubs on the hub, clear of the house (|y| ≤ 160 at core
 *  scale 0.8) and of the crane seats: a tank box and its gauge-ring box,
 *  concentric (the dock art's tub rule). */
export const TERMINAL_TUB_BOXES: readonly (readonly [number, number, number, number])[] = [
  [-100, -330], [100, -330], [-100, 330], [100, 330],
].flatMap(([x, y]) => [
  [x! - 52, y! - 52, x! + 52, y! + 52] as const,
  [x! - 80, y! - 80, x! + 80, y! + 80] as const,
]);

/** The Terminal's `STRUCTURE_B_SHAPES` entry (`outline.ts`): the hub hex
 *  plinth (solid) carrying the dock house at 0.8, four tubs and six crane
 *  seats; six bay aprons (zones) on the outer hexes, one per crane. */
export const TERMINAL_B_SHAPE = {
  coreScale: 0.8,
  boxes: TERMINAL_TUB_BOXES,
  polys: [TERMINAL_HUB],
  zones: TERMINAL_BAY_ZONES,
  apronInradius: TERMINAL_BAY_INRADIUS,
  cranes: TERMINAL_CRANES,
  bays: TERMINAL_BAYS,
} as const;
