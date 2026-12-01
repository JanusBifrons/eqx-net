/**
 * Test fixtures DERIVED from the baked galaxy, so a test that needs "a
 * chokepoint" or "two sectors with no shared edge" keeps locking the same
 * behaviour when the map is regenerated (no seed-specific keys).
 */
import { GALAXY_SECTORS, getNeighbours, getSector, isNeighbour } from './galaxy.js';

/** The core region's id. */
const CORE = 'core';

/** One frontier region's chokepoint, and sectors either side of it. */
export interface ChokepointRoute {
  /** The core end of the chokepoint. */
  core: string;
  /** The frontier end (the region's gateway sector). */
  gate: string;
  /** A frontier sector one hop past `gate`, not adjacent to `core` (2 hops from it). */
  beyond: string;
  /** Another core neighbour of `core` (not `gate`): 3 hops from `beyond`. */
  coreSide: string;
}

/**
 * The first chokepoint (by core key, then frontier key) whose gateway has a
 * frontier neighbour past it. The frontier side reaches the core only
 * through this edge (`galaxy.test.ts`: one chokepoint per region), so every
 * route between `beyond` and the core runs `beyond → gate → core`.
 */
export function chokepointRoute(): ChokepointRoute {
  const edges: Array<[string, string]> = [];
  for (const s of GALAXY_SECTORS) {
    if (s.region !== CORE) continue;
    for (const n of s.neighbours) if (getSector(n)!.region !== CORE) edges.push([s.key, n]);
  }
  edges.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
  for (const [core, gate] of edges) {
    const beyond = getNeighbours(gate)
      .map((s) => s.key)
      .filter((k) => k !== core && getSector(k)!.region !== CORE && !isNeighbour(core, k))
      .sort()[0];
    const coreSide = getNeighbours(core)
      .map((s) => s.key)
      .filter((k) => getSector(k)!.region === CORE)
      .sort()[0];
    if (beyond !== undefined && coreSide !== undefined) return { core, gate, beyond, coreSide };
  }
  throw new Error('galaxy has no chokepoint with a sector past its gateway');
}

/** The first sector (galaxy order) that is neither `from` nor one of its neighbours. */
export function nonNeighbourOf(from: string): string {
  const s = GALAXY_SECTORS.find((x) => x.key !== from && !isNeighbour(from, x.key));
  if (s === undefined) throw new Error(`every sector neighbours ${from}`);
  return s.key;
}
