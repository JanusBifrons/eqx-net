/**
 * Factions F5 C4 — a company's prices. On its turn a company raises what
 * pilots pay at its docks when its own stock of what it makes runs low, and
 * cuts it when stock piles up (`MARKUP_STEP` a move, between `MARKUP_MIN_PCT`
 * and `MARKUP_MAX_PCT` around the market price). The markup applies to what
 * the company SELLS: a pilot buying at its dock (`dockBuyPrice`, the money
 * already goes to the owner's treasury) and its convoy sales to other
 * factions (`npcConvoySale`). What a dock pays a pilot who sells to it is
 * still the market's (that money is not the company's), so it is not marked.
 *
 * The rates live in the per-faction rate book the trade tax uses
 * (`NpcTradeTax`, its own bounds), saved as the `economy_state` row
 * `company_markup`; one instance per server, installed at boot.
 */
import { TARGET_MINUTES, type BaseTradeView } from '../../core/economy/convoys.js';
import { GOOD_IDS } from '../../shared-types/goods.js';
import { parseOwner } from '../../shared-types/relations.js';
import { companiesOnly, type FactionMove } from './factionTurn.js';
import { NpcTradeTax, type RateBounds } from './npcTradeTax.js';
import { npcPayer } from './stationTaxes.js';

export const MARKUP_MIN_PCT = -20;
export const MARKUP_MAX_PCT = 20;
export const MARKUP_STEP = 5;
export const COMPANY_MARKUP_KEY = 'company_markup';
export const MARKUP_BOUNDS: RateBounds = { min: MARKUP_MIN_PCT, max: MARKUP_MAX_PCT, def: 0, step: MARKUP_STEP };
/** Below this share of its target stock a company raises its prices. */
export const PRICE_RAISE_BELOW = 0.5;
/** Above this share it cuts them. */
export const PRICE_CUT_ABOVE = 2;
/** After a price change, the same change waits this long (game ms). */
export const PRICE_MOVE_COOLDOWN_MS = 15 * 60_000;

let installed: NpcTradeTax | null = null;

/** Boot installs the server's one markup book (null: every markup 0). */
export function setCompanyMarkup(m: NpcTradeTax | null): void {
  installed = m;
}

export function newCompanyMarkup(deps: { restore?: string | null; save?(payloadJson: string): void } = {}): NpcTradeTax {
  return new NpcTradeTax({ ...deps, bounds: MARKUP_BOUNDS });
}

/** A faction's markup, percent (0 when none is set). */
export function companyMarkupPct(faction: string): number {
  return installed?.pct(faction) ?? 0;
}

/** What a pilot pays per unit at a dock owned by `owner`: the market's
 *  `buy` with the owning faction's markup. */
export function dockBuyPrice(owner: string, sectorKey: string | null | undefined, buy: number): number {
  const f = npcPayer(owner, sectorKey);
  const m = f === null ? 0 : companyMarkupPct(f);
  return m === 0 ? buy : (buy * (100 + m)) / 100;
}

/** A company's stock of what its bases make, as a share of what they make in
 *  the convoy target time; null when its bases make nothing. */
export function stockShare(company: string, views: readonly BaseTradeView[]): number | null {
  let have = 0;
  let target = 0;
  for (const v of views) {
    if (parseOwner(v.key.slice(v.key.indexOf('|') + 1)).faction !== company) continue;
    for (const g of GOOD_IDS) {
      const make = v.makes[g] ?? 0;
      if (make <= 0) continue;
      target += make * TARGET_MINUTES;
      have += (v.stock[g] ?? 0);
    }
  }
  return target > 0 ? have / target : null;
}

/** The two price moves (companies only): raise when short, cut when piling up. */
export function priceMoves(book: () => NpcTradeTax | null, views: () => readonly BaseTradeView[]): { raise: FactionMove; cut: FactionMove } {
  const share = (f: string): number | null => stockShare(f, views());
  return {
    raise: companiesOnly({
      id: 'raise_prices',
      canDo: (l) => { const s = share(l.faction); const b = book(); return s !== null && s < PRICE_RAISE_BELOW && b !== null && b.pct(l.faction) < MARKUP_MAX_PCT; },
      act: (l) => book()?.step(l.faction, 1) ?? false,
      cooldownMs: PRICE_MOVE_COOLDOWN_MS,
    }),
    cut: companiesOnly({
      id: 'cut_prices',
      canDo: (l) => { const s = share(l.faction); const b = book(); return s !== null && s > PRICE_CUT_ABOVE && b !== null && b.pct(l.faction) > MARKUP_MIN_PCT; },
      act: (l) => book()?.step(l.faction, -1) ?? false,
      cooldownMs: PRICE_MOVE_COOLDOWN_MS,
    }),
  };
}
