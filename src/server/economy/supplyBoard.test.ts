/** Deals D4 — the Contracts board shows a restricted deal only to a signed-in
 *  viewer it is open to; a guest sees public deals only. */
import { describe, expect, it } from 'vitest';
import { boardShows } from './supplyBoard.js';
import { createRelationContext } from '../../shared-types/relations.js';
import { defaultFactionPolicy } from '../../shared-types/factions.js';

const standing = { of: (from: string, to: string): number => (from === 'ace' && to === 'bex' ? 90 : 0) };
const rel = createRelationContext({ standing, policyOf: (f) => ({ ...defaultFactionPolicy(f), alliedAbove: 50 }) });

describe('who sees a deal on the Contracts board (deals D4)', () => {
  it('a public deal: everyone, guests included', () => {
    expect(boardShows({ poster: 'ace' }, null, rel)).toBe(true);
    expect(boardShows({ poster: 'ace' }, 'kade', rel)).toBe(true);
  });

  it('a named deal: only its pilots, never a guest', () => {
    const d = { poster: 'ace', audience: 'pilots' as const, pilots: ['bex'] };
    expect(boardShows(d, null, rel)).toBe(false);
    expect(boardShows(d, 'bex', rel)).toBe(true);
    expect(boardShows(d, 'kade', rel)).toBe(false);
  });

  it('an allies deal: only pilots past the poster\'s allied line', () => {
    const d = { poster: 'ace', audience: 'allies' as const };
    expect(boardShows(d, 'bex', rel)).toBe(true);
    expect(boardShows(d, 'kade', rel)).toBe(false);
    expect(boardShows(d, null, rel)).toBe(false);
  });
});
