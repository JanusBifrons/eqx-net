/**
 * Factions F4 M2 — a power's trade tax. Each NPC faction that keeps money
 * takes a cut of supply contracts filled in sectors it holds (contracts C4,
 * `contractCutPct`); until F4 that was the fixed `NPC_CONTRACT_CUT_PCT`. A
 * region power now sets its own rate on its turn (the tax moves below),
 * between `NPC_TRADE_TAX_MIN_PCT` and `NPC_TRADE_TAX_MAX_PCT`, and the toll on
 * its own teleporter pads scales with it (`npcTollPer1000`). Every other
 * faction keeps the default.
 *
 * Saved as one `economy_state` row (`npc_trade_tax`), written when a rate
 * changes (a turn's move: rare). One instance per server, installed at boot
 * (`setNpcTradeTax`); with none installed every rate is the default.
 *
 * The same per-faction rate book holds the companies' price markups (F5 C4,
 * `companyPrices.ts`): another instance, with its own bounds, step and row.
 */
import { NPC_CONTRACT_CUT_PCT } from '../../shared-types/factionPolicy.js';
import { powersOnly, type FactionMove } from './factionTurn.js';

export const NPC_TRADE_TAX_MIN_PCT = 2;
export const NPC_TRADE_TAX_MAX_PCT = 10;
/** The `economy_state` key the rates are saved under. */
export const NPC_TRADE_TAX_KEY = 'npc_trade_tax';
/** A power short of money raises its tax (one step a turn at most). */
export const TAX_RAISE_BELOW = 20_000;
/** A rich power cuts its tax. */
export const TAX_CUT_ABOVE = 150_000;
/** After a tax change, the same change waits this long (game ms). */
export const TAX_MOVE_COOLDOWN_MS = 15 * 60_000;

/** A rate book's range, default and step (F5: the markups use their own). */
export interface RateBounds { min: number; max: number; def: number; step: number }
const TAX_BOUNDS: RateBounds = { min: NPC_TRADE_TAX_MIN_PCT, max: NPC_TRADE_TAX_MAX_PCT, def: NPC_CONTRACT_CUT_PCT, step: 1 };

export class NpcTradeTax {
  private readonly rates = new Map<string, number>();
  private readonly b: RateBounds;

  constructor(private readonly deps: { restore?: string | null; save?(payloadJson: string): void; bounds?: RateBounds } = {}) {
    this.b = deps.bounds ?? TAX_BOUNDS;
    if (!deps.restore) return;
    try {
      const t = JSON.parse(deps.restore) as Record<string, unknown>;
      for (const [f, v] of Object.entries(t)) {
        if (typeof v === 'number' && Number.isInteger(v) && v >= this.b.min && v <= this.b.max) this.rates.set(f, v);
      }
    } catch { /* corrupt row: every rate the default */ }
  }

  /** `faction`'s cut, percent. */
  pct(faction: string): number {
    return this.rates.get(faction) ?? this.b.def;
  }

  /** Move the rate one step up (+1) or down (−1); false at the bound. */
  step(faction: string, dir: 1 | -1): boolean {
    const now = this.pct(faction);
    const next = now + dir * this.b.step;
    if (next < this.b.min || next > this.b.max) return false;
    this.rates.set(faction, next);
    this.deps.save?.(JSON.stringify(this.readout()));
    return true;
  }

  /** Every rate set away from the default (readout and saving). */
  readout(): Record<string, number> {
    return Object.fromEntries(this.rates);
  }
}

let installed: NpcTradeTax | null = null;

/** Boot installs the server's one instance (null in tests: defaults). */
export function setNpcTradeTax(t: NpcTradeTax | null): void {
  installed = t;
}

/** An NPC faction's contract cut, percent (the default when none is set). */
export function npcTradeTaxPct(faction: string): number {
  return installed?.pct(faction) ?? NPC_CONTRACT_CUT_PCT;
}

/** The toll on a pad an NPC faction owns, scaled by its tax from `per1000`
 *  (the toll set at the default rate). */
export function npcTollPer1000(faction: string, per1000: number): number {
  return Math.round((per1000 * npcTradeTaxPct(faction)) / NPC_CONTRACT_CUT_PCT);
}

/** The two tax moves (powers only): raise when short, cut when rich. */
export function taxMoves(tax: NpcTradeTax): { raise: FactionMove; cut: FactionMove } {
  return {
    raise: powersOnly({
      id: 'raise_tax',
      canDo: (l) => l.treasury < TAX_RAISE_BELOW && tax.pct(l.faction) < NPC_TRADE_TAX_MAX_PCT,
      act: (l) => tax.step(l.faction, 1),
      cooldownMs: TAX_MOVE_COOLDOWN_MS,
    }),
    cut: powersOnly({
      id: 'cut_tax',
      canDo: (l) => l.treasury > TAX_CUT_ABOVE && tax.pct(l.faction) > NPC_TRADE_TAX_MIN_PCT,
      act: (l) => tax.step(l.faction, -1),
      cooldownMs: TAX_MOVE_COOLDOWN_MS,
    }),
  };
}
