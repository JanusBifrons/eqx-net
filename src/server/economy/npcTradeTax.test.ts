/**
 * Factions F4 M2 — a power's trade tax: the contract cut it takes in sectors
 * it holds moves 2–10 % on its turn (raise when short, cut when rich), is
 * saved, and the toll on its own teleporter pads follows it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { NPC_CONTRACT_CUT_PCT } from '../../shared-types/factionPolicy.js';
import { contractCutPct } from './contractCut.js';
import { FactionTurns, HOLD_MOVE } from './factionTurn.js';
import {
  NPC_TRADE_TAX_MAX_PCT, NPC_TRADE_TAX_MIN_PCT, NpcTradeTax, npcTollPer1000, npcTradeTaxPct, setNpcTradeTax, taxMoves,
} from './npcTradeTax.js';

afterEach(() => setNpcTradeTax(null));

describe('a power\'s trade tax (F4 M2)', () => {
  it('defaults to the old fixed cut; a set rate is what the contract cut reads; pad tolls follow', () => {
    expect(npcTradeTaxPct('core')).toBe(NPC_CONTRACT_CUT_PCT);
    const tax = new NpcTradeTax();
    setNpcTradeTax(tax);
    expect(contractCutPct('core', 'pilot-1', 'sol-prime')).toBe(NPC_CONTRACT_CUT_PCT);
    expect(tax.step('core', 1)).toBe(true);
    expect(tax.step('core', 1)).toBe(true);
    expect(contractCutPct('core', 'pilot-1', 'sol-prime')).toBe(NPC_CONTRACT_CUT_PCT + 2);
    expect(contractCutPct('traders', 'pilot-1', 'sol-prime'), 'other factions keep the default').toBe(NPC_CONTRACT_CUT_PCT);
    expect(npcTollPer1000('core', 5)).toBe(7);
    expect(npcTollPer1000('traders', 5)).toBe(5);
  });

  it('stays within 2–10 % and is saved on every change', () => {
    const saves: string[] = [];
    const tax = new NpcTradeTax({ save: (j) => saves.push(j) });
    for (let i = 0; i < 20; i++) tax.step('core', 1);
    expect(tax.pct('core')).toBe(NPC_TRADE_TAX_MAX_PCT);
    for (let i = 0; i < 20; i++) tax.step('core', -1);
    expect(tax.pct('core')).toBe(NPC_TRADE_TAX_MIN_PCT);
    expect(saves.length).toBe(NPC_TRADE_TAX_MAX_PCT - NPC_CONTRACT_CUT_PCT + NPC_TRADE_TAX_MAX_PCT - NPC_TRADE_TAX_MIN_PCT);
    const again = new NpcTradeTax({ restore: saves.at(-1)! });
    expect(again.pct('core')).toBe(NPC_TRADE_TAX_MIN_PCT);
    expect(new NpcTradeTax({ restore: '{"core":99,"azure":"x"}' }).pct('core'), 'out-of-range rows ignored').toBe(NPC_CONTRACT_CUT_PCT);
  });

  it('a power short of money raises its tax on its turn, a rich one cuts it; others hold', () => {
    const tax = new NpcTradeTax();
    const { raise, cut } = taxMoves(tax);
    const money: Record<string, number> = { core: 1_000, 'azure-deep': 500_000, traders: 1_000 };
    let t = 0;
    const turns = new FactionTurns({ factions: ['core', 'azure-deep', 'traders'], treasuryOf: (f) => money[f]!, now: () => t, rng: () => 0, moves: [raise, cut, HOLD_MOVE] });
    expect(turns.forceMove('core', 'raise_tax')).toEqual({ ok: true });
    expect(turns.forceMove('azure-deep', 'cut_tax')).toEqual({ ok: true });
    expect(turns.forceMove('traders', 'raise_tax').ok, 'not a power').toBe(false);
    expect(turns.forceMove('core', 'raise_tax').ok, 'cool-down').toBe(false);
    expect(tax.pct('core')).toBe(NPC_CONTRACT_CUT_PCT + 1);
    expect(tax.pct('azure-deep')).toBe(NPC_CONTRACT_CUT_PCT - 1);
    expect(tax.pct('traders')).toBe(NPC_CONTRACT_CUT_PCT);
    t += 10 * 60_000;
    turns.tick(t);
    expect(turns.readout()['traders']?.last?.move).toBe('hold');
  });
});
