/**
 * Factions F5 C3 — a company's route: on its turn it picks its best customer
 * (most pay per hop for a good it has spare, among buyers that can pay), the
 * convoy planner then serves that customer first, and the route is saved.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { BaseTradeView } from '../../core/economy/convoys.js';
import { MINOR_FACTIONS } from '../../shared-types/factions.js';
import { bestCustomer, companyRoutePrefers, CompanyRoutes, routeMove, setCompanyRoutes } from './companyRoutes.js';
import { npcSaleUnit } from './npcConvoySale.js';

const [SELLER, NEAR, FAR] = MINOR_FACTIONS.filter((f) => f.specialty !== 'raider').map((f) => f.id) as [string, string, string];
const RAIDER = MINOR_FACTIONS.find((f) => f.specialty === 'raider')!.id;

function view(faction: string, sectorKey: string, over: Partial<BaseTradeView> = {}): BaseTradeView {
  return { key: `${sectorKey}|npc:${faction}:b`, sectorKey, stock: {}, freeCapacity: 10_000, uses: {}, makes: {}, ...over };
}
const HOPS: Record<string, number> = { 'sol-prime|sol-prime': 0, 'sol-prime|x': 1, 'sol-prime|y': 6 };
const hops = (a: string, b: string): number => HOPS[`${a}|${b}`] ?? Infinity;
const rich = (): number => 1e9;

afterEach(() => setCompanyRoutes(null));

describe('company routes (F5 C3)', () => {
  it('the best customer pays most per hop for a good the company has spare, and can pay', () => {
    const seller = view(SELLER, 'sol-prime', { stock: { alloy: 2000 } });
    const near = view(NEAR, 'x', { uses: { alloy: 40 } });
    const far = view(FAR, 'y', { uses: { alloy: 40 } });
    expect(bestCustomer(SELLER, [seller, near, far], hops, rich)).toEqual({ good: 'alloy', buyer: NEAR });
    const nearBroke = (f: string): number => (f === NEAR ? npcSaleUnit('alloy', 'x') - 1 : 1e9);
    expect(bestCustomer(SELLER, [seller, near, far], hops, nearBroke), 'a buyer that cannot pay is skipped').toEqual({ good: 'alloy', buyer: FAR });
    expect(bestCustomer(SELLER, [view(SELLER, 'sol-prime'), near], hops, rich), 'nothing spare').toBeNull();
    expect(bestCustomer(SELLER, [seller, view(SELLER, 'x', { uses: { alloy: 40 } })], hops, rich), 'never itself').toBeNull();
  });

  it('the planner prefers the route; the route is saved and restored; bad rows are dropped', () => {
    const saves: string[] = [];
    const routes = new CompanyRoutes({ save: (j) => saves.push(j) });
    setCompanyRoutes(routes);
    const from = `sol-prime|npc:${SELLER}:b`, to = `x|npc:${NEAR}:c`;
    expect(companyRoutePrefers(from, to, 'alloy')).toBe(false);
    routes.set(SELLER, { good: 'alloy', buyer: NEAR, atMs: 5 });
    expect(companyRoutePrefers(from, to, 'alloy')).toBe(true);
    expect(companyRoutePrefers(from, to, 'fuel')).toBe(false);
    expect(companyRoutePrefers(from, `x|npc:${FAR}:c`, 'alloy')).toBe(false);
    const raw = JSON.parse(saves.at(-1)!) as Record<string, unknown>;
    raw[RAIDER] = { good: 'alloy', buyer: NEAR, atMs: 1 };
    raw[FAR] = { good: 'gold-bars', buyer: NEAR, atMs: 1 };
    const again = new CompanyRoutes({ restore: JSON.stringify(raw) });
    expect(again.readout()).toEqual({ [SELLER]: { good: 'alloy', buyer: NEAR, atMs: 5 } });
  });

  it('the route move picks the best customer for a company only, and only when it changes', () => {
    const routes = new CompanyRoutes();
    const views = [view(SELLER, 'sol-prime', { stock: { alloy: 2000 } }), view(NEAR, 'x', { uses: { alloy: 40 } })];
    const m = routeMove({ routes: () => routes, views: () => views, hops, treasuryOf: rich });
    const look = (faction: string, isCompany = true) => ({ faction, treasury: 0, isPower: false, isCompany, isRaider: false, nowMs: 7 });
    expect(m.canDo(look(SELLER, false)), 'companies only').toBe(false);
    expect(m.canDo(look(SELLER))).toBe(true);
    expect(m.act(look(SELLER))).toBe(true);
    expect(routes.get(SELLER)).toEqual({ good: 'alloy', buyer: NEAR, atMs: 7 });
    expect(m.canDo(look(SELLER)), 'same customer: nothing to change').toBe(false);
  });
});
