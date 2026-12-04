/**
 * Cold sectors C10b — a player's trade deal runs to the end while its sector
 * is unloaded: the trader's hauler is a parked record that flies its leg in
 * its flying time, and the dock trade moves the base's saved stock (the
 * HoldStore rows) through the same stand-in the convoys use.
 */
import { describe, expect, it } from 'vitest';
import { HoldStore } from '../cargo/HoldStore.js';
import { StorageService } from '../cargo/StorageService.js';
import { structureUid } from '../cargo/storageHolds.js';
import { StructureRegistry, type StructureRecord } from '../structures/StructureRegistry.js';
import { structureKindToIndex } from '../../shared-types/structureKinds.js';
import type { IPersistenceSink } from '../../core/contracts/IPersistenceSink.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { sellProceeds } from '../../core/economy/deals.js';
import { ColdSectorRoom } from '../rooms/coldSectorRoom.js';
import { takeParkedBots } from '../rooms/coldBotPark.js';
import { EconomyStore } from './EconomyStore.js';
import { TradeDirector, type TradeRoom } from './TradeDirector.js';
import { followColdRooms } from './tradeRoomFollow.js';
import { Wallet } from './Wallet.js';

const KEY = GALAXY_SECTORS[3]!.key;
const OWNER = 'p1';

const SINK: IPersistenceSink = {
  enqueueCritical: () => {}, enqueueVolatile: () => {},
  enqueueCriticalAwaitable: () => Promise.resolve({}), shutdown: () => Promise.resolve({ drained: 0 }),
};

function setup() {
  let now = 1_000_000;
  const holds = new HoldStore({ persistence: () => SINK, now: () => now });
  const registry = new StructureRegistry();
  const bay: StructureRecord = {
    id: 'b1', owner: OWNER, kind: 'cargo_bay', subtypeIndex: structureKindToIndex('cargo_bay'), x: 500, y: 0, radius: 20,
    isConstructed: true, constructionProgress: 0, constructionCost: 0, isDeconstructing: false,
    minerals: 0, storedPower: 0, level: 1, uid: structureUid(KEY, OWNER, 'cargo_bay', 500, 0),
    hold: { goods: { salvage: 50 }, blueprints: [] },
  };
  registry.add(bay);
  const svc = new StorageService({ holdStore: holds, registry, sectorKey: () => KEY, componentOf: () => ['b1'] });
  svc.flushDirty();
  // The room unloads: from here only the rows and the unload record remain.
  const room = new ColdSectorRoom(KEY, svc.coldTrade(), holds, () => now);
  const store = new EconomyStore({ persistence: () => SINK, now: () => now });
  const wallet = new Wallet({ persistence: () => SINK, now: () => now });
  const dir = new TradeDirector(new Map<string, TradeRoom>(), store, holds, {
    rng: () => 0.5, nowMs: () => now, controlIntervalMs: 1_000_000, dockMs: 1000, departMs: 1000, wallet,
  });
  dir.registerRoom(KEY, room);
  dir.start();
  const advance = (ms: number): void => { now += ms; dir.tick(); };
  const deal = () => [...store.allDeals()][0]!;
  return { bay, room, holds, store, wallet, dir, advance, deal };
}

describe('cold sectors C10b: a trade deal with an unloaded sector', () => {
  it('a SELL runs inbound → docked → settled off the saved stock', () => {
    const t = setup();
    const offer = t.dir.offersFor(OWNER).find((o) => o.kind === 'sell' && o.good === 'salvage')!;
    const v = t.dir.acceptOffer(OWNER, KEY, t.bay.uid!, {
      type: 'accept_offer', offerId: offer.offerId, networkEntityId: 1, qty: 20,
      recurrenceMin: null, visits: null, priceBandPct: 10,
    });
    expect(v.ok).toBe(true);
    t.advance(1);
    expect(t.deal().state).toBe('inbound');
    const hauler = t.deal().run!.haulerId;
    // Bigger sectors Z3: the gate-to-dock leg is long, so the parked hauler
    // warps it (the stand-in's warp drops it at once, D1) and docks.
    const run = t.deal().run!;
    for (let i = 0; i < 600 && t.deal().state === 'inbound'; i++) t.advance(1000);
    expect(t.deal().state).toBe('docked');
    const at = t.room.getBotPose(hauler)!;
    expect(Math.hypot(at.x - run.dockX, at.y - run.dockY)).toBeLessThan(1000);
    expect(t.holds.get(t.bay.uid!)!.hold.goods.salvage).toBe(30);
    expect(t.holds.get(hauler)!.hold.goods.salvage).toBe(20);
    t.advance(1000);
    t.advance(1000);
    expect(t.deal().state).toBe('settled');
    expect(t.wallet.balance(OWNER)).toBe(sellProceeds(20, offer.unitPrice));
    expect(t.room.getBotPose(hauler)).toBeNull();
    t.dir.stop();
    takeParkedBots(KEY);
  });

  it('the stand-in joins trade when made and leaves when retired', () => {
    const rooms = new Map<string, TradeRoom>();
    const trade = {
      registerRoom: (k: string, r: TradeRoom) => { rooms.set(k, r); },
      unregisterRoom: (k: string, r: TradeRoom) => { if (rooms.get(k) === r) rooms.delete(k); },
    };
    let current: TradeRoom | undefined;
    let fire: ((k: string) => void) | null = null;
    followColdRooms({ room: () => current, onColdRoom: (fn) => { fire = fn; } }, () => trade);
    const live = {} as TradeRoom;
    rooms.set('a', live);
    current = {} as TradeRoom;
    fire!('a');
    expect(rooms.get('a')).toBe(current);
    const standIn = current;
    current = undefined;
    fire!('a');
    expect(rooms.has('a')).toBe(false);
    // A later live room is not removed by a late retire of the old stand-in.
    rooms.set('a', live);
    fire!('a');
    expect(rooms.get('a')).toBe(live);
    expect(standIn).toBeDefined();
  });
});
