/**
 * Factions F3 T1 / F4 — boots the NPC factions' turns: every faction that
 * keeps money, its schedule restored from (and saved to) the `faction_turns`
 * row, and the moves each turn chooses from (F4 empire moves for the four
 * powers, Hold for everyone). Each move's own saved state is restored here
 * too (the trade tax, `npc_trade_tax`; F5 the company routes, `company_routes`).
 */
import type { Logger } from 'pino';
import type { db } from '../db/Database.js';
import type { persistence } from '../db/PersistenceWorker.js';
import type { EconomyStore } from '../economy/EconomyStore.js';
import { FACTION_TURNS_KEY, FactionTurns, HOLD_MOVE } from '../economy/factionTurn.js';
import { earnsMoney } from '../economy/factionTreasury.js';
import { NPC_TRADE_TAX_KEY, NpcTradeTax, setNpcTradeTax, taxMoves } from '../economy/npcTradeTax.js';
import { factionDisplayName, npcFactions } from '../../shared-types/factions.js';
import { FORT_LIST_KEY, FortList, getFortList, setFortList } from '../bases/fortList.js';
import { fortMove } from '../economy/fortMove.js';
import { getTradeSink } from '../economy/tradeSink.js';
import { getSectorRooms } from '../rooms/sectorRooms.js';
import { pushMove } from '../economy/pushMove.js';
import type { FlagshipDirector } from '../livingworld/FlagshipDirector.js';
import type { RobotTerritory } from '../livingworld/RobotTerritory.js';
import type { ConvoyDirector } from '../economy/ConvoyDirector.js';
import type { BaseTradeView } from '../../core/economy/convoys.js';
import { COMPANY_ROUTES_KEY, CompanyRoutes, getCompanyRoutes, routeMove, setCompanyRoutes } from '../economy/companyRoutes.js';
import { transitRouteHops } from '../../core/bases/galaxyBases.js';
import { COMPANY_MARKUP_KEY, newCompanyMarkup, priceMoves, setCompanyMarkup } from '../economy/companyPrices.js';
import { bountyMove } from '../economy/bountyMove.js';
import { getBountyBoard } from '../economy/BountyBoard.js';
import { convoyRaidersOf, forgetConvoyRaider } from '../economy/convoyCarriers.js';
import { raidMoves } from '../economy/raidMove.js';
import { raiderHideouts } from '../../core/bases/companyHomes.js';

export interface FactionTurnsBootDeps {
  database: typeof db;
  sink: typeof persistence;
  store: () => EconomyStore | null;
  logger: Logger;
  /** F4 M6 — the powers' fleets and the control meter (booted later: read lazily). */
  fleets?: () => FlagshipDirector | null;
  territory?: () => RobotTerritory | null;
  /** F5 C3 — the convoy planner (its last look at every base). */
  convoys?: () => ConvoyDirector | null;
}

/** One `economy_state` row's JSON, or null (absent or unreadable). */
function readRow(d: Omit<FactionTurnsBootDeps, 'store'>, key: string): string | null {
  try {
    const row = d.database.prepare('SELECT payload_json FROM economy_state WHERE key = ?').get(key) as { payload_json: string } | undefined;
    return row?.payload_json ?? null;
  } catch (err) {
    d.logger.warn({ err, key }, 'economy_state row unreadable — starting fresh');
    return null;
  }
}

function saver(d: Omit<FactionTurnsBootDeps, 'store'>, key: string): (payloadJson: string) => void {
  return (payloadJson) => d.sink.enqueueCritical({ type: 'ECON_STATE_PUT', key, payloadJson, ts: Date.now() });
}

/** F4 M3 — install the powers' border forts BEFORE any galaxy room seeds its
 *  bases (and whether or not the Living World runs): a sector with a fort
 *  must always grow it, or its saved pieces would be dropped. */
export function installFortList(d: Omit<FactionTurnsBootDeps, 'store'>): FortList {
  const list = new FortList({ restore: readRow(d, FORT_LIST_KEY), save: saver(d, FORT_LIST_KEY) });
  setFortList(list);
  return list;
}

/** A power's move every player should hear of: a `faction` world notice to
 *  every loaded room (an accelerator; the change itself is on the map). */
function announce(message: string): void {
  getSectorRooms().view().forEach((r) => r.broadcastWorldNotice?.({ type: 'world_notice', kind: 'faction', message }));
}

export function bootFactionTurns(d: FactionTurnsBootDeps): FactionTurns {
  const tax = new NpcTradeTax({ restore: readRow(d, NPC_TRADE_TAX_KEY), save: saver(d, NPC_TRADE_TAX_KEY) });
  setNpcTradeTax(tax);
  const { raise, cut } = taxMoves(tax);
  const fort = fortMove({
    list: getFortList,
    spend: (f, n) => getTradeSink()?.spendFaction?.(f, n) ?? false,
    refund: (f, n) => getTradeSink()?.creditFaction?.(f, n),
    seedIfLoaded: (k) => getSectorRooms().get(k)?.seedFort?.() ?? false,
    announce,
  });
  const push = pushMove({
    targets: (f) => d.fleets?.()?.pushTargets(f) ?? [],
    order: (f, target) => d.fleets?.()?.orderPush(f, target) ?? false,
    quiet: (f) => {
      const t = d.territory?.();
      return t != null && t.heldSectors(f).every((k) => t.sectorOwner(k)?.contested !== true);
    },
  });
  setCompanyRoutes(new CompanyRoutes({ restore: readRow(d, COMPANY_ROUTES_KEY), save: saver(d, COMPANY_ROUTES_KEY) }));
  const treasuryOf = (f: string): number => d.store()?.treasury(f) ?? 0;
  const views = (): readonly BaseTradeView[] => d.convoys?.()?.views() ?? [];
  const route = routeMove({ routes: getCompanyRoutes, views, hops: transitRouteHops, treasuryOf });
  const markup = newCompanyMarkup({ restore: readRow(d, COMPANY_MARKUP_KEY), save: saver(d, COMPANY_MARKUP_KEY) });
  setCompanyMarkup(markup);
  const prices = priceMoves(() => markup, views);
  const bounty = bountyMove({
    board: getBountyBoard, raiders: convoyRaidersOf, forget: forgetConvoyRaider,
    spend: (f, n) => getTradeSink()?.factionOp?.(f, -n) ?? null,
    nameOf: (f) => factionDisplayName(f) ?? f,
    room: { broadcastWorldNotice: (n) => getSectorRooms().view().forEach((r) => r.broadcastWorldNotice?.(n)) },
  });
  // F6 R4 — the raider bands' parties (in the fleets' director) and the convoys they lie in wait for.
  const raids = raidMoves({ parties: () => d.fleets?.()?.parties ?? null, convoys: () => d.convoys?.()?.active() ?? [], hideoutOf: (b) => raiderHideouts().get(b) });
  return new FactionTurns({
    factions: [...npcFactions()].filter(earnsMoney).map((f) => f.id),
    treasuryOf,
    restore: readRow(d, FACTION_TURNS_KEY),
    save: saver(d, FACTION_TURNS_KEY),
    // Priority order (F4 plan): short of money → raise tax; fort a border; push; rich → cut tax;
    // F5 company moves; F6 raider moves; hold.
    moves: [raise, fort, push, cut, bounty, prices.raise, prices.cut, route, raids.home, raids.raid, HOLD_MOVE],
    extraReadout: () => ({ tradeTax: tax.readout(), forts: getFortList()?.readout() ?? {}, routes: getCompanyRoutes()?.readout() ?? {}, markups: markup.readout() }),
  });
}
