/**
 * T2 — ConvoyDirector decision logic over hand-rolled fake rooms (the
 * TransitOrchestrator pattern). A fake bot "flies" by teleporting to its move
 * target; trade transfers move goods between a fake base stock and the real
 * HoldStore, so conservation is checked on real hold rows.
 */
import { describe, expect, it } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { cloneHold } from '../../core/cargo/hold.js';
import type { IPersistenceSink } from '../../core/contracts/IPersistenceSink.js';
import type { GoodId, Hold } from '../../shared-types/goods.js';
import { HoldStore } from '../cargo/HoldStore.js';
import type { TradeTransferResult, TradeTransferSpec } from '../cargo/StorageService.js';
import { regionalPriceFactor, resetRegionalPrices } from './regionalPrices.js';
import { ConvoyDirector, DEFAULT_CONVOY_OPTIONS } from './ConvoyDirector.js';
import { bayBehindFence, convoyDockTarget, dockPoint, edgeNear } from './convoyDocking.js';
import type { ConvoyBay, ConvoyRoom, CraneHaulJob, NpcBaseTrade } from './convoyRoom.js';
import { clearConvoyHaulers, convoyHaulerFactions } from './convoyCarriers.js';
import { chooseCarrier } from '../../core/economy/freight.js';
import { BASE_PRICES } from '../../shared-types/economy.js';
import { MINOR_FACTIONS } from '../../shared-types/factions.js';
import { aiLegBudgetMs, aiWarpFieldShort, aiWarpLegMin } from '../livingworld/aiWarpLegs.js';

/** A mining company in the core region (it contracts its freight). */
const MINING = MINOR_FACTIONS.find((f) => f.region === 'core' && f.specialty === 'mining')?.id ?? MINOR_FACTIONS.find((f) => f.region === 'core' && f.specialty !== 'freight')!.id;

const SINK: IPersistenceSink = {
  enqueueCritical: () => {}, enqueueVolatile: () => {},
  enqueueCriticalAwaitable: () => Promise.resolve({}), shutdown: () => Promise.resolve({ drained: 0 }),
};

interface FakeBase { owner: string; uid: string; stock: Partial<Record<GoodId, number>>; uses: Partial<Record<GoodId, number>>; box: NpcBaseTrade['box']; player?: NpcBaseTrade['player']; bay?: ConvoyBay }

class FakeRoom implements ConvoyRoom {
  readonly bus = new Bus();
  readonly poses = new Map<string, { x: number; y: number; angle: number }>();
  readonly dropped: Hold[] = [];
  readonly committedOps: unknown[] = [];
  /** S5 — the sector is asleep (haulers do not fly). */
  asleep = false;
  isSectorAsleep(): boolean { return this.asleep; }
  constructor(readonly bases: FakeBase[], readonly holds: HoldStore) {}
  eventBus(): Bus { return this.bus; }
  hasFreeSlot(): boolean { return true; }
  spawnLivingWorldBot(s: { botId: string; x: number; y: number }): boolean { this.poses.set(s.botId, { x: s.x, y: s.y, angle: 0 }); return true; }
  despawnLivingWorldBot(id: string): unknown { this.poses.delete(id); return null; }
  getBotPose(id: string) { return this.poses.get(id) ?? null; }
  setBotMoveTarget(id: string, x: number, y: number): void { const p = this.poses.get(id); if (p) { p.x = x; p.y = y; } }
  tradeDropAt(h: Hold): void { this.dropped.push(h); }
  clearPointNear(x: number, y: number) { return { x, y }; }
  npcBaseTrade(): NpcBaseTrade[] {
    return this.bases.map((b) => ({ owner: b.owner, networkUid: b.uid, box: b.box, ...(b.player ? { player: b.player } : {}), ...(b.bay ? { bay: b.bay } : {}), view: { stock: { ...b.stock }, freeCapacity: 100_000, uses: b.uses, makes: {} } }));
  }
  tradeTransfer(owner: string, uid: string, spec: TradeTransferSpec): TradeTransferResult | null {
    const b = this.bases.find((x) => x.owner === owner && x.uid === uid);
    if (!b) return null;
    const taken: Hold = { goods: {}, blueprints: [] };
    if (spec.take) {
      for (const [g, n] of Object.entries(spec.take.want.goods)) {
        const t = Math.min(b.stock[g as GoodId] ?? 0, n ?? 0);
        b.stock[g as GoodId] = (b.stock[g as GoodId] ?? 0) - t;
        if (t > 0) taken.goods[g as GoodId] = t;
      }
      this.holds.put({ holderUid: spec.take.intoUid, holderType: 'hauler', ownerId: null, sectorKey: 's', x: null, y: null, hold: cloneHold(taken), expiresAt: null }, false);
    }
    const ops = [...(spec.extraOps ?? []), ...(spec.extraOpsFor ? spec.extraOpsFor(taken) : [])];
    this.committedOps.push(...ops);
    for (const h of spec.release ?? []) {
      const rec = this.holds.get(h);
      if (rec) for (const [g, n] of Object.entries(rec.hold.goods)) b.stock[g as GoodId] = (b.stock[g as GoodId] ?? 0) + (n ?? 0);
      this.holds.delete(h, false);
    }
    return { taken, overflow: { goods: {}, blueprints: [] }, x: 0, y: 0 };
  }
}

const BOX_A = { x0: 2000, x1: 3000, y0: 2000, y1: 3000 };
const BOX_B = { x0: -3000, x1: -2000, y0: -3000, y1: -2000 };

function setup(sameSector: boolean, clock: { t: number }, routeHops?: (a: string, b: string) => number) {
  const holds = new HoldStore({ persistence: () => SINK });
  const exporter: FakeBase = { owner: 'npc:traders:ex', uid: 'u-ex', stock: { alloy: 1000 }, uses: {}, box: BOX_A };
  const importer: FakeBase = { owner: 'npc:traders:im', uid: 'u-im', stock: {}, uses: { alloy: 20 }, box: BOX_B };
  const rooms = new Map<string, ConvoyRoom>();
  let ra: FakeRoom, rb: FakeRoom;
  if (sameSector) {
    ra = rb = new FakeRoom([exporter, importer], holds);
    rooms.set('sol-prime', ra);
  } else {
    ra = new FakeRoom([exporter], holds);
    rb = new FakeRoom([importer], holds);
    rooms.set('sol-prime', ra);
    rooms.set('vega-reach', rb);
  }
  const dir = new ConvoyDirector(rooms, holds, { ...DEFAULT_CONVOY_OPTIONS, planIntervalMs: 1000, hopMs: 20_000, ...(routeHops ? { routeHops } : {}) }, () => clock.t);
  return { holds, exporter, importer, ra, rb, dir };
}

describe('ConvoyDirector (T2)', () => {
  it('same sector: load at the exporter, unload at the importer, leave — goods conserved, no hold left', () => {
    const clock = { t: 0 };
    const { holds, exporter, importer, dir } = setup(true, clock);
    dir.tick(); // plan + launch
    expect(dir.active()).toHaveLength(1);
    expect(dir.active()[0]!.phase).toBe('pickup');
    for (let i = 0; i < 8 && dir.active().length > 0; i++) { clock.t += 1000; dir.tick(); }
    expect(dir.active()).toHaveLength(0);
    const moved = importer.stock.alloy ?? 0;
    expect(moved).toBeGreaterThan(0);
    expect((exporter.stock.alloy ?? 0) + moved).toBe(1000);
    expect(holds.ofType('hauler')).toHaveLength(0);
  });

  it('across sectors: in transit for hops × hopMs, then delivers in the importer room', () => {
    const clock = { t: 0 };
    const { importer, ra, rb, dir } = setup(false, clock);
    const stepUntil = (phase: string): void => {
      for (let i = 0; i < 10 && dir.active()[0]?.phase !== phase; i++) { clock.t += 1000; dir.tick(); }
      expect(dir.active()[0]?.phase).toBe(phase);
    };
    dir.tick();
    stepUntil('outbound'); // flew to the exporter's dock and loaded
    stepUntil('transit'); // flew to the edge and left
    expect(ra.poses.size, 'the hauler left the exporter sector').toBe(0);
    clock.t += 10_000; dir.tick();
    expect(dir.active()[0]!.phase, 'still travelling (sol-prime → vega-reach is ≥ 1 hop)').toBe('transit');
    for (let i = 0; i < 40 && dir.active().length > 0; i++) { clock.t += 5_000; dir.tick(); }
    expect(dir.active()).toHaveLength(0);
    expect(importer.stock.alloy ?? 0).toBeGreaterThan(0);
    expect(rb.poses.size).toBe(0);
  });

  it('H2: a convoy rides the transit links — its transit lasts route hops × hopMs', () => {
    for (const [hops, ms] of [[0.5, 10_000], [3, 60_000]] as const) {
      const clock = { t: 0 };
      const { dir } = setup(false, clock, () => hops);
      dir.tick();
      for (let i = 0; i < 20 && dir.active()[0]?.phase !== 'transit'; i++) { clock.t += 1000; dir.tick(); }
      expect(dir.active()[0]?.phase).toBe('transit');
      const left = clock.t;
      for (let i = 0; i < 200 && dir.active()[0]?.phase === 'transit'; i++) { clock.t += 500; dir.tick(); }
      expect(clock.t - left, `${hops} hops`).toBeGreaterThanOrEqual(ms);
      expect(clock.t - left, `${hops} hops`).toBeLessThanOrEqual(ms + 1000);
    }
  });

  it('v4 C: a contracted carrier flies the hauler with the owner and is paid its cut on delivery', () => {
    for (const [owner, carrier] of [['npc:traders:ex', 'traders'], [`npc:${MINING}:ex`, null]] as const) {
      clearConvoyHaulers();
      const clock = { t: 0 };
      const holds = new HoldStore({ persistence: () => SINK });
      const exporter: FakeBase = { owner, uid: 'u-ex', stock: { alloy: 1000 }, uses: {}, box: BOX_A };
      const importer: FakeBase = { owner: 'npc:traders:im', uid: 'u-im', stock: {}, uses: { alloy: 20 }, box: BOX_B };
      const rooms = new Map<string, ConvoyRoom>([['sol-prime', new FakeRoom([exporter, importer], holds)]]);
      const paid: Array<[string, number]> = [];
      const pay = {
        wallet: { balance: () => 0, credit: () => undefined, creditDeferred: () => null, debitDeferred: () => null },
        sink: () => ({ creditFaction: (f: string, n: number) => paid.push([f, n]) }),
      } as unknown as ConstructorParameters<typeof ConvoyDirector>[4];
      const dir = new ConvoyDirector(rooms, holds, { ...DEFAULT_CONVOY_OPTIONS, planIntervalMs: 1000 }, () => clock.t, pay);
      dir.tick();
      const haulerId = dir.active()[0]!.haulerId;
      const f = convoyHaulerFactions(haulerId)!;
      expect(f.owner).toBe(owner.split(':')[1]);
      if (carrier === 'traders') {
        // The Traders run their own freight: no contract, no fee.
        expect(f.carrier).toBe('traders');
      } else {
        expect(f.carrier).not.toBe(f.owner);
      }
      for (let i = 0; i < 8 && dir.active().length > 0; i++) { clock.t += 1000; dir.tick(); }
      expect(dir.active()).toHaveLength(0);
      expect(convoyHaulerFactions(haulerId), 'forgotten when the convoy ends').toBeUndefined();
      const moved = importer.stock.alloy ?? 0;
      if (carrier === 'traders') expect(paid).toEqual([]);
      else {
        const { cut } = chooseCarrier(f.owner, 'core');
        expect(paid).toEqual([[f.carrier, Math.round(moved * BASE_PRICES.alloy * cut)]]);
      }
    }
  });

  it('T3: the planning pass publishes regional price factors from base stock', () => {
    const clock = { t: 0 };
    const { dir } = setup(true, clock);
    resetRegionalPrices();
    dir.tick();
    // sol-prime's region holds 1000 alloy against a 200 target: a glut, cheaper.
    expect(regionalPriceFactor('sol-prime', 'alloy')).toBeLessThan(1);
    expect(regionalPriceFactor('sol-prime', 'fuel')).toBe(1);
    resetRegionalPrices();
  });

  it('a raided hauler ends its convoy (the room spills the hold)', () => {
    const clock = { t: 0 };
    const { ra, dir } = setup(true, clock);
    dir.start();
    try {
      dir.tick();
      const id = dir.active()[0]!.haulerId;
      ra.poses.delete(id);
      ra.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: id } as never);
      expect(dir.active()).toHaveLength(0);
    } finally {
      dir.stop();
    }
  });

  it('start() discards convoy holds a crash left behind', () => {
    const clock = { t: 0 };
    const { holds, dir } = setup(true, clock);
    holds.put({ holderUid: 'hauler-convoy-old', holderType: 'hauler', ownerId: null, sectorKey: 's', x: null, y: null, hold: { goods: { alloy: 5 }, blueprints: [] }, expiresAt: null }, false);
    holds.put({ holderUid: 'hauler-deal-keep', holderType: 'hauler', ownerId: null, sectorKey: 's', x: null, y: null, hold: { goods: { alloy: 5 }, blueprints: [] }, expiresAt: null }, false);
    dir.start();
    dir.stop();
    expect(holds.get('hauler-convoy-old')).toBeUndefined();
    expect(holds.get('hauler-deal-keep')).toBeDefined();
  });

  it('docks outside the footprint; enters on the base side, never inside it', () => {
    const d = dockPoint(BOX_A, 250, 0, 0);
    expect(d.x).toBeLessThanOrEqual(BOX_A.x0 - 250);
    expect(d.y).toBeLessThanOrEqual(BOX_A.y0 - 250);
    // BOX_A sits toward +x +y: enter on that side, outside the box.
    const e = edgeNear(BOX_A, 4500, 550);
    expect(e.x).toBeGreaterThan(0);
    expect(e.y).toBeGreaterThan(0);
    const inside = e.x > BOX_A.x0 - 550 && e.x < BOX_A.x1 + 550 && e.y > BOX_A.y0 - 550 && e.y < BOX_A.y1 + 550;
    expect(inside).toBe(false);
    // A base reaching the edge along the ray: step back toward the centre.
    const big = { x0: 1000, x1: 4900, y0: 1000, y1: 4900 };
    const e2 = edgeNear(big, 4500, 550);
    expect(e2.x < big.x0 - 550 || e2.y < big.y0 - 550).toBe(true);
  });

  it('does not promise the same exporter goods twice while a convoy is still on its way', () => {
    const clock = { t: 0 };
    const holds = new HoldStore({ persistence: () => SINK });
    const exporter: FakeBase = { owner: 'npc:traders:ex', uid: 'u-ex', stock: { alloy: 205 }, uses: {}, box: BOX_A };
    const i1: FakeBase = { owner: 'npc:traders:i1', uid: 'u-1', stock: {}, uses: { alloy: 20 }, box: BOX_B };
    const room = new FakeRoom([exporter, i1], holds);
    // Never let the hauler reach the dock: it stays in pickup.
    room.setBotMoveTarget = () => {};
    const dir = new ConvoyDirector(new Map([['sol-prime', room]]), holds, { ...DEFAULT_CONVOY_OPTIONS, planIntervalMs: 1000 }, () => clock.t);
    dir.tick();
    expect(dir.active()).toHaveLength(1);
    i1.uses = { alloy: 20 }; // still needs it — but it's in flight
    const i2: FakeBase = { owner: 'npc:traders:i2', uid: 'u-2', stock: {}, uses: { alloy: 20 }, box: BOX_B };
    room.bases.push(i2);
    clock.t += 1000; dir.tick();
    // 205 alloy: the first convoy promised 200 (a hauler-load); the 5 left
    // (weight 10) are below a worthwhile load — no second convoy. Without the
    // promise, the exporter would still look like it had 205 to give.
    expect(dir.active()).toHaveLength(1);
  });
});


describe('ConvoyDirector — player Freight Dock orders (T4b)', () => {
  function payments(balance: number) {
    const wallet = {
      bal: balance,
      balance() { return this.bal; },
      credit(_p: string, n: number) { this.bal += n; return this.bal; },
      creditDeferred(_p: string, n: number) { this.bal += Math.floor(n); return { type: 'WALLET_PUT', delta: Math.floor(n) } as never; },
      debitDeferred(_p: string, n: number) { const a = Math.ceil(n); if (this.bal < a) return null; this.bal -= a; return { type: 'WALLET_PUT', delta: -a } as never; },
    };
    const fills: Array<{ good: string; qty: number; side: string; value: number }> = [];
    const sink = {
      dockQuote: () => ({ buy: 10, sell: 6 }),
      volumeLeft: () => 1_000_000,
      recordDockFill: (_p: string, good: string, qty: number, side: string, value: number) => { fills.push({ good, qty, side, value }); },
    };
    return { wallet, fills, pay: { wallet, sink: () => sink as never } };
  }

  function run(dir: ConvoyDirector, clock: { t: number }): void {
    dir.tick();
    for (let i = 0; i < 12 && dir.active().length > 0; i++) { clock.t += 1000; dir.tick(); }
  }

  it('a player import is clamped to what they can afford and paid on delivery, atomically', () => {
    const clock = { t: 0 };
    const holds = new HoldStore({ persistence: () => SINK });
    const npc: FakeBase = { owner: 'npc:traders:ex', uid: 'u-ex', stock: { alloy: 1000 }, uses: {}, box: BOX_A };
    const me: FakeBase = { owner: 'pilot-1', uid: 'u-me', stock: {}, uses: { alloy: 20 }, box: BOX_B, player: { imports: ['alloy'], exports: [] } };
    const room = new FakeRoom([npc, me], holds);
    const { wallet, fills, pay } = payments(500); // 10¢ each ⇒ 50 affordable
    const dir = new ConvoyDirector(new Map([['sol-prime', room]]), holds, { ...DEFAULT_CONVOY_OPTIONS, planIntervalMs: 1_000_000 }, () => clock.t, pay);
    run(dir, clock);
    expect(me.stock.alloy).toBe(50);
    expect(wallet.bal).toBe(0);
    expect(fills).toEqual([{ good: 'alloy', qty: 50, side: 'buy', value: 500 }]);
    expect(room.committedOps, 'the wallet op rides the delivery group').toContainEqual({ type: 'WALLET_PUT', delta: -500 });
  });

  it('a player export is paid for exactly what was taken, at pickup', () => {
    const clock = { t: 0 };
    const holds = new HoldStore({ persistence: () => SINK });
    const me: FakeBase = { owner: 'pilot-1', uid: 'u-me', stock: { alloy: 101 }, uses: { alloy: 0.1 }, box: BOX_A, player: { imports: [], exports: ['alloy'] } };
    const npc: FakeBase = { owner: 'npc:traders:im', uid: 'u-im', stock: {}, uses: { alloy: 20 }, box: BOX_B };
    const room = new FakeRoom([me, npc], holds);
    const { wallet, fills, pay } = payments(0);
    const dir = new ConvoyDirector(new Map([['sol-prime', room]]), holds, { ...DEFAULT_CONVOY_OPTIONS, planIntervalMs: 1_000_000 }, () => clock.t, pay);
    run(dir, clock);
    // Keeps its order level (1); the other 100 sold at 6¢.
    expect(me.stock.alloy).toBe(1);
    expect(npc.stock.alloy).toBe(100);
    expect(wallet.bal).toBe(600);
    expect(fills).toEqual([{ good: 'alloy', qty: 100, side: 'sell', value: 600 }]);
  });

  it('two players never trade with each other through convoys', () => {
    const clock = { t: 0 };
    const holds = new HoldStore({ persistence: () => SINK });
    const seller: FakeBase = { owner: 'pilot-1', uid: 'u-1', stock: { alloy: 500 }, uses: { alloy: 0.1 }, box: BOX_A, player: { imports: [], exports: ['alloy'] } };
    const buyer: FakeBase = { owner: 'pilot-2', uid: 'u-2', stock: {}, uses: { alloy: 20 }, box: BOX_B, player: { imports: ['alloy'], exports: [] } };
    const room = new FakeRoom([seller, buyer], holds);
    const dir = new ConvoyDirector(new Map([['sol-prime', room]]), holds, DEFAULT_CONVOY_OPTIONS, () => clock.t, payments(10_000).pay);
    dir.tick();
    expect(dir.active()).toHaveLength(0);
  });

  it('an importer who can no longer pay at delivery gets nothing', () => {
    const clock = { t: 0 };
    const holds = new HoldStore({ persistence: () => SINK });
    const npc: FakeBase = { owner: 'npc:traders:ex', uid: 'u-ex', stock: { alloy: 1000 }, uses: {}, box: BOX_A };
    const me: FakeBase = { owner: 'pilot-1', uid: 'u-me', stock: {}, uses: { alloy: 20 }, box: BOX_B, player: { imports: ['alloy'], exports: [] } };
    const room = new FakeRoom([npc, me], holds);
    const { wallet, pay } = payments(500);
    const dir = new ConvoyDirector(new Map([['sol-prime', room]]), holds, { ...DEFAULT_CONVOY_OPTIONS, planIntervalMs: 1_000_000 }, () => clock.t, pay);
    dir.tick();
    wallet.bal = 0; // spent elsewhere before the convoy arrived
    for (let i = 0; i < 12 && dir.active().length > 0; i++) { clock.t += 1000; dir.tick(); }
    expect(me.stock.alloy ?? 0).toBe(0);
    expect(wallet.bal).toBe(0);
  });
});

describe('ConvoyDirector — the crane bay (structure-restyle 3h)', () => {
  it('convoyDockTarget: the bay centre when the base has one, else the box edge', () => {
    expect(convoyDockTarget({ box: BOX_A, bay: { dockId: 'd', x: 2500, y: 3460 } }, 250, 0, 0)).toEqual({ x: 2500, y: 3460 });
    expect(convoyDockTarget({ box: BOX_A }, 250, 0, 0)).toEqual(dockPoint(BOX_A, 250, 0, 0));
  });

  it('bayBehindFence: inside the emitters\' box is fenced; outside it, or no fence, is reachable', () => {
    const ring = [{ x: -1000, y: -1000 }, { x: 1000, y: -1000 }, { x: 1000, y: 1000 }, { x: -1000, y: 1000 }];
    expect(bayBehindFence(0, 460, ring)).toBe(true);
    expect(bayBehindFence(0, 1460, ring)).toBe(false);
    expect(bayBehindFence(0, 460, [])).toBe(false);
    expect(bayBehindFence(0, 460, [{ x: 0, y: 0 }]), 'one pylon is no fence').toBe(false);
  });

  /** A fake room whose crane runs a job when the test says the hold ends. */
  class CraneRoom extends FakeRoom {
    readonly jobs = new Map<string, CraneHaulJob>();
    serveAnswer: 'serving' | 'none' = 'serving';
    cancelled = 0;
    craneServe(botId: string, job: CraneHaulJob): 'serving' | 'none' {
      if (this.serveAnswer === 'none') return 'none';
      if (!this.jobs.has(botId)) this.jobs.set(botId, job);
      return 'serving';
    }
    craneCancel(botId: string): void { if (this.jobs.delete(botId)) this.cancelled++; }
    holdEnds(): void { for (const [id, j] of [...this.jobs]) { this.jobs.delete(id); j.atHoldEnd(); } }
  }

  function craneSetup() {
    const holds = new HoldStore({ persistence: () => SINK });
    const exporter: FakeBase = { owner: 'npc:traders:ex', uid: 'u-ex', stock: { alloy: 1000 }, uses: {}, box: BOX_A, bay: { dockId: 'dock-ex', x: 2500, y: 3460 } };
    const importer: FakeBase = { owner: 'npc:traders:im', uid: 'u-im', stock: {}, uses: { alloy: 20 }, box: BOX_B };
    const room = new CraneRoom([exporter, importer], holds);
    const clock = { t: 0 };
    const dir = new ConvoyDirector(new Map([['sol-prime', room]]), holds, { ...DEFAULT_CONVOY_OPTIONS, planIntervalMs: 1000 }, () => clock.t);
    return { holds, exporter, importer, room, clock, dir };
  }

  it('flies to the bay centre, asks the crane, and loads only when the hold ends (not on arrival)', () => {
    const { exporter, room, clock, dir } = craneSetup();
    dir.tick();
    const c = dir.active()[0]!;
    expect(c.phase).toBe('pickup');
    for (let i = 0; i < 5; i++) { clock.t += 1000; dir.tick(); }
    expect(room.poses.get(c.haulerId), 'parked on the bay centre').toEqual(expect.objectContaining({ x: 2500, y: 3460 }));
    const job = room.jobs.get(c.haulerId)!;
    expect(job).toMatchObject({ dockId: 'dock-ex', owner: 'npc:traders:ex', cargo: 'load' });
    expect(job.weight).toBeGreaterThan(0);
    expect(dir.active()[0]!.phase, 'waiting on the crane').toBe('pickup');
    expect(exporter.stock.alloy, 'nothing taken on arrival').toBe(1000);
    room.holdEnds();
    expect(exporter.stock.alloy, 'taken at hold end').toBeLessThan(1000);
    expect(dir.active()[0]!.phase).toBe('delivery');
    // The importer has no bay: the old box-edge dock and atomic release.
    for (let i = 0; i < 8 && dir.active().length > 0; i++) { clock.t += 1000; dir.tick(); }
    expect(dir.active()).toHaveLength(0);
    expect(room.jobs.size).toBe(0);
  });

  it('a dock that cannot serve (\'none\') falls back to the atomic take on arrival', () => {
    const { exporter, room, clock, dir } = craneSetup();
    room.serveAnswer = 'none';
    dir.tick();
    for (let i = 0; i < 5 && dir.active()[0]?.phase === 'pickup'; i++) { clock.t += 1000; dir.tick(); }
    expect(exporter.stock.alloy).toBeLessThan(1000);
    expect(dir.active()[0]?.phase).toBe('delivery');
  });

  it('a crane wait past the phase budget cancels the job and trades atomically', () => {
    const { exporter, room, clock, dir } = craneSetup();
    dir.tick();
    clock.t += 1000; dir.tick(); // flies onto the bay
    clock.t += 1000; dir.tick(); // asks the crane
    expect(room.jobs.size).toBe(1);
    clock.t += 10 * DEFAULT_CONVOY_OPTIONS.phaseTimeoutMs; dir.tick(); // past the leg budget too
    expect(room.cancelled).toBe(1);
    expect(exporter.stock.alloy).toBeLessThan(1000);
    expect(dir.active()[0]?.phase).toBe('delivery');
  });

  it('a hauler that reaches the bay late in its leg still gets the crane (no timeout mid-hold)', () => {
    const { exporter, room, clock, dir } = craneSetup();
    // The hauler is stuck (e.g. frozen in a sector with no pilot) for most
    // of its leg budget, then reaches the bay with one second to spare.
    const move = room.setBotMoveTarget.bind(room);
    room.setBotMoveTarget = () => {};
    dir.tick();
    const c = dir.active()[0]!;
    const pose = room.poses.get(c.haulerId)!;
    // The leg's budget (a long leg is budgeted as its warp, bigger sectors Z3).
    const leg = DEFAULT_CONVOY_OPTIONS.phaseTimeoutMs + aiLegBudgetMs('trader-hauler', Math.hypot(pose.x - 2500, pose.y - 3460), 200);
    clock.t += leg - 1000;
    move(c.haulerId, 2500, 3460);
    room.setBotMoveTarget = move;
    dir.tick();
    expect(room.jobs.size, 'served on arrival').toBe(1);
    // The crane's settle + reach + hold run on past the old leg budget.
    for (let i = 0; i < 10; i++) { clock.t += 1000; dir.tick(); }
    expect(room.cancelled, 'not cut off mid-hold').toBe(0);
    expect(exporter.stock.alloy).toBe(1000);
    room.holdEnds();
    expect(exporter.stock.alloy).toBeLessThan(1000);
  });

  it('a hold end after the convoy is gone (raided) trades nothing', () => {
    const { exporter, room, dir, clock } = craneSetup();
    dir.tick();
    clock.t += 1000; dir.tick();
    clock.t += 1000; dir.tick();
    expect(room.jobs.size).toBe(1);
    const id = dir.active()[0]!.haulerId;
    dir.start();
    try {
      room.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: id } as never);
      room.holdEnds();
      expect(exporter.stock.alloy).toBe(1000);
    } finally {
      dir.stop();
    }
  });
});

describe('ConvoyDirector — sleeping sectors (empty-sectors S5)', () => {
  it('asleep at both ends: the hauler never flies, each leg takes its flying time, goods still move', () => {
    const clock = { t: 0 };
    const { holds, exporter, importer, ra, rb, dir } = setup(false, clock);
    ra.asleep = true;
    rb.asleep = true;
    dir.tick();
    const haulerId = dir.active()[0]!.haulerId;
    const spawned = { ...ra.poses.get(haulerId)! };
    clock.t += 1000; dir.tick();
    expect(dir.active()[0]!.phase, 'a leg is not instant').toBe('pickup');
    expect(ra.poses.get(haulerId), 'the frozen hauler stays put').toEqual(spawned);
    let loadedAt = -1;
    const mine = () => dir.active().find((c) => c.haulerId === haulerId);
    for (let i = 0; i < 2000 && mine() !== undefined; i++) {
      clock.t += 1000; dir.tick();
      if (loadedAt < 0 && mine()?.phase === 'outbound') loadedAt = clock.t;
    }
    expect(mine(), 'the first convoy finished').toBeUndefined();
    expect(loadedAt, 'loaded after flying to the dock (well past 1 s)').toBeGreaterThan(2000);
    const moved = importer.stock.alloy ?? 0;
    expect(moved, 'the pickup traded instead of timing out empty').toBeGreaterThan(0);
    const aboard = holds.ofType('hauler').reduce((n, h) => n + (h.hold.goods.alloy ?? 0), 0);
    expect((exporter.stock.alloy ?? 0) + moved + aboard, 'conserved (later convoys may be mid-run)').toBe(1000);
    expect(ra.poses.has(haulerId) || rb.poses.has(haulerId)).toBe(false);
  });

  it('a sector that wakes mid-leg flies the hauler from where it stood', () => {
    const clock = { t: 0 };
    const { importer, ra, dir } = setup(true, clock);
    ra.asleep = true;
    dir.tick();
    clock.t += 1000; dir.tick();
    expect(dir.active()[0]!.phase).toBe('pickup');
    ra.asleep = false;
    for (let i = 0; i < 8 && dir.active().length > 0; i++) { clock.t += 1000; dir.tick(); }
    expect(dir.active()).toHaveLength(0);
    expect(importer.stock.alloy ?? 0).toBeGreaterThan(0);
  });
});

/** Bigger sectors Z3: a room with the bot warp; the ship stays put while it spools. */
class WarpRoom extends FakeRoom {
  readonly warps: Array<{ id: string; x: number; y: number }> = [];
  readonly phase = new Map<string, 0 | 1 | 2 | 3>();
  moved = 0;
  warpBot(id: string, x: number, y: number): boolean { this.warps.push({ id, x, y }); this.phase.set(id, 1); return true; }
  botWarpPhase(id: string): 0 | 1 | 2 | 3 { return this.phase.get(id) ?? 0; }
  override setBotMoveTarget(): void { this.moved++; } // no physics: the hauler never gets there
}

describe('ConvoyDirector — long legs warp (bigger sectors Z3)', () => {
  function warpSetup(clock: { t: number }) {
    const holds = new HoldStore({ persistence: () => SINK });
    const exporter: FakeBase = { owner: 'npc:traders:ex', uid: 'u-ex', stock: { alloy: 1000 }, uses: {}, box: BOX_A };
    const importer: FakeBase = { owner: 'npc:traders:im', uid: 'u-im', stock: {}, uses: { alloy: 20 }, box: BOX_B };
    const ra = new WarpRoom([exporter], holds);
    const rooms = new Map<string, ConvoyRoom>([['sol-prime', ra], ['vega-reach', new FakeRoom([importer], holds)]]);
    const dir = new ConvoyDirector(rooms, holds, { ...DEFAULT_CONVOY_OPTIONS, planIntervalMs: 1_000_000, hopMs: 20_000 }, () => clock.t);
    return { ra, dir };
  }

  it('the pickup leg from the gate pocket warps to the base, once while it spools', () => {
    const clock = { t: 0 };
    const { ra, dir } = warpSetup(clock);
    dir.tick(); // plan + launch: the hauler enters at the gate pocket, far out
    const id = dir.active()[0]!.haulerId;
    clock.t += 1000; dir.tick();
    expect(ra.warps.map((w) => w.id)).toEqual([id]);
    const at = ra.getBotPose(id)!;
    expect(Math.hypot(ra.warps[0]!.x - at.x, ra.warps[0]!.y - at.y)).toBeGreaterThan(aiWarpLegMin('trader-hauler'));
    clock.t += 1000; dir.tick();
    expect(ra.warps).toHaveLength(1);
  });

  it('the leg budget is warp-sized: a stuck hauler gives up well before the old flying budget', () => {
    const clock = { t: 0 };
    const { ra, dir } = warpSetup(clock);
    dir.tick();
    const id = dir.active()[0]!.haulerId;
    const at = ra.getBotPose(id)!;
    const target = convoyDockTarget({ owner: 'npc:traders:ex', uid: 'u-ex', box: BOX_A }, DEFAULT_CONVOY_OPTIONS.dockMargin, at.x, at.y);
    const len = Math.hypot(target.x - at.x, target.y - at.y);
    const budget = DEFAULT_CONVOY_OPTIONS.phaseTimeoutMs + aiLegBudgetMs('trader-hauler', len, 200, aiWarpFieldShort('sol-prime', 'trader-hauler', at.x, at.y, target.x, target.y));
    const oldBudget = DEFAULT_CONVOY_OPTIONS.phaseTimeoutMs + (len / 200) * 1000;
    expect(budget).toBeLessThan(oldBudget);
    clock.t += budget - 1000; dir.tick();
    expect(dir.active()[0]?.phase, 'still on its leg inside the budget').toBe('pickup');
    clock.t += 2000; dir.tick();
    expect(dir.active(), 'timed out: never reached the base, leaves').toHaveLength(0);
  });
});
