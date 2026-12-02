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

export function openSupply(nameOf: (playerId: string) => string | null): OpenSupply[] {
  const book = getSupplyBook();
  if (book === null) return [];
  // The board's clock is the wall (`endsAtMs`); a contract lapses in game time.
  // eslint-disable-next-line no-restricted-properties -- real time: the board's endsAtMs is wall-clock ms
  const wallNow = Date.now();
  const now = gameNow();
  const out: OpenSupply[] = [];
  for (const c of book.all()) {
    if (isSealedSectorKey(c.sectorKey)) continue;
    out.push({
      id: `${c.dockUid}:${c.good}`, good: c.good, qty: c.qty, price: c.price, sectorKey: c.sectorKey,
      posterName: nameOf(c.poster), endsAtMs: wallNow + Math.max(0, c.expiresAt - now),
    });
  }
  return out;
}
