/**
 * A deterministic, RULE-VALID structure base for scale measurement (plan
 * soft-leaping-truffle v2, phase A0; deck only 12b: laid on the hex deck).
 *
 * Every base is a deck base, so the scale base is one too: `n` bought
 * buildings (a Solar / Battery / Cargo Bay / Turret mix, phase set by the
 * seed) handed to the base generator's own deck layout (`layDeckBase`, the
 * dense per-plate cap so it packs like a field base). The Capital anchors the
 * origin plate at (0, 0), connector anchors lay the other plates, and with
 * `fence` the deck is ringed as a real fenced base is (seam pylons, road
 * gates) with the turrets on bastion plates outside the ring. Every placement
 * and link passes the player's deck rules through `Builder`, in the order the
 * edges are listed — locked by `structureLattice.test.ts`.
 *
 * Counts: `n` is the buildings bought; the plate anchors (Capital included),
 * the fence and its roads are extra, and Solars are added while the base
 * runs short of power (a fence draws more than a tiny base makes). A base
 * the deck cannot hold whole (past `LATTICE_MAX_N`) THROWS: a scale base
 * never measures short.
 *
 * Pure + zone-blind (no I/O). Not on a hot path (built once per room create).
 */
import { getStructureKind, type StructureKindId } from '../../shared-types/structureKinds.js';
import { DECK_HEXES_PER_PLATE_DENSE, layDeckBase } from '../bases/growDeck.js';
import { deckExtent, type BaseExtent } from '../bases/baseSite.js';
import type { GrownPlacement } from '../bases/growBuilder.js';
import type { Want } from '../bases/roleUnits.js';

/** One laid structure (the generator's placement: kind, pose, deck turn). */
export type LatticePlacement = GrownPlacement;

export interface StructureLattice {
  placements: LatticePlacement[];
  /** Index pairs into `placements`, in an order every `canConnect` passes. */
  edges: Array<readonly [number, number]>;
  /** Shield pylons in the fence (gates not counted). */
  fencePylons: number;
  /** Shield Gates in the fence. */
  fenceGates: number;
}

export interface LatticeOptions {
  /** Buildings bought (plate anchors, Capital, fence and roads extra). */
  n: number;
  seed: number;
  /** Ring the deck with a shield fence (gates and roads, guns outside). */
  fence?: boolean;
}

/** Most buildings one deck base holds whole, fenced or not (900 unfenced /
 *  850 fenced fit at seed 7; kept under both). */
export const LATTICE_MAX_N = 800;

/** Leaf kind mix (per 20 buildings): 9 solar, 4 battery, 4 cargo bay, 3 turret. */
const LEAF_CYCLE: readonly StructureKindId[] = [
  'solar', 'battery', 'solar', 'cargo_bay', 'solar', 'turret', 'solar', 'battery', 'solar', 'cargo_bay',
  'solar', 'turret', 'solar', 'battery', 'solar', 'cargo_bay', 'solar', 'battery', 'cargo_bay', 'turret',
];
/** Kinds that count as bought buildings (the rest are anchors, fence, roads). */
const BOUGHT: ReadonlySet<string> = new Set(LEAF_CYCLE);
/** Most re-layouts spent adding Solars until the base runs. */
const POWER_PASSES = 4;

/** Integer mix (FNV-style) so the leaf-kind phase is seed-dependent. */
function mix(seed: number, a: number): number {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  h = Math.imul(h ^ a, 0x01000193) >>> 0;
  return h;
}

export function buildStructureLattice(opts: LatticeOptions): StructureLattice {
  const n = Math.max(1, Math.floor(opts.n));
  if (n > LATTICE_MAX_N) throw new Error(`structure lattice: n=${n} is past one deck base (max ${LATTICE_MAX_N})`);
  const fence = opts.fence === true;
  const phase = mix(opts.seed, n) % LEAF_CYCLE.length;
  const wants: Want[] = [];
  const guns: Want[] = [];
  for (let i = 0; i < n; i++) {
    const kind = LEAF_CYCLE[(phase + i) % LEAF_CYCLE.length]!;
    (fence && kind === 'turret' ? guns : wants).push({ kind });
  }
  const solar = getStructureKind('solar');
  for (let pass = 0; ; pass++) {
    const d = layDeckBase(wants, DECK_HEXES_PER_PLATE_DENSE, fence ? guns : null);
    const placements = d.B.placements;
    let net = 0, bought = 0;
    for (const p of placements) {
      const k = getStructureKind(p.kind);
      net += k.powerOutput - k.powerConsumption;
      if (BOUGHT.has(p.kind)) bought++;
    }
    if (bought < wants.length + guns.length) throw new Error(`structure lattice: the deck left out ${wants.length + guns.length - bought} of ${n} buildings`);
    if (net >= 0 || pass >= POWER_PASSES) {
      return { placements, edges: d.B.edges, fencePylons: d.fencePylons, fenceGates: d.fenceGates };
    }
    // Short of power: one more Solar per Solar's worth of deficit, laid again.
    for (let s = Math.ceil(-net / (solar.powerOutput - solar.powerConsumption)); s > 0; s--) wants.push({ kind: 'solar' });
  }
}

/** The lattice's deck extent (every plate's whole 7 hexes, structures and
 *  fence included): where a room parks a ship clear of the base. */
export function latticeExtent(lat: StructureLattice): BaseExtent {
  return deckExtent(lat.placements);
}
