/**
 * Factions F5 C4 — a company's prices: it raises what pilots pay at its docks
 * when its stock of what it makes runs low and cuts it when stock piles up,
 * in steps of 5 % between −20 % and +20 %; the markup also prices its convoy
 * sales; a player's or wild side's dock is never marked.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { BaseTradeView } from '../../core/economy/convoys.js';
import { TARGET_MINUTES } from '../../core/economy/convoys.js';
import { MINOR_FACTIONS } from '../../shared-types/factions.js';
import {
  companyMarkupPct, dockBuyPrice, MARKUP_MAX_PCT, MARKUP_MIN_PCT, newCompanyMarkup, priceMoves, setCompanyMarkup, stockShare,
} from './companyPrices.js';
import { npcSaleUnit, priceNpcSale } from './npcConvoySale.js';
import type { TradeSink } from './tradeSink.js';

const [CO, OTHER] = MINOR_FACTIONS.filter((f) => f.specialty !== 'raider').map((f) => f.id) as [string, string];
const view = (faction: string, stock: number): BaseTradeView => ({
  key: `sol-prime|npc:${faction}:b`, sectorKey: 'sol-prime', stock: { alloy: stock }, freeCapacity: 1e4, uses: {}, makes: { alloy: 10 },
});
const look = (faction: string, isCompany = true) => ({ faction, treasury: 0, isPower: false, isCompany, isRaider: false, nowMs: 0 });

afterEach(() => setCompanyMarkup(null));

describe('company prices (F5 C4)', () => {
  it('the markup book steps by 5 % between −20 % and +20 %, is saved, and drops bad rows', () => {
    const saves: string[] = [];
    const book = newCompanyMarkup({ save: (j) => saves.push(j) });
    expect(book.pct(CO)).toBe(0);
    for (let i = 0; i < 10; i++) book.step(CO, 1);
    expect(book.pct(CO)).toBe(MARKUP_MAX_PCT);
    expect(book.step(CO, 1)).toBe(false);
    const again = newCompanyMarkup({ restore: JSON.stringify({ ...JSON.parse(saves.at(-1)!), [OTHER]: 50 }) });
    expect(again.readout()).toEqual({ [CO]: MARKUP_MAX_PCT });
    for (let i = 0; i < 20; i++) again.step(CO, -1);
    expect(again.pct(CO)).toBe(MARKUP_MIN_PCT);
  });

  it('a pilot pays the market price with the dock owner\'s markup; a player or wild dock is unmarked', () => {
    const book = newCompanyMarkup();
    setCompanyMarkup(book);
    book.step(CO, 1); book.step(CO, 1);
    expect(companyMarkupPct(CO)).toBe(10);
    expect(dockBuyPrice(`npc:${CO}:b`, 'sol-prime', 50)).toBe(55);
    expect(dockBuyPrice(`npc:${OTHER}:b`, 'sol-prime', 50)).toBe(50);
    expect(dockBuyPrice('player-1', 'sol-prime', 50)).toBe(50);
    expect(dockBuyPrice('npc:robots:b', 'sol-prime', 50)).toBe(50);
  });

  it('the markup prices the company\'s convoy sales too', () => {
    const book = newCompanyMarkup();
    setCompanyMarkup(book);
    book.step(CO, 1); book.step(CO, 1); book.step(CO, 1); book.step(CO, 1);
    const sink = { factionOp: () => null } as unknown as TradeSink;
    const r = priceNpcSale({ from: 'x', to: 'y', good: 'alloy', qty: 5 }, { sectorKey: 'sol-prime', owner: `npc:${CO}:b` }, { sectorKey: 'sol-prime', owner: `npc:${OTHER}:b` }, { sink: () => sink, treasuryOf: () => 1e9 });
    expect(r?.sale?.unit).toBe(Math.round(npcSaleUnit('alloy', 'sol-prime') * 1.2));
  });

  it('raises when its stock of what it makes runs low, cuts when it piles up, companies only', () => {
    const book = newCompanyMarkup();
    let views = [view(CO, 0)];
    const { raise, cut } = priceMoves(() => book, () => views);
    expect(stockShare(CO, views)).toBe(0);
    expect(stockShare(OTHER, views), 'makes nothing here').toBeNull();
    expect(raise.canDo(look(CO))).toBe(true);
    expect(raise.canDo(look(CO, false))).toBe(false);
    expect(cut.canDo(look(CO))).toBe(false);
    expect(raise.act(look(CO))).toBe(true);
    expect(book.pct(CO)).toBe(5);
    views = [view(CO, 10 * TARGET_MINUTES * 3)];
    expect(raise.canDo(look(CO))).toBe(false);
    expect(cut.canDo(look(CO))).toBe(true);
    cut.act(look(CO));
    cut.act(look(CO));
    expect(book.pct(CO)).toBe(-5);
  });
});
