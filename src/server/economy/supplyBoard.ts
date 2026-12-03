/**
 * Contracts plan C5 — the open supply contracts, as the Contracts board
 * (`GET /galaxy/contracts`) lists them: one row per contract, the poster by
 * display name (never an id), sealed sectors left out. A polled HTTP read,
 * off the tick.
 */
import type { OpenSupply } from '../livingworld/contractsProvider.js';
import { isSealedSectorKey } from '../rooms/sealedSectors.js';
import { gameNow } from '../time/gameTime.js';
import { getSupplyBook } from './SupplyBook.js';
import { dealOpenTo } from '../../shared-types/dealAudience.js';
import { createRelationContext, relationOf, type RelationContext } from '../../shared-types/relations.js';
import { SINK_STANDING, sinkPolicyOf } from './tradeSink.js';
import { canonicalPlayerId } from '../identity/AccountPlayerRegistry.js';

/** Deals D4 — relations for the board, off any room: the standing web and
 *  policies the rooms use (no room-local hostile acts; the dock re-checks). */
let boardCtx: RelationContext | null = null;
const ctx = (): RelationContext => (boardCtx ??= createRelationContext({ standing: SINK_STANDING, policyOf: sinkPolicyOf }));

/** Is this contract shown to `viewer` (a signed-in canonical player id, or
 *  null for a guest)? A public deal to anyone; a restricted one only to a
 *  viewer it is open to (named ids resolve through account merges). */
export function boardShows(c: { poster: string; audience?: 'all' | 'allies' | 'pilots'; pilots?: string[] }, viewer: string | null, rel: RelationContext = ctx()): boolean {
  if ((c.audience ?? 'all') === 'all') return true;
  if (viewer === null) return false;
  if (c.audience === 'pilots') return c.pilots?.some((p) => canonicalPlayerId(p) === viewer) === true && viewer !== c.poster;
  return dealOpenTo(c, relationOf(viewer, c.poster, rel), viewer);
}

export function openSupply(nameOf: (playerId: string) => string | null, viewer: string | null = null): OpenSupply[] {
  const book = getSupplyBook();
  if (book === null) return [];
  // The board's clock is the wall (`endsAtMs`); a contract lapses in game time.
  // eslint-disable-next-line no-restricted-properties -- real time: the board's endsAtMs is wall-clock ms
  const wallNow = Date.now();
  const now = gameNow();
  const out: OpenSupply[] = [];
  for (const c of book.all()) {
    if (isSealedSectorKey(c.sectorKey) || !boardShows(c, viewer)) continue;
    out.push({
      id: `${c.dockUid}:${c.good}`, good: c.good, qty: c.qty, price: c.price, sectorKey: c.sectorKey,
      posterName: nameOf(c.poster), endsAtMs: wallNow + Math.max(0, c.expiresAt - now),
      ...((c.audience ?? 'all') !== 'all' ? { forYou: true } : {}),
    });
  }
  return out;
}
