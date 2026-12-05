import { getSector } from '../../core/galaxy/galaxy.js';
import { GOOD_IDS, type GoodId } from '../../shared-types/goods.js';
import { resetRegionalPrices, setRegionalPrices } from './regionalPrices.js';
import { describe, expect, it, afterEach } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { HoldStore } from '../cargo/HoldStore.js';
import type { TradeNetworkSnapshot, TradeTransferResult, TradeTransferSpec } from '../cargo/StorageService.js';
import { cloneHold, emptyHold, transferInto } from '../../core/cargo/hold.js';
import type { Hold } from '../../shared-types/goods.js';
import type { IPersistenceSink, PersistOp } from '../../core/contracts/IPersistenceSink.js';
import { EconomyStore } from './EconomyStore.js';
import { DEFAULT_TRADE_OPTIONS, TradeDirector, type TradeRoom } from './TradeDirector.js';
import { REP_DEAL_COMPLETED, REP_PIRACY_HIT, REP_SELF_RAID, type TradeNotice } from '../../shared-types/economy.js';
import { buyCost, sellProceeds } from '../../core/economy/deals.js';
import { Wallet } from './Wallet.js';
import { aiLegBudgetMs, aiWarpFieldShort, aiWarpLegMin } from '../livingworld/aiWarpLegs.js';

const OWNER = 'p1';
const NET_UID = 'st-1';

function sink(): IPersistenceSink & { ops: PersistOp[] } {
  const ops: PersistOp[] = [];
  return {
    ops,
    enqueueCritical: (op: PersistOp) => { ops.push(op); },
    enqueueVolatile: () => {},
  } as unknown as IPersistenceSink & { ops: PersistOp[] };
}

/** A one-room fake: the base network is a single in-memory hold. */
class FakeRoom implements TradeRoom {
  readonly bus = new Bus();
  net: Hold = emptyHold();
  netExists = true;
  underAttack = false;
  poses = new Map<string, { x: number; y: number; angle: number }>();
  pods: Hold[] = [];
  notices: TradeNotice[] = [];
  constructor(private readonly holds: HoldStore) {}
  eventBus(): Bus { return this.bus; }
  hasFreeSlot(): boolean { return true; }
  spawnLivingWorldBot(spec: { botId: string; x: number; y: number }): boolean {
    this.poses.set(spec.botId, { x: spec.x, y: spec.y, angle: 0 });
    return true;
  }
  despawnLivingWorldBot(botId: string): null { this.poses.delete(botId); return null; }
  getBotPose(botId: string): { x: number; y: number; angle: number } | null { return this.poses.get(botId) ?? null; }
  setBotMoveTarget(): void {}
  tradeSnapshot(owner: string, uid: string): TradeNetworkSnapshot | null {
    if (!this.netExists || owner !== OWNER || uid !== NET_UID) return null;
    return { goods: { ...this.net.goods }, freeCapacity: 10_000, x: 0, y: 0 };
  }
  tradeTransfer(owner: string, uid: string, spec: TradeTransferSpec): TradeTransferResult | null {
    if (this.tradeSnapshot(owner, uid) === null) return null;
    const taken = emptyHold();
    const puts = [];
    const deletes: string[] = [];
    if (spec.take) {
      const w = spec.take.want;
      for (const [g, n] of Object.entries(w.goods) as Array<[keyof Hold['goods'], number]>) {
        const have = this.net.goods[g] ?? 0;
        const t = Math.min(have, n);
        if (have - t > 0) this.net.goods[g] = have - t; else delete this.net.goods[g];
        if (t > 0) taken.goods[g] = t;
      }
      const prev = this.holds.get(spec.take.intoUid)?.hold ?? emptyHold();
      const into = cloneHold(prev);
      transferInto(into, cloneHold(taken), Infinity);
      puts.push({ holderUid: spec.take.intoUid, holderType: 'hauler' as const, ownerId: owner, sectorKey: 's', x: null, y: null, hold: into, expiresAt: null });
    }
    for (const r of spec.release ?? []) {
      const h = this.holds.get(r)?.hold;
      if (h) transferInto(this.net, cloneHold(h), Infinity);
      deletes.push(r);
    }
    for (const d of spec.destroy ?? []) deletes.push(d);
    this.holds.commit(puts, deletes, true, spec.extraOps ?? []);
    return { taken, overflow: emptyHold(), x: 0, y: 0 };
  }
  tradeBaseUnderAttack(): boolean { return this.underAttack; }
  tradeDropAt(hold: Hold): void { this.pods.push(cloneHold(hold)); }
  tradeNotify(playerId: string, n: TradeNotice): void { if (playerId === OWNER) this.notices.push(n); }
  /** Faithful kill: the real room spills the hauler's hold, then emits. */
  killHauler(haulerId: string): void {
    const rec = this.holds.get(haulerId);
    if (rec) { this.pods.push(cloneHold(rec.hold)); this.holds.delete(haulerId); }
    this.poses.delete(haulerId);
    this.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: haulerId });
  }
}

function setup(sectorKey = 's', mkRoom: (h: HoldStore) => FakeRoom = (h) => new FakeRoom(h)) {
  let now = 1_000_000;
  const s = sink();
  const holds = new HoldStore({ persistence: () => s, now: () => now });
  const store = new EconomyStore({ persistence: () => s, now: () => now });
  const room = mkRoom(holds);
  // Economy v2 W1 — credits move through the virtual wallet.
  const wallet = new Wallet({ persistence: () => s, now: () => now });
  const dir = new TradeDirector(new Map([[sectorKey, room]]), store, holds, {
    rng: () => 0.5, nowMs: () => now, controlIntervalMs: 1_000_000, dockMs: 1000, departMs: 1000, wallet,
  });
  dir.start();
  const advance = (ms: number): void => { now += ms; dir.tick(); };
  /** Fly the current hauler to its dock (the fake has no physics). */
  const arrive = (): string => {
    const deal = [...store.allDeals()][0]!;
    const run = deal.run!;
    room.poses.set(run.haulerId, { x: run.dockX, y: run.dockY, angle: 0 });
    return run.haulerId;
  };
  const credits = (): number => wallet.balance(OWNER);
  return { dir, store, holds, room, wallet, credits, advance, arrive, sink: s, stop: () => dir.stop() };
}

function acceptFirst(t: ReturnType<typeof setup>, kind: 'sell' | 'buy', good: 'salvage' | 'alloy', qty: number, recurrenceMin: 10 | null = null, sectorKey = 's') {
  const offer = t.dir.offersFor(OWNER).find((o) => o.kind === kind && o.good === good)!;
  const v = t.dir.acceptOffer(OWNER, sectorKey, NET_UID, {
    type: 'accept_offer', offerId: offer.offerId, networkEntityId: 1, qty,
    recurrenceMin, visits: recurrenceMin ? 3 : null, priceBandPct: 10,
  });
  expect(v.ok).toBe(true);
  return offer;
}

describe('TradeDirector regional prices (T3)', () => {
  afterEach(() => resetRegionalPrices());

  it('quotes the board with the region of the sector the player trades from', () => {
    const t = setup();
    try {
      const region = getSector('sol-prime')!.region;
      const all: Partial<Record<GoodId, number>> = {};
      for (const g of GOOD_IDS) all[g] = 1.4;
      setRegionalPrices(new Map([[region, all]]));
      const plain = t.dir.offersFor(OWNER);
      const regional = t.dir.offersFor(OWNER, 'sol-prime');
      expect(plain.length).toBeGreaterThan(0);
      // Goods offers carry the regional factor; packed structures are priced
      // by their bill (not regional).
      for (let i = 0; i < plain.length; i++) {
        const ratio = regional[i]!.unitPrice / plain[i]!.unitPrice;
        if (plain[i]!.product === undefined) expect(ratio).toBeCloseTo(1.4, 1);
        else expect(ratio).toBe(1);
      }
      // A sector outside the galaxy (a test room) gets the plain price.
      expect(t.dir.offersFor(OWNER, 'nowhere')).toEqual(plain);
    } finally {
      t.stop();
    }
  });
});

describe('TradeDirector', () => {
  it('SELL: goods go into the hauler at dock and credits arrive only on safe departure', () => {
    const t = setup();
    t.room.net.goods.salvage = 50;
    const offer = acceptFirst(t, 'sell', 'salvage', 20);
    t.advance(1); // start visit → inbound
    expect([...t.store.allDeals()][0]!.state).toBe('inbound');
    const hauler = t.arrive();
    t.advance(1); // dock → escrow
    expect(t.room.net.goods.salvage).toBe(30);
    expect(t.holds.get(hauler)!.hold.goods.salvage).toBe(20);
    expect(t.credits()).toBe(0); // nothing paid while docked
    t.advance(1000); // → departing
    t.advance(1000); // → settled
    expect(t.credits()).toBe(sellProceeds(20, offer.unitPrice));
    expect(t.holds.get(hauler)).toBeUndefined();
    expect([...t.store.allDeals()][0]!.state).toBe('settled');
    expect(t.store.rep(OWNER, 'traders')).toBe(REP_DEAL_COMPLETED);
    expect(t.store.view(OWNER).history[0]!.outcome).toBe('settled');
    t.stop();
  });

  it('BUY: the wallet pays at dock (held virtually); goods land on departure', () => {
    const t = setup();
    t.wallet.credit(OWNER, 2000, 'seed');
    const offer = acceptFirst(t, 'buy', 'alloy', 10);
    t.advance(1);
    t.arrive();
    t.advance(1);
    const cost = buyCost(10, offer.unitPrice);
    expect(t.credits()).toBe(2000 - cost);
    expect(t.room.net.goods.alloy).toBeUndefined();
    t.advance(1000);
    t.advance(1000);
    expect(t.room.net.goods.alloy).toBe(10);
    expect(t.credits()).toBe(2000 - cost);
    t.stop();
  });

  it('RAID while docked: the hauler’s goods spill, the buyer’s credits are refunded, pirates lose standing', () => {
    const t = setup();
    t.wallet.credit(OWNER, 2000, 'seed');
    acceptFirst(t, 'buy', 'alloy', 10);
    t.advance(1);
    const hauler = t.arrive();
    t.advance(1);
    t.dir.onHaulerDamaged(hauler, 'pirate');
    t.room.killHauler(hauler);
    expect(t.credits()).toBe(2000); // refunded in full
    expect(t.room.pods.some((p) => p.goods.alloy === 10)).toBe(true); // trader's goods spilled
    expect(t.store.rep('pirate', 'traders')).toBe(REP_PIRACY_HIT);
    expect([...t.store.allDeals()][0]!.state).toBe('failed');
    expect(t.room.notices.at(-1)!.event).toBe('raided');
    t.stop();
  });

  it('SELF-RAID: the owner shooting their own hauler forfeits the paid credits', () => {
    const t = setup();
    t.wallet.credit(OWNER, 2000, 'seed');
    const offer = acceptFirst(t, 'buy', 'alloy', 10);
    t.advance(1);
    const hauler = t.arrive();
    t.advance(1);
    t.dir.onHaulerDamaged(hauler, OWNER);
    t.room.killHauler(hauler);
    expect(t.credits()).toBe(2000 - buyCost(10, offer.unitPrice));
    expect(t.store.rep(OWNER, 'traders')).toBe(REP_SELF_RAID);
    t.stop();
  });

  it('SELL raided: the player’s goods are in the hauler and spill with it (no refund)', () => {
    const t = setup();
    t.room.net.goods.salvage = 50;
    acceptFirst(t, 'sell', 'salvage', 20);
    t.advance(1);
    const hauler = t.arrive();
    t.advance(1);
    t.room.killHauler(hauler);
    expect(t.room.net.goods.salvage).toBe(30);
    expect(t.room.pods.some((p) => p.goods.salvage === 20)).toBe(true);
    expect(t.credits()).toBe(0);
    t.stop();
  });

  it('skips a visit while the base is under attack, without spawning a hauler', () => {
    const t = setup();
    t.room.net.goods.salvage = 50;
    t.room.underAttack = true;
    acceptFirst(t, 'sell', 'salvage', 20);
    t.advance(1);
    const deal = [...t.store.allDeals()][0]!;
    expect(deal.state).toBe('scheduled');
    expect(deal.run).toBeNull();
    expect(t.room.poses.size).toBe(0);
    expect(t.store.view(OWNER).history[0]!.note).toContain('under attack');
    t.stop();
  });

  it('a recurring deal runs again after its interval', () => {
    const t = setup();
    t.room.net.goods.salvage = 100;
    acceptFirst(t, 'sell', 'salvage', 10, 10);
    for (let v = 0; v < 2; v++) {
      t.advance(1);
      t.arrive();
      t.advance(1);
      t.advance(1000);
      t.advance(1000);
      if (v === 0) {
        const d = [...t.store.allDeals()][0]!;
        expect(d.state).toBe('scheduled');
        expect(d.visitsLeft).toBe(2);
        t.advance(10 * 60_000);
      }
    }
    expect(t.room.net.goods.salvage).toBe(80);
    t.stop();
  });

  it('restart mid-visit: reconcile returns a docked sell’s goods to the base', () => {
    const t = setup();
    t.room.net.goods.salvage = 50;
    acceptFirst(t, 'sell', 'salvage', 20);
    t.advance(1);
    t.arrive();
    t.advance(1);
    expect(t.room.net.goods.salvage).toBe(30);
    // "Restart": a fresh director over the same stores (haulers are not persisted).
    t.stop();
    const dir2 = new TradeDirector(new Map([['s', t.room]]), t.store, t.holds, { controlIntervalMs: 1_000_000 });
    dir2.reconcile();
    expect(t.room.net.goods.salvage).toBe(50);
    const d = [...t.store.allDeals()][0]!;
    expect(d.run).toBeNull();
    expect(d.state).toBe('scheduled');
  });

  it('a BUY with too few credits never docks (the wallet is untouched)', () => {
    const t = setup();
    t.wallet.credit(OWNER, 5, 'seed');
    acceptFirst(t, 'buy', 'alloy', 10);
    t.advance(1);
    const deal = [...t.store.allDeals()][0]!;
    // Planning sees the wallet balance: too poor ⇒ the visit doesn't happen.
    expect(deal.run).toBeNull();
    expect(t.credits()).toBe(5);
    t.stop();
  });

  it('restart mid-BUY: reconcile refunds the credits the wallet paid at dock', () => {
    const t = setup();
    t.wallet.credit(OWNER, 2000, 'seed');
    acceptFirst(t, 'buy', 'alloy', 10);
    t.advance(1);
    t.arrive();
    t.advance(1);
    expect(t.credits()).toBeLessThan(2000);
    t.stop();
    const dir2 = new TradeDirector(new Map([['s', t.room]]), t.store, t.holds, { controlIntervalMs: 1_000_000, wallet: t.wallet });
    dir2.reconcile();
    expect(t.credits()).toBe(2000);
    expect([...t.store.allDeals()][0]!.run).toBeNull();
  });

  it('every escrow move persists the deal state in the SAME atomic group', () => {
    const t = setup();
    t.room.net.goods.salvage = 50;
    acceptFirst(t, 'sell', 'salvage', 20);
    t.advance(1);
    t.arrive();
    t.sink.ops.length = 0;
    t.advance(1); // dock
    const group = t.sink.ops.find((o) => o.type === 'GROUP') as Extract<PersistOp, { type: 'GROUP' }> | undefined;
    expect(group).toBeDefined();
    expect(group!.ops.some((o) => o.type === 'HOLD_PUT')).toBe(true);
    expect(group!.ops.some((o) => o.type === 'TRADE_DEAL_PUT')).toBe(true);
    t.stop();
  });

  it('refuses a deal when the player has no storage, or the network is at its deal cap', () => {
    const t = setup();
    const offer = t.dir.offersFor(OWNER).find((o) => o.kind === 'sell')!;
    const base = { type: 'accept_offer' as const, offerId: offer.offerId, networkEntityId: 1, qty: 1, recurrenceMin: null, visits: null, priceBandPct: 0 };
    expect(t.dir.acceptOffer(OWNER, 's', 'nope', base).ok).toBe(false);
    for (let i = 0; i < 3; i++) expect(t.dir.acceptOffer(OWNER, 's', NET_UID, base).ok).toBe(true);
    expect(t.dir.acceptOffer(OWNER, 's', NET_UID, base).message).toContain('at most 3');
    t.stop();
  });

  it('escort prompt: an NPC hitting the owner’s hauler sends one throttled under-fire notice', () => {
    const t = setup();
    t.room.net.goods.salvage = 50;
    acceptFirst(t, 'sell', 'salvage', 20);
    t.advance(1);
    const hauler = t.arrive();
    t.dir.onHaulerDamaged(hauler, null);
    t.dir.onHaulerDamaged(hauler, null);
    const fire = t.room.notices.filter((n) => n.event === 'under_fire');
    expect(fire).toHaveLength(1);
    expect(fire[0]!.message).not.toContain('#'); // no testMode room id in player text
    // An NPC raid records no pirate (no standing lost by anyone).
    expect([...t.store.allDeals()][0]!.run!.attackers).toEqual([]);
    t.stop();
  });
});

describe('TradeDirector faction treasuries (factions F2a)', () => {
  const saves = (t: ReturnType<typeof setup>): number =>
    t.sink.ops.filter((o) => o.type === 'ECON_STATE_PUT' && (o as { key: string }).key === 'treasuries').length;

  it('saves treasuries on its timer and on stop, never per coin', () => {
    const t = setup();
    t.advance(DEFAULT_TRADE_OPTIONS.treasurySaveMs); // clears the boot window
    const before = saves(t);
    for (let i = 0; i < 20; i++) t.dir.creditFaction('core', 5);
    expect(t.dir.spendFaction('core', 30)).toBe(true);
    expect(t.dir.spendFaction('core', 71)).toBe(false);
    expect(saves(t)).toBe(before);
    t.advance(1);
    expect(saves(t)).toBe(before); // inside the window
    t.advance(DEFAULT_TRADE_OPTIONS.treasurySaveMs);
    expect(saves(t)).toBe(before + 1);
    t.dir.creditFaction('core', 1);
    t.stop();
    expect(saves(t)).toBe(before + 2);
    expect(t.store.treasury('core')).toBe(71);
  });
});

/** Bigger sectors Z3: a room with the bot warp, recording each request. */
class WarpRoom extends FakeRoom {
  readonly warps: Array<{ id: string; x: number; y: number }> = [];
  readonly moves: Array<{ id: string; x: number; y: number }> = [];
  readonly phase = new Map<string, 0 | 1 | 2 | 3>();
  warpBot(id: string, x: number, y: number): boolean { this.warps.push({ id, x, y }); this.phase.set(id, 1); return true; }
  botWarpPhase(id: string): 0 | 1 | 2 | 3 { return this.phase.get(id) ?? 0; }
  override setBotMoveTarget(id?: string, x?: number, y?: number): void { this.moves.push({ id: id!, x: x!, y: y! }); }
}

describe('TradeDirector — haulers warp long legs (bigger sectors Z3)', () => {
  const SECTOR = 'sol-prime'; // solar: the hauler enters at a gate pocket, far out

  it('the inbound leg from the gate warps to the dock, once, and its budget is warp-sized', () => {
    const t = setup(SECTOR, (h) => new WarpRoom(h));
    const room = t.room as WarpRoom;
    t.room.net.goods.salvage = 50;
    acceptFirst(t, 'sell', 'salvage', 20, null, SECTOR);
    t.advance(1); // start visit → inbound
    const run = [...t.store.allDeals()][0]!.run!;
    const start = room.poses.get(run.haulerId)!;
    const len = Math.hypot(start.x - run.dockX, start.y - run.dockY);
    expect(len).toBeGreaterThan(aiWarpLegMin('trader-hauler'));
    expect(room.warps).toEqual([{ id: run.haulerId, x: run.dockX, y: run.dockY }]);
    expect(room.moves.at(-1)).toEqual({ id: run.haulerId, x: run.dockX, y: run.dockY });
    expect(run.inboundLegMs, 'plus the flight in from the rock field').toBe(Math.round(aiLegBudgetMs('trader-hauler', Math.hypot(start.x, start.y), 200, aiWarpFieldShort(SECTOR, 'trader-hauler', start.x, start.y, 0, 0))));
    expect(run.inboundLegMs!).toBeLessThan((len / 200) * 1000); // not the old flying budget
    t.advance(1); // still spooling: no second warp
    expect(room.warps).toHaveLength(1);
    t.stop();
  });

  it('a short last stretch to the dock is flown, not warped', () => {
    const t = setup(SECTOR, (h) => new WarpRoom(h));
    const room = t.room as WarpRoom;
    t.room.net.goods.salvage = 50;
    acceptFirst(t, 'sell', 'salvage', 20, null, SECTOR);
    t.advance(1);
    const run = [...t.store.allDeals()][0]!.run!;
    room.phase.set(run.haulerId, 0); // dropped out of its warp
    room.poses.set(run.haulerId, { x: run.dockX + 1500, y: run.dockY, angle: 0 });
    room.warps.length = 0;
    t.advance(1);
    expect(room.warps).toHaveLength(0);
    expect(room.moves.at(-1)).toEqual({ id: run.haulerId, x: run.dockX, y: run.dockY });
    t.stop();
  });
});
