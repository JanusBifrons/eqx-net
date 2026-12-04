/**
 * Contract deals D1 — who a supply contract is open to. `all` (absent) is any
 * pilot who isn't hostile; `allies` is pilots the poster counts as allied
 * (`relationOf` → 'allied'); `pilots` is a named list of player ids. One dock
 * may hold one contract per good PER audience, so the same good can carry a
 * public price and an allies-only one.
 */
import { z } from 'zod';
import type { Relation } from './relations.js';

export const DEAL_AUDIENCES = ['all', 'allies', 'pilots'] as const;
export type DealAudience = (typeof DEAL_AUDIENCES)[number];
/** Most pilots one named deal may list. */
export const MAX_DEAL_PILOTS = 8;
export const DealPilotsSchema = z.array(z.string().min(1).max(64)).min(1).max(MAX_DEAL_PILOTS);

export interface DealTerms { audience?: DealAudience; pilots?: readonly string[] }

/** The key that tells two contracts for one good on one dock apart. */
export function audienceKey(t: DealTerms): string {
  const a = t.audience ?? 'all';
  if (a !== 'pilots') return a;
  return 'pilots:' + [...(t.pilots ?? [])].sort().join(',');
}

/** Is this deal open to `playerId`, whose relation to the poster is `relation`?
 *  Never to the poster's own side (`self`) or a hostile. */
export function dealOpenTo(t: DealTerms, relation: Relation, playerId: string): boolean {
  if (relation === 'self' || relation === 'hostile') return false;
  const a = t.audience ?? 'all';
  if (a === 'all') return true;
  if (a === 'allies') return relation === 'allied' || relation === 'friendly';
  return t.pilots?.includes(playerId) === true;
}
