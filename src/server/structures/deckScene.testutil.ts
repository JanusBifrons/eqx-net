/**
 * Test-only: a minimal deck base for server structure tests. Every room is a
 * deck room: a player structure stands on its owner's plate, and a plate comes
 * from an anchor (the Capital, or a connector at a plate centre). This lays the
 * Capital on plate (0, 0) (its ring fortress fills it) and connectors on the
 * plates asked for, and names the world centres of the hexes other buildings
 * stand on. Same pattern as `roadNoCable.test.ts`.
 */
import { HEX_DIRS } from '../../core/hex/hex.js';
import { deckHexCentreInto, plateCentreHex } from '../../core/hex/plates.js';
import type { StructureRegistry } from './StructureRegistry.js';

/** A world point. */
export interface DeckPoint { x: number; y: number }

/** `StructurePlacementSubsystem.place`'s shape (a test may wrap it). */
export type DeckPlaceFn = (
  owner: string, kind: string, x: number, y: number, opts?: { rot?: number },
) => string | null;

/** The plate a scene's buildings stand on by default: a connector anchors
 *  it, next to the Capital's plate (0, 0). */
export const SITE_PLATE = { i: 1, j: 0 } as const;

/**
 * World centre of a hex of plate (i, j): `k` = -1 is the plate centre (the
 * anchor's spot), 0..5 the outer hex in `HEX_DIRS` order.
 */
export function deckSpot(i: number, j: number, k = -1): DeckPoint {
  const c = plateCentreHex(i, j);
  const d = k < 0 ? null : HEX_DIRS[k]!;
  return deckHexCentreInto(c.q + (d?.q ?? 0), c.r + (d?.r ?? 0), { x: 0, y: 0 });
}

/** The outer hexes of `SITE_PLATE` clear of the Capital's ring on plate
 *  (0, 0) for any building up to a battery bank or a Solar either way up.
 *  Hex 2 (left) faces the Capital: a wide building there (a freight dock)
 *  overlaps its ring, so it is left out. */
export const SITE_FREE_HEXES: readonly number[] = [0, 1, 3, 4, 5];

/** Hex `n` of `SITE_FREE_HEXES`. */
export function siteHex(n: number): DeckPoint {
  return deckSpot(SITE_PLATE.i, SITE_PLATE.j, SITE_FREE_HEXES[n]!);
}

/** The anchor spot (centre) of `SITE_PLATE`. */
export function siteAnchor(): DeckPoint {
  return deckSpot(SITE_PLATE.i, SITE_PLATE.j);
}

/**
 * Turn the room's deck on, lay `owner`'s Capital on plate (0, 0) and a
 * connector anchor at the centre of each plate in `plates` (default
 * `SITE_PLATE`). Throws if any placement is refused.
 */
export function layDeckBase(
  registry: StructureRegistry,
  place: DeckPlaceFn,
  owner: string,
  plates: ReadonlyArray<{ i: number; j: number }> = [SITE_PLATE],
): { capital: string; anchors: string[] } {
  registry.deck = true;
  const o = deckSpot(0, 0);
  const capital = place(owner, 'capital', o.x, o.y);
  if (capital === null) throw new Error('deckScene: capital refused');
  const anchors = plates.map((p) => {
    const at = deckSpot(p.i, p.j);
    const id = place(owner, 'connector', at.x, at.y);
    if (id === null) throw new Error(`deckScene: anchor (${p.i}, ${p.j}) refused`);
    return id;
  });
  return { capital, anchors };
}

/**
 * Outer hex `n` of plate (i, j) with no structure standing within `clear` of
 * its centre, the free hexes ordered furthest from the world origin first (so
 * the first ones face away from a Capital on plate (0, 0)). For tests on a
 * seeded deck room (`DECK_TEST_OPTS`: the Capital on (0, 0), a connector
 * anchoring (-1, 0)). Throws when there are not enough free hexes.
 */
export function freeOuterHex(
  registry: Pick<StructureRegistry, 'all'>, i: number, j: number, n = 0, clear = 600,
): DeckPoint {
  const free: DeckPoint[] = [];
  for (let k = 0; k < HEX_DIRS.length; k++) {
    const p = deckSpot(i, j, k);
    let taken = false;
    for (const s of registry.all()) if (Math.hypot(s.x - p.x, s.y - p.y) < clear) { taken = true; break; }
    if (!taken) free.push(p);
  }
  free.sort((a, b) => Math.hypot(b.x, b.y) - Math.hypot(a.x, a.y));
  const p = free[n];
  if (!p) throw new Error(`deckScene: plate (${i}, ${j}) has no free outer hex ${n}`);
  return p;
}
