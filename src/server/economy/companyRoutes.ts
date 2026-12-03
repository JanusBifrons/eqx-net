/**
 * Factions F5 C3 — a company's route. Convoys between NPC factions are sales
 * (C2), so on its turn a company picks its best customer: the faction whose
 * base pays most for a good the company has spare, per hop of the trip
 * (`bestCustomer`: the price where it is delivered × the load, over the
 * distance, among buyers that can pay). The convoy planner then sends that
 * company's goods to that customer first whenever it needs them
 * (`MatchOptions.prefer`), before nearer sellers; everything else about
 * convoys is unchanged (need-driven, one cap for all).
 *
 * Saved as one `economy_state` row (`company_routes`), written when a route
 * changes (a turn's move: rare). One instance per server, installed at boot
 * (`setCompanyRoutes`); with none installed no route is preferred.
 */
import { needOf, spareOf, type BaseTradeView } from '../../core/economy/convoys.js';
import { isNpcFactionId } from '../../shared-types/factions.js';
import { GOOD_IDS, type GoodId } from '../../shared-types/goods.js';
import { parseOwner } from '../../shared-types/relations.js';
import { serverLogEvent } from '../debug/ServerEventLog.js';
import { companiesOnly, isCompanyFaction, type FactionMove } from './factionTurn.js';
import { npcSaleUnit } from './npcConvoySale.js';

/** The `economy_state` key the routes are saved under. */
export const COMPANY_ROUTES_KEY = 'company_routes';
/** After picking a route, a company waits this long to pick again (game ms). */
export const ROUTE_MOVE_COOLDOWN_MS = 30 * 60_000;

export interface CompanyRoute {
  good: GoodId;
  /** The customer faction. */
  buyer: string;
  /** Game time it was picked. */
  atMs: number;
}

const GOODS: ReadonlySet<string> = new Set(GOOD_IDS);

export class CompanyRoutes {
  private readonly routes = new Map<string, CompanyRoute>();

  constructor(private readonly deps: { restore?: string | null; save?(payloadJson: string): void } = {}) {
    if (!deps.restore) return;
    try {
      const t = JSON.parse(deps.restore) as Record<string, Partial<CompanyRoute>>;
      for (const [c, r] of Object.entries(t)) {
        if (isCompanyFaction(c) && typeof r?.good === 'string' && GOODS.has(r.good) && typeof r.buyer === 'string' && isNpcFactionId(r.buyer) && typeof r.atMs === 'number') {
          this.routes.set(c, { good: r.good as GoodId, buyer: r.buyer, atMs: r.atMs });
        }
      }
    } catch { /* corrupt row: no routes */ }
  }

  get(company: string): CompanyRoute | undefined {
    return this.routes.get(company);
  }

  set(company: string, route: CompanyRoute): void {
    this.routes.set(company, route);
    this.deps.save?.(JSON.stringify(this.readout()));
  }

  readout(): Record<string, CompanyRoute> {
    return Object.fromEntries(this.routes);
  }
}

let installed: CompanyRoutes | null = null;

/** Boot installs the server's one route book (null: none preferred). */
export function setCompanyRoutes(r: CompanyRoutes | null): void {
  installed = r;
}

export function getCompanyRoutes(): CompanyRoutes | null {
  return installed;
}

/** The faction owning a planning view's base (`<sectorKey>|<owner>`). */
function factionOfView(key: string): string {
  return parseOwner(key.slice(key.indexOf('|') + 1)).faction;
}

/** For the convoy planner: is importer `to` the customer on the route of the
 *  company that owns exporter `from`, for `good`? */
export function companyRoutePrefers(from: string, to: string, good: GoodId): boolean {
  if (installed === null) return false;
  const r = installed.get(factionOfView(from));
  return r !== undefined && r.good === good && r.buyer === factionOfView(to);
}

/** A company's best customer now: the buying faction (another NPC faction
 *  that can pay for a unit) whose base pays most per hop for a good the
 *  company has spare. Null when it has nothing to sell or no one to sell to. */
export function bestCustomer(
  company: string, views: readonly BaseTradeView[], hops: (a: string, b: string) => number, treasuryOf: (f: string) => number,
): { good: GoodId; buyer: string } | null {
  let best: { good: GoodId; buyer: string } | null = null;
  let bestScore = 0;
  for (const e of views) {
    if (factionOfView(e.key) !== company) continue;
    for (const g of GOOD_IDS) {
      const spare = spareOf(e, g);
      if (spare <= 0) continue;
      for (const i of views) {
        const buyer = factionOfView(i.key);
        if (buyer === company || !isNpcFactionId(buyer)) continue;
        const need = needOf(i, g);
        const h = hops(e.sectorKey, i.sectorKey);
        if (need <= 0 || !Number.isFinite(h)) continue;
        const unit = npcSaleUnit(g, i.sectorKey);
        if (treasuryOf(buyer) < unit) continue;
        const score = (unit * Math.min(spare, need)) / (1 + h);
        if (score > bestScore) { bestScore = score; best = { good: g, buyer }; }
      }
    }
  }
  return best;
}

export interface RouteMoveDeps {
  routes(): CompanyRoutes | null;
  /** The convoy planner's last look at every base. */
  views(): readonly BaseTradeView[];
  hops(a: string, b: string): number;
  treasuryOf(faction: string): number;
}

/** The company move: pick (or change to) its best customer. */
export function routeMove(d: RouteMoveDeps): FactionMove {
  const pick = (company: string): { good: GoodId; buyer: string } | null => {
    const routes = d.routes();
    if (routes === null) return null;
    const b = bestCustomer(company, d.views(), d.hops, d.treasuryOf);
    const now = routes.get(company);
    return b !== null && (now?.good !== b.good || now.buyer !== b.buyer) ? b : null;
  };
  return companiesOnly({
    id: 'route',
    cooldownMs: ROUTE_MOVE_COOLDOWN_MS,
    canDo: (l) => pick(l.faction) !== null,
    act: (l) => {
      const b = pick(l.faction);
      const routes = d.routes();
      if (b === null || routes === null) return false;
      routes.set(l.faction, { ...b, atMs: l.nowMs });
      serverLogEvent('company_route', { faction: l.faction, good: b.good, buyer: b.buyer });
      return true;
    },
  });
}
