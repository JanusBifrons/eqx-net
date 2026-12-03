import type { Logger } from 'pino';
import type { SectorRoom } from '../rooms/SectorRoom.js';
import { setEconomyRouteProvider } from '../routes/economyRouter.js';
import { EconomyStore, hydrateEconomyStore } from '../economy/EconomyStore.js';
import { TradeDirector } from '../economy/TradeDirector.js';
import { getTradeSink, setTradeSink } from '../economy/tradeSink.js';
import { grantJoinCredits, setStarterGrantEconomy } from '../economy/starterGrant.js';
import { ConvoyDirector, isConvoysDisabled } from '../economy/ConvoyDirector.js';
import { isNpcBasesDisabled } from '../bases/NpcBaseSubsystem.js';
import { pushNotifier } from '../push/PushNotifier.js';
import { getPersistence, getHoldStore, getPlayerShipStore, getWallet } from '../db/PersistenceWorker.js';
import { getUser } from '../auth/AuthService.js';
import { getSector } from '../../core/galaxy/galaxy.js';
import { db } from '../db/Database.js';
import type { WorldHandles } from './worldHandles.js';
import { getSectorRooms } from '../rooms/sectorRooms.js';
import { followColdRooms, followSectorRooms } from '../economy/tradeRoomFollow.js';
import { withColdRooms } from '../rooms/coldSectorRoom.js';
import { getColdSectorSummary } from '../livingworld/director/coldSectorSummary.js';
import type { ConvoyRoom } from '../economy/convoyRoom.js';
import { startingFunds } from '../economy/factionTreasury.js';
import { SupplyBook, SUPPLY_STATE_KEY, setSupplyBook } from '../economy/SupplyBook.js';

/**
 * Boot step 6 — the economy: market, trade director, NPC-base convoys and the
 * /trade route provider. Fills the economy fields of `world`.
 */
export function startEconomy(deps: { logger: Logger; galaxyRooms: ReadonlyMap<string, SectorRoom>; world: WorldHandles }): void {
  const { logger, galaxyRooms, world } = deps;
  // Living World P2 — the economy: market, reputation, trade deals carried by
  // physical haulers. Independent of the squad directors (trade still runs when
  // the Living World kill switch is set). Hydrate BEFORE start(): the director's
  // boot reconcile unwinds any run that was in flight when the server stopped.
  world.economyStore = new EconomyStore({ persistence: getPersistence });
  const econ = hydrateEconomyStore(world.economyStore, (sql) => db.prepare(sql).all());
  world.economyStore.seedStartingFunds(startingFunds()); // factions F2a: a fresh galaxy's opening money
  world.tradeDirector = new TradeDirector(galaxyRooms, world.economyStore, getHoldStore(), {
    push: (pid, title, body, tag) => pushNotifier.notifyTrade(pid, title, body, tag),
    wallet: getWallet(),
  });
  world.tradeDirector.start();
  setTradeSink(world.tradeDirector);
  setStarterGrantEconomy(world.economyStore);
  // Contracts C1 — escrowed supply contracts, one saved economy-state row.
  const supply = new SupplyBook(getWallet(), getPersistence);
  const supplyRow = db.prepare('SELECT payload_json FROM economy_state WHERE key = ?').get(SUPPLY_STATE_KEY) as { payload_json: string } | undefined;
  supply.hydrate(supplyRow?.payload_json);
  supply.start();
  setSupplyBook(supply);
  // T2 (plan soft-leaping-truffle v3) — convoys between the galaxy's NPC bases.
  if (!isConvoysDisabled() && !isNpcBasesDisabled()) {
    // A live view of the sector room list (`rooms/sectorRooms.ts`), never a
    // copy, then the cold sectors' stand-ins (C10a: convoys run while unloaded).
    const live = getSectorRooms().view((k) => galaxyRooms.has(k) && getSector(k) !== undefined) as unknown as ReadonlyMap<string, SectorRoom>;
    const convoyRooms = withColdRooms<ConvoyRoom, ConvoyRoom>(live, getColdSectorSummary().rooms());
    world.convoyDirector = new ConvoyDirector(convoyRooms, getHoldStore(), undefined, undefined, { wallet: getWallet(), sink: getTradeSink, treasuryOf: (f) => world.economyStore?.treasury(f) ?? 0 });
    world.convoyDirector.start();
  }
  // Cold-sectors C1b — a galaxy room re-created under its key replaces the
  // disposed one in trade and gets its bus subscriptions; a room that leaves
  // (goes cold) leaves trade too (tradeRoomFollow.ts).
  followSectorRooms(getSectorRooms(), () => world.tradeDirector, (key) => galaxyRooms.get(key));
  getSectorRooms().onAdd((key) => { world.convoyDirector?.roomChanged(key); });
  getSectorRooms().onRemove((key) => { world.convoyDirector?.roomChanged(key); });
  // The stand-ins trade over the HoldStore from boot step 4 (`createGalaxyRooms`, lazy sectors S3).
  getColdSectorSummary().onColdRoom((key) => { world.convoyDirector?.roomChanged(key); });
  followColdRooms(getColdSectorSummary(), () => world.tradeDirector); // C10b: deals run while unloaded
  const store = world.economyStore;
  const director = world.tradeDirector;
  setEconomyRouteProvider({
    offersFor: (pid, sector) => director.offersFor(pid, sector),
    // Join credits land before the Hangar reads the wallet (same as the launch charge).
    view: (pid) => {
      grantJoinCredits({ econ: store, wallet: getWallet(), persistence: getPersistence }, pid);
      return { ...store.view(pid), wallet: getWallet().balance(pid), freeLaunches: store.freeLaunches(pid) };
    },
    factions: (pid) => store.factionsView(pid, (other) => {
      const uid = getPlayerShipStore().listByPlayer(other).find((r) => r.userId !== null)?.userId ?? null;
      const u = uid ? getUser(uid) : null;
      return u?.displayName ?? u?.email ?? 'A pilot';
    }),
  });
  logger.info(econ, 'trade director started');
}
