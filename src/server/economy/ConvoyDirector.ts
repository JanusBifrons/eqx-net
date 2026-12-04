/**
 * ConvoyDirector — trade between NPC bases (plan soft-leaping-truffle v3, T2).
 * Process-global, unref'd ~1 s control loop (discrete logic, never the 60 Hz
 * tick). Every galaxy room is live (rooms are created at boot and simulate when
 * empty), so each NPC base runs its real production; convoys move the goods
 * the chain needs between them.
 *
 * Planning (every `planIntervalMs`): every room reports its NPC bases' stock
 * and use/make rates; the pure `matchConvoys` decides who ships what to whom.
 *
 * One convoy = one `trader-hauler` (id prefix `hauler-convoy-`, so every
 * existing hauler rule applies — a killed hauler spills its hold):
 *   pickup   — enters the exporter's sector at the edge on the base's own
 *              side (just clear of its footprint), flies to the nearest point
 *              of the base's expanded box (fenced bases block every ship, so
 *              the dock is OUTSIDE the footprint) and loads: one atomic
 *              `tradeTransfer` take into its hold;
 *   outbound — flies back to that edge point and leaves;
 *   transit  — abstract, `hopMs` per galaxy hop (skipped in the same sector).
 *              v4 H2: the route rides the transit hubs' teleporter links
 *              (`transitRouteHops`: a link counts half a hop), so a convoy
 *              between two linked bases arrives sooner, and planning prefers
 *              exporters a link brings closer;
 *   delivery — enters the importer's sector and docks the same way; unloads:
 *              one atomic `tradeTransfer` release (overflow drops as a pod);
 *   crane    — (structure-restyle 3h) at a base whose Freight Dock bay a
 *              hauler can reach (`NpcBaseTrade.bay`: not behind the base's
 *              fence) the hauler parks ON the bay instead, the dock's crane
 *              serves it like a player ship (`ConvoyRoom.craneServe`, the
 *              room's bay dwell) and the same atomic take / release runs at
 *              the end of the crane's hold, not on arrival;
 *   leaving  — flies away and leaves.
 *
 * Freight contracting (v4 C): each convoy has a CARRIER (`chooseCarrier`): its
 * owner when the owner runs freight, else the cheapest freight faction in the
 * region, paid its cut of the cargo value (to its treasury) on delivery. The
 * hauler flies for both (`registerConvoyHauler`), so a raid costs standing
 * with each.
 *
 * NPC bases are not persisted, so neither are convoys: on start, any convoy
 * hold left by a crash is discarded (NPC value only).
 */
import { chooseCarrier } from '../../core/economy/freight.js';
import { registerConvoyHauler, forgetConvoyHauler } from './convoyCarriers.js';
import { parseOwner } from '../../shared-types/relations.js';
import { BASE_PRICES } from '../../shared-types/economy.js';
import { RoomBusSubs } from '../rooms/RoomBusSubs.js';
import { emptyHold } from '../../core/cargo/hold.js';
import { matchConvoys, type BaseTradeView, type ConvoyPlan } from '../../core/economy/convoys.js';
import type { Hold, GoodId } from '../../shared-types/goods.js';
import { SECTOR_BASE_HALF_EXTENT, SECTOR_SPACE_SCALE, SOLAR_SECTORS } from '../../shared-types/sectorBounds.js';
import type { ConvoyBay, ConvoyPayments, ConvoyRoom, CraneHaulJob, NpcBaseTrade } from './convoyRoom.js';
import { convoyDockTarget, edgeNear, pickConvoyBay, solarLanePoint } from './convoyDocking.js';

/** Speed a convoy phase is budgeted at (u/s): well under the hauler's 420 u/s
 *  cruise, so a long solar-system leg (170 km ≈ 7 min) is never cut short. */
const HAULER_BUDGET_SPEED = 200;
import type { HoldStore } from '../cargo/HoldStore.js';
import { CONVOY_HAULER_ID_PREFIX } from '../livingworld/directorBotIds.js';
import { transitRouteHops } from '../../core/bases/galaxyBases.js';
import { LINK_HOP_COST } from '../../core/bases/transitNetwork.js';
import { getSector } from '../../core/galaxy/galaxy.js';
import { regionPriceFactors, type RegionBase } from '../../core/economy/regionalPrices.js';
import { setRegionalPrices } from './regionalPrices.js';
import { serverLogEvent } from '../debug/ServerEventLog.js';
import { guarded } from '../rooms/guardedLoop.js';
import { auditEvent } from '../audit/GameplayAuditLog.js';
import type { PersistOp } from '../../core/contracts/IPersistenceSink.js';
import { gameNow, gameSetInterval, gameClearTimer, type GameTimer } from '../time/gameTime.js';
import { holdWeight } from '../../core/cargo/hold.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { priceNpcSale, settleNpcSale, type NpcSale } from './npcConvoySale.js';
import { companyRoutePrefers } from './companyRoutes.js';

/** Ops kill switch: `EQX_DISABLE_CONVOYS=1` (also off when NPC bases are). */
export function isConvoysDisabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = env['EQX_DISABLE_CONVOYS'];
  return v === '1' || v === 'true';
}

export interface ConvoyDirectorOptions {
  controlIntervalMs: number;
  planIntervalMs: number;
  /** Abstract travel time per galaxy hop. */
  hopMs: number;
  /** A phase that runs longer than this gives up (see `timeout`). */
  phaseTimeoutMs: number;
  /** A hauler's cargo capacity (weight). */
  haulerCapacity: number;
  /** Convoys in flight across the galaxy. */
  maxActive: number;
  /** Convoy haulers flying in one sector at once. */
  maxPerSector: number;
  /** Dock this far outside a base's footprint box. */
  dockMargin: number;
  /** Arrival radius at a dock / edge point. */
  arriveRadius: number;
  /** Distance from the sector centre where haulers enter and leave. */
  edgeRadius: number;
  /** v4 H2 — route length between two sectors in galaxy hops (default: ride
   *  the transit links, `transitRouteHops`). */
  routeHops?: (from: string, to: string) => number;
}

export const DEFAULT_CONVOY_OPTIONS: ConvoyDirectorOptions = {
  controlIntervalMs: 1000,
  planIntervalMs: 15_000,
  hopMs: 20_000,
  phaseTimeoutMs: 240_000,
  haulerCapacity: 400,
  maxActive: 12,
  maxPerSector: 4,
  dockMargin: 250,
  arriveRadius: 300,
  // The classic edge (not the deck-base pocket); solar-system sectors use the
  // gate-pocket lanes instead.
  edgeRadius: SECTOR_BASE_HALF_EXTENT * SECTOR_SPACE_SCALE * 0.9,
};

type Phase = 'pickup' | 'outbound' | 'transit' | 'delivery' | 'leaving';

interface Convoy {
  id: string;
  haulerId: string;
  plan: ConvoyPlan;
  /** T4b — the player who sells (exporter) or buys (importer), and the unit
   *  price agreed at planning (the board's regional quote). */
  fromPlayer?: string;
  toPlayer?: string;
  unit?: number;
  /** F5 C2 — between two NPC factions: the buyer pays the seller on delivery. */
  sale?: NpcSale;
  fromSector: string;
  toSector: string;
  from: ConvoyEnd;
  to: ConvoyEnd;
  /** 3h — the crane job asked for at the current base (one per visit). */
  crane?: CraneHaulJob | undefined;
  /** v4 C — the faction that owns the cargo, and the one carrying it (and
   *  its cut of the cargo value, 0 when the owner carries its own). */
  ownerFaction: string;
  carrier: string;
  cut: number;
  phase: Phase;
  /** The sector the hauler is currently in (null while in transit). */
  inSector: string | null;
  phaseAtMs: number;
  /** How long this phase may run: the fixed timeout plus its leg's length at
   *  HAULER_BUDGET_SPEED (Phase 4: legs across a solar-system sector are long
   *  on purpose, so a convoy is out in open space long enough to intercept). */
  phaseBudgetMs: number;
  transitUntilMs: number;
  target: { x: number; y: number };
}

/** One end of a convoy: the base it trades with. */
interface ConvoyEnd { owner: string; uid: string; box: NpcBaseTrade['box']; bay?: ConvoyBay }

export class ConvoyDirector {
  /** v4 H2 — route length in hops (rides the transit links by default). */
  private readonly routeHops = (from: string, to: string): number => (this.opts.routeHops ?? transitRouteHops)(from, to);
  private readonly convoys = new Map<string, Convoy>();
  private timer: GameTimer | null = null;
  private lastPlanMs = -Infinity;
  private seq = 0;
  private readonly busSubs = new RoomBusSubs((bus) => {
    const fn = (e: { type: 'ENTITY_DESTROYED'; entityId: string }): void => {
      if (e.entityId.startsWith(CONVOY_HAULER_ID_PREFIX)) this.onDestroyed(e.entityId);
    };
    bus.on('ENTITY_DESTROYED', fn);
    return () => { bus.off('ENTITY_DESTROYED', fn); };
  });

  constructor(
    private readonly rooms: ReadonlyMap<string, ConvoyRoom>,
    private readonly holds: HoldStore,
    private readonly opts: ConvoyDirectorOptions = DEFAULT_CONVOY_OPTIONS,
    private readonly now: () => number = gameNow,
    /** T4b — without it, player Freight Dock orders are ignored. */
    private readonly pay: ConvoyPayments | null = null,
  ) {}

  /** Discard convoy holds a crash left behind, subscribe, start the loop. */
  start(): void {
    for (const r of this.holds.ofType('hauler')) {
      if (r.holderUid.startsWith(CONVOY_HAULER_ID_PREFIX)) this.holds.delete(r.holderUid);
    }
    this.busSubs.start(this.rooms);
    this.timer = gameSetInterval(guarded('convoy-director', () => this.tick()), this.opts.controlIntervalMs);
  }

  stop(): void {
    if (this.timer !== null) gameClearTimer(this.timer);
    this.timer = null;
    this.busSubs.stop();
  }

  /** The sector room list changed under `sectorKey`: move the bus
   *  subscription onto the room there, or drop it when the room left (a
   *  cold sector), so a disposed room is not held alive (cold-sectors C9). */
  roomChanged(sectorKey: string): void {
    const room = this.rooms.get(sectorKey);
    if (room) this.busSubs.add(sectorKey, room); else this.busSubs.remove(sectorKey);
  }

  /** Diagnostics (`GET /dev/convoys`): every convoy with its hauler's live
   *  pose and its current target. */
  debugView(): Array<Record<string, unknown>> {
    const now = this.now();
    return [...this.convoys.values()].map((c) => {
      const room = c.inSector !== null ? this.rooms.get(c.inSector) : undefined;
      const pose = room?.getBotPose(c.haulerId) ?? null;
      return {
        haulerId: c.haulerId, phase: c.phase, inSector: c.inSector, from: c.plan.from, to: c.plan.to,
        good: c.plan.good, qty: c.plan.qty, phaseAgeMs: now - c.phaseAtMs,
        pose: pose ? { x: Math.round(pose.x), y: Math.round(pose.y) } : null,
        target: { x: Math.round(c.target.x), y: Math.round(c.target.y) },
        dist: pose ? Math.round(Math.hypot(pose.x - c.target.x, pose.y - c.target.y)) : null,
        fromBay: c.from.bay ?? null, toBay: c.to.bay ?? null, crane: c.crane?.cargo ?? null,
      };
    });
  }

  /** Convoys in flight (tests / diagnostics; F6 R4 the raid move: who owns and carries it, where it is bound and when it arrives). */
  active(): ReadonlyArray<{ id: string; haulerId: string; phase: Phase; from: string; to: string; good: GoodId; qty: number; inSector: string | null; owner: string; carrier: string; toSector: string; arriveAtMs: number }> {
    return [...this.convoys.values()].map((c) => ({
      id: c.id, haulerId: c.haulerId, phase: c.phase, from: c.plan.from, to: c.plan.to, good: c.plan.good, qty: c.plan.qty, inSector: c.inSector, owner: c.ownerFaction, carrier: c.carrier, toSector: c.toSector, arriveAtMs: c.transitUntilMs,
    }));
  }

  /** One control step: advance every convoy, re-plan on cadence. */
  tick(): void {
    const now = this.now();
    for (const c of [...this.convoys.values()]) this.advance(c, now);
    if (now - this.lastPlanMs >= this.opts.planIntervalMs) {
      this.lastPlanMs = now;
      this.plan(now);
    }
  }

  private plan(now: number): void {
    const views = this.collect();
    // T3 — the regional price factors follow the same stock and rates.
    const regional: RegionBase[] = [];
    for (const v of views) {
      if (this.bases.get(v.key)?.base.player) continue; // NPC supply only
      const region = getSector(v.sectorKey)?.region;
      if (region !== undefined) regional.push({ region, stock: v.stock, uses: v.uses });
    }
    setRegionalPrices(regionPriceFactors(regional));
    if (this.convoys.size >= this.opts.maxActive) return;
    const plans = this.match(views);
    for (const p of plans) {
      const from = this.bases.get(p.from)!, to = this.bases.get(p.to)!;
      const priced = this.price(p, from, to);
      if (priced === null) continue;
      this.launch(priced.plan, from.sectorKey, from.base, to.sectorKey, to.base, now, priced);
    }
  }

  /** Every room's NPC bases as planning views (last pass kept in `bases`). */
  private readonly bases = new Map<string, { sectorKey: string; base: NpcBaseTrade }>();

  /** F5 C3 — the last planning pass's look at every base (the route move). */
  views(): readonly BaseTradeView[] { return this.seen; }
  private seen: BaseTradeView[] = [];

  private collect(): BaseTradeView[] {
    this.bases.clear();
    const views: BaseTradeView[] = this.seen = [];
    for (const [sectorKey, room] of this.rooms) {
      for (const b of room.npcBaseTrade()) {
        if (b.player && this.pay === null) continue;
        const key = `${sectorKey}|${b.owner}`;
        views.push({ key, sectorKey, ...b.view });
        this.bases.set(key, { sectorKey, base: b });
      }
    }
    return views;
  }

  private match(raw: readonly BaseTradeView[]): ConvoyPlan[] {
    // Goods promised to convoys that haven't loaded yet aren't spare.
    const promised = new Map<string, number>();
    for (const c of this.convoys.values()) {
      if (c.phase !== 'pickup') continue;
      const k = `${c.plan.from}|${c.plan.good}`;
      promised.set(k, (promised.get(k) ?? 0) + c.plan.qty);
    }
    const views = raw.map((v) => {
      const stock = { ...v.stock };
      for (const g of Object.keys(stock) as GoodId[]) {
        const p = promised.get(`${v.key}|${g}`);
        if (p !== undefined) stock[g] = Math.max(0, (stock[g] ?? 0) - p);
      }
      return { ...v, stock };
    });
    const inFlight = new Set<string>();
    for (const c of this.convoys.values()) inFlight.add(`${c.plan.to}|${c.plan.good}`);
    return matchConvoys(views, {
      haulerCapacity: this.opts.haulerCapacity,
      maxConvoys: this.opts.maxActive - this.convoys.size,
      hops: this.routeHops,
      inFlight,
      // Players trade with NPC bases, never with each other.
      allowPair: (a, b) => !(this.bases.get(a)?.base.player && this.bases.get(b)?.base.player),
      prefer: companyRoutePrefers,
    });
  }

  /** T4b — a player order is priced (and clamped to credits and volume) at
   *  planning; NPC-to-NPC convoys pass unchanged. Null = skip it. */
  private price(
    p: ConvoyPlan,
    from: { sectorKey: string; base: NpcBaseTrade },
    to: { sectorKey: string; base: NpcBaseTrade },
  ): { plan: ConvoyPlan; fromPlayer?: string; toPlayer?: string; unit?: number; sale?: NpcSale } | null {
    if (!from.base.player && !to.base.player) return priceNpcSale(p, { sectorKey: from.sectorKey, owner: from.base.owner }, { sectorKey: to.sectorKey, owner: to.base.owner }, this.pay);
    const sink = this.pay?.sink() ?? null;
    if (sink === null || this.pay === null) return null;
    if (to.base.player) {
      const pid = to.base.owner;
      const q = sink.dockQuote(pid, to.sectorKey, p.good);
      if (q === null || q.buy <= 0) return null;
      const n = Math.min(p.qty, Math.floor(this.pay.wallet.balance(pid) / q.buy), Math.floor(sink.volumeLeft(pid) / q.buy));
      return n > 0 ? { plan: { ...p, qty: n }, toPlayer: pid, unit: q.buy } : null;
    }
    const pid = from.base.owner;
    const q = sink.dockQuote(pid, from.sectorKey, p.good);
    if (q === null || q.sell <= 0) return null;
    const n = Math.min(p.qty, Math.floor(sink.volumeLeft(pid) / q.sell));
    return n > 0 ? { plan: { ...p, qty: n }, fromPlayer: pid, unit: q.sell } : null;
  }

  private inSectorCount(sectorKey: string): number {
    let n = 0;
    for (const c of this.convoys.values()) if (c.inSector === sectorKey) n++;
    return n;
  }

  /** Spawn a hauler at the edge facing away from `box`. Null when it can't. */
  private enter(sectorKey: string, otherSector: string, haulerId: string, box: NpcBaseTrade['box']): { x: number; y: number } | null {
    const room = this.rooms.get(sectorKey);
    if (!room || !room.hasFreeSlot() || this.inSectorCount(sectorKey) >= this.opts.maxPerSector) return null;
    const edge = this.lanePoint(sectorKey, otherSector, box);
    const at = room.clearPointNear(edge.x, edge.y);
    return room.spawnLivingWorldBot({ botId: haulerId, kind: 'trader-hauler', x: at.x, y: at.y }) ? at : null;
  }

  /**
   * Where a hauler enters or leaves `sectorKey` on its way to / from
   * `otherSector`. Solar-system sectors: the rim of the gate pocket facing
   * that way (toward the base), so convoys fly the open space between the
   * gate and the base: long, on a real lane, interceptable (user,
   * 2026-11-07). Otherwise: today's edge point away from the base.
   */
  private lanePoint(sectorKey: string, otherSector: string, box: NpcBaseTrade['box']): { x: number; y: number } {
    return (SOLAR_SECTORS ? solarLanePoint(sectorKey, otherSector, box) : null)
      ?? edgeNear(box, this.opts.edgeRadius, this.opts.dockMargin + 300);
  }

  private launch(
    plan: ConvoyPlan, fromSector: string, from: NpcBaseTrade, toSector: string, to: NpcBaseTrade, now: number,
    priced: { fromPlayer?: string; toPlayer?: string; unit?: number; sale?: NpcSale } = {},
  ): void {
    const id = `${now.toString(36)}${(this.seq++).toString(36)}`;
    const haulerId = `${CONVOY_HAULER_ID_PREFIX}${id}`;
    const at = this.enter(fromSector, toSector, haulerId, from.box);
    if (at === null) return;
    const ownerFaction = parseOwner(from.owner).faction;
    const { carrier, cut } = chooseCarrier(ownerFaction, getSector(fromSector)?.region ?? null);
    registerConvoyHauler(haulerId, { owner: ownerFaction, carrier });
    // D7: each end's least-claimed bay (a Freight Terminal spreads its haulers).
    const fromBay = pickConvoyBay(from, this.convoys.values());
    const toBay = pickConvoyBay(to, this.convoys.values());
    const c: Convoy = {
      id, haulerId, plan, fromSector, toSector, ownerFaction, carrier, cut,
      from: { owner: from.owner, uid: from.networkUid, box: from.box, ...(fromBay ? { bay: fromBay } : {}) },
      to: { owner: to.owner, uid: to.networkUid, box: to.box, ...(toBay ? { bay: toBay } : {}) },
      ...(priced.fromPlayer !== undefined ? { fromPlayer: priced.fromPlayer } : {}),
      ...(priced.toPlayer !== undefined ? { toPlayer: priced.toPlayer } : {}),
      ...(priced.unit !== undefined ? { unit: priced.unit } : {}),
      ...(priced.sale !== undefined ? { sale: priced.sale } : {}),
      phase: 'pickup', inSector: fromSector, phaseAtMs: now, phaseBudgetMs: 0, transitUntilMs: 0,
      target: { x: 0, y: 0 },
    };
    c.target = convoyDockTarget(c.from, this.opts.dockMargin, at.x, at.y);
    c.phaseBudgetMs = this.legBudget(at.x, at.y, c.target);
    this.convoys.set(id, c);
    serverLogEvent('convoy_launch', { haulerId, from: plan.from, to: plan.to, good: plan.good, qty: plan.qty, carrier, cut });
  }

  /** Set the phase; `from` (where the hauler is) sizes the phase budget to
   *  the leg toward the target already set. */
  private setPhase(c: Convoy, phase: Phase, now: number, from?: { x: number; y: number }): void {
    c.phase = phase;
    c.phaseAtMs = now;
    c.phaseBudgetMs = from ? this.legBudget(from.x, from.y, c.target) : this.opts.phaseTimeoutMs;
  }

  private legBudget(x: number, y: number, target: { x: number; y: number }): number {
    return this.opts.phaseTimeoutMs + (Math.hypot(target.x - x, target.y - y) / HAULER_BUDGET_SPEED) * 1000;
  }

  private advance(c: Convoy, now: number): void {
    if (c.phase === 'transit') {
      if (now < c.transitUntilMs) return;
      const at = this.enter(c.toSector, c.fromSector, c.haulerId, c.to.box);
      if (at === null) { c.transitUntilMs = now + 5_000; return; } // sector busy: wait
      c.inSector = c.toSector;
      c.target = convoyDockTarget(c.to, this.opts.dockMargin, at.x, at.y);
      this.setPhase(c, 'delivery', now, at);
      return;
    }
    const room = c.inSector !== null ? this.rooms.get(c.inSector) : undefined;
    if (!room) { if (now - c.phaseAtMs >= c.phaseBudgetMs) this.finish(c, false); return; } // C10a: mid-rebuild, wait
    const pose = room.getBotPose(c.haulerId);
    if (pose === null) return; // destroyed — the bus handler finishes it
    // Empty-sectors S5: a sleeping sector does not fly its haulers. Each leg
    // takes the hauler's flying time from where it stands, then the same
    // atomic trade runs (no crane: the crane needs the room's tick).
    if (room.isSectorAsleep?.() === true) {
      if (c.crane !== undefined) { room.craneCancel?.(c.haulerId); c.crane = undefined; }
      const flyMs = (Math.hypot(c.target.x - pose.x, c.target.y - pose.y) / getShipKind('trader-hauler').maxSpeed) * 1000;
      if (now - c.phaseAtMs >= flyMs) this.dock(c, room, now, c.target, true);
      return;
    }
    const arrived = Math.hypot(pose.x - c.target.x, pose.y - c.target.y) <= this.opts.arriveRadius;
    const timedOut = now - c.phaseAtMs >= c.phaseBudgetMs;
    if (!arrived && !timedOut) {
      room.setBotMoveTarget(c.haulerId, c.target.x, c.target.y);
      return;
    }
    // 3h — at a reachable bay the dock's crane serves the hauler; the trade
    // runs at the end of its hold (`atHoldEnd` → `dock`). Timed out, or
    // the dock can't serve: cancel and trade atomically, as before.
    if (arrived && !timedOut && this.craneServes(c, room, now)) {
      room.setBotMoveTarget(c.haulerId, c.target.x, c.target.y);
      return;
    }
    if (c.crane !== undefined) { room.craneCancel?.(c.haulerId); c.crane = undefined; }
    this.dock(c, room, now, pose, arrived);
  }

  /** 3h — ask the bay's crane to serve this visit; true while it does. */
  private craneServes(c: Convoy, room: ConvoyRoom, now: number): boolean {
    const end = c.phase === 'pickup' ? c.from : c.phase === 'delivery' ? c.to : null;
    if (end?.bay === undefined || room.craneServe === undefined) return false;
    if (c.crane === undefined) {
      // On the bay: the crane gets its own `phaseTimeoutMs` from now. A leg
      // that ran long (a hauler waits, frozen, in a sector with no pilot)
      // must not time out mid-hold and cut the crane off.
      c.phaseBudgetMs = Math.max(c.phaseBudgetMs, now - c.phaseAtMs + this.opts.phaseTimeoutMs);
      let weight: number;
      if (c.phase === 'pickup') {
        const want = emptyHold();
        want.goods[c.plan.good] = c.plan.qty;
        weight = Math.min(holdWeight(want), this.opts.haulerCapacity);
      } else {
        const h = this.holds.get(c.haulerId)?.hold;
        weight = h ? holdWeight(h) : 0;
      }
      const phase = c.phase;
      c.crane = {
        dockId: end.bay.dockId, owner: end.owner, cargo: phase === 'pickup' ? 'load' : 'unload', weight,
        atHoldEnd: () => {
          // Still this convoy, on the same visit (not raided, not timed out).
          if (this.convoys.get(c.id) !== c || c.phase !== phase) return;
          const pose = room.getBotPose(c.haulerId);
          if (pose === null) return;
          c.crane = undefined;
          this.dock(c, room, this.now(), pose, true);
        },
      };
    }
    return room.craneServe(c.haulerId, c.crane) === 'serving';
  }

  /** At the base (or out of time): the phase's trade, then the next leg. */
  private dock(c: Convoy, room: ConvoyRoom, now: number, pose: { x: number; y: number }, arrived: boolean): void {
    switch (c.phase) {
      case 'pickup': {
        if (!arrived) { this.leave(c, room); return; } // never reached the base
        const want = emptyHold();
        want.goods[c.plan.good] = c.plan.qty;
        let paid = 0;
        const res = room.tradeTransfer(c.from.owner, c.from.uid, {
          take: { want, intoUid: c.haulerId, intoOwner: null },
          // T4b — a player export is paid for exactly what was taken, atomically.
          ...(c.fromPlayer !== undefined && c.unit !== undefined && this.pay !== null ? {
            extraOpsFor: (taken: Hold) => {
              paid = Math.floor((taken.goods[c.plan.good] ?? 0) * c.unit!);
              const op = paid > 0 ? this.pay!.wallet.creditDeferred(c.fromPlayer!, paid, 'freight_export') : null;
              return op ? [op] : [];
            },
          } : {}),
        });
        const got = res?.taken.goods[c.plan.good] ?? 0;
        if (c.fromPlayer !== undefined && got > 0) this.settlePlayer(c.fromPlayer, c.plan.good, got, 'export', paid);
        if (got <= 0) { this.holds.delete(c.haulerId); this.depart(c, now, pose); return; } // nothing to carry
        serverLogEvent('convoy_loaded', { haulerId: c.haulerId, good: c.plan.good, qty: got });
        if (c.toSector === c.fromSector) {
          c.target = convoyDockTarget(c.to, this.opts.dockMargin, pose.x, pose.y);
          this.setPhase(c, 'delivery', now, pose);
        } else {
          c.target = this.lanePoint(c.fromSector, c.toSector, c.from.box);
          this.setPhase(c, 'outbound', now, pose);
        }
        return;
      }
      case 'outbound': {
        room.despawnLivingWorldBot(c.haulerId);
        c.inSector = null;
        c.transitUntilMs = now + Math.max(LINK_HOP_COST, this.routeHops(c.fromSector, c.toSector)) * this.opts.hopMs;
        this.setPhase(c, 'transit', now);
        return;
      }
      case 'delivery': {
        let extraOps: PersistOp[] = [];
        let cost = 0;
        const carried = this.holds.get(c.haulerId)?.hold.goods[c.plan.good] ?? 0;
        if (c.toPlayer !== undefined && c.unit !== undefined && this.pay !== null) {
          // T4b — the importing player pays on delivery, atomically; if they
          // can no longer pay, the hauler leaves with the goods.
          cost = Math.ceil(carried * c.unit);
          const op = cost > 0 ? this.pay.wallet.debitDeferred(c.toPlayer, cost, 'freight_import') : null;
          if (cost > 0 && op === null) {
            serverLogEvent('convoy_unpaid', { haulerId: c.haulerId, to: c.plan.to });
            this.depart(c, now, pose);
            return;
          }
          if (op) extraOps = [op];
        }
        const sale = c.sale ? settleNpcSale(c.sale, carried, c.plan.good, { id: c.carrier, cut: c.cut }, this.pay?.sink() ?? null) : null;
        if (sale === 'unpaid') { serverLogEvent('convoy_unpaid', { haulerId: c.haulerId, to: c.plan.to }); this.depart(c, now, pose); return; }
        if (sale) extraOps = sale.ops;
        const res = room.tradeTransfer(c.to.owner, c.to.uid, { release: [c.haulerId], extraOps });
        if (res !== null && c.toPlayer !== undefined && carried > 0) this.settlePlayer(c.toPlayer, c.plan.good, carried, 'import', cost);
        // v4 C — a contracted carrier is paid its cut of the cargo's value.
        if (res !== null && c.cut > 0 && carried > 0 && !sale) {
          const fee = Math.round(carried * BASE_PRICES[c.plan.good] * c.cut);
          if (fee > 0) this.pay?.sink()?.creditFaction?.(c.carrier, fee);
        }
        if (res === null) {
          // The importer is gone: the cargo drops where the hauler is.
          if (sale) sale.undo();
          const h = this.holds.get(c.haulerId)?.hold;
          if (h) room.tradeDropAt(h, pose.x, pose.y);
          this.holds.delete(c.haulerId);
        } else if (res.overflow.goods && Object.keys(res.overflow.goods).length > 0) {
          room.tradeDropAt(res.overflow, c.target.x, c.target.y);
        }
        serverLogEvent('convoy_delivered', { haulerId: c.haulerId, to: c.plan.to, good: c.plan.good, timedOut: !arrived, ...(sale && res !== null ? { paid: sale.cost } : {}) });
        this.depart(c, now, pose);
        return;
      }
      case 'leaving':
        this.leave(c, room);
        return;
    }
  }

  /** T4b — a player fill moves the galaxy market + volume and is audited. */
  private settlePlayer(playerId: string, good: GoodId, qty: number, dir: 'import' | 'export', credits: number): void {
    this.pay?.sink()?.recordDockFill(playerId, good, qty, dir === 'import' ? 'buy' : 'sell', credits);
    auditEvent({ event: 'freight_order_filled', playerId, good, qty, dir, credits });
  }

  /** Head for the edge, away from the base it's at. */
  private depart(c: Convoy, now: number, from: { x: number; y: number }): void {
    const atPickup = c.phase === 'pickup';
    const box = atPickup ? c.from.box : c.to.box;
    c.target = atPickup ? this.lanePoint(c.fromSector, c.toSector, box) : this.lanePoint(c.toSector, c.fromSector, box);
    this.setPhase(c, 'leaving', now, from);
  }

  private leave(c: Convoy, room: ConvoyRoom): void {
    room.despawnLivingWorldBot(c.haulerId);
    this.finish(c, true);
  }

  private finish(c: Convoy, clean: boolean): void {
    // A hauler leaving with cargo still aboard (it never unloaded): NPC value
    // only — discard it rather than leak a hold row.
    if (clean && this.holds.get(c.haulerId) !== undefined) this.holds.delete(c.haulerId);
    forgetConvoyHauler(c.haulerId);
    this.convoys.delete(c.id);
  }

  private onDestroyed(haulerId: string): void {
    for (const c of this.convoys.values()) {
      if (c.haulerId !== haulerId) continue;
      // The room's kill path already spilled the hold where it died.
      serverLogEvent('convoy_raided', { haulerId, from: c.plan.from, to: c.plan.to, good: c.plan.good });
      forgetConvoyHauler(haulerId);
      this.convoys.delete(c.id);
      return;
    }
  }
}
