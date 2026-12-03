/**
 * Cold sectors C10a — the room calls a convoy makes, answered for a sector
 * whose room is unloaded. Only a player keeps a sector loaded (owner,
 * 2026-11-29), so a convoy to, from or through an unloaded sector runs on
 * this stand-in through the director's usual room lookup: its hauler is a
 * parked record (`coldBotPark`), each leg takes its flying time (the sleeping
 * path, `isSectorAsleep`), and the dock trade is the same one-group trade
 * function the live room runs (`tradeTransferOver`), over the base's saved
 * stock (the HoldStore rows) and the network recorded at unload.
 *
 * It is built from the sector's `ColdSectorSummary` record and retired the
 * moment a rebuild of that sector starts (`sectorBuildStarting`): from then
 * the new room owns the rows.
 */
import { randomUUID } from 'node:crypto';
import { Bus } from '../../core/events/Bus.js';
import { cloneHold, emptyHold, holdBestTier, isHoldEmpty, transferInto } from '../../core/cargo/hold.js';
import { ELITE_BOUNTY_CREDITS } from '../../shared-types/contracts.js';
import { ELITE_HEALTH_MUL } from '../../shared-types/elites.js';
import type { Hold } from '../../shared-types/goods.js';
import { getShipKind, type ShipKindId } from '../../shared-types/shipKinds.js';
import { podComponentIndex } from '../../shared-types/shipKinds/cargoPod.js';
import { LOOT_POD_TTL_MS } from '../cargo/LootSubsystem.js';
import { holdCapacityOf } from '../cargo/storageHolds.js';
import { isFreeTeleporterKind, isTeleporterKind } from '../../shared-types/teleport.js';
import type { HoldRecord, HoldStore } from '../cargo/HoldStore.js';
import {
  applyStoragePayload, padRowUid, storagePayload, tradeSnapshotOf, tradeTransferOver,
  type ColdPadEnd, type ColdTradeRecord, type TradeNetworkSnapshot, type TradeTransferResult, type TradeTransferSpec,
} from '../cargo/tradeNetwork.js';
import { npcBaseTrade } from '../economy/npcBaseTrade.js';
import type { ConvoyRoom, NpcBaseTrade } from '../economy/convoyRoom.js';
import type { TradeRoom } from '../economy/TradeDirector.js';
import type { BotCarry } from '../livingworld/botTypes.js';
import type { SpecialsRoom } from '../livingworld/LivingWorldRoom.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import { gameClearTimer, gameNow, gameSetTimeout, type GameTimer } from '../time/gameTime.js';

const GAME_TIMERS: ColdTimers = { set: gameSetTimeout, clear: (t) => gameClearTimer(t as GameTimer) };
import { parkBot, parkedBot, parkedBots, takeParkedBot } from './coldBotPark.js';
import { coldLiveCounts } from './coldLiveCounts.js';
import type { SectorLiveCounts } from '../livingworld/LivingWorldRoom.js';
import { ColdFights, type ColdTimers } from './coldSectorFights.js';
import { getDroneMaxHealth } from './droneKindHelpers.js';
import { roomKeysOf } from './SectorRoomList.js';

/** A parked ship's paced leg (C10b): where to, when its pose was last moved
 *  and its speed (a fraction of top speed). A patrol leg also carries its
 *  route (packed x, y) and the waypoint `idx` it is flying to. */
interface ColdLeg { x: number; y: number; at: number; speed: number; route?: readonly number[]; idx: number }

/** Most waypoints one pose read flies past (a long time away laps a route). */
const COLD_ROUTE_STEPS_MAX = 64;

export class ColdSectorRoom implements ConvoyRoom, TradeRoom, SpecialsRoom {
  private readonly byUid = new Map<string, StructureRecord>();
  /** D4 — the cargo pads' ends, by uid. */
  private readonly padEnds = new Map<string, ColdPadEnd>();
  /** C10b — a parked ship's move order: where to, when its pose was last
   *  moved, and its speed (a fraction of top speed; S4b a fleet Move's). */
  private readonly legs = new Map<string, ColdLeg>();
  /** C10c-2 — this sector's own bus: a dice kill says `ENTITY_DESTROYED` here,
   *  once, to the directors subscribed to this stand-in. */
  private readonly bus = new Bus();
  /** D2 — a settle is queued for the end of the current task. */
  private settleQueued = false;
  /** D3 — this sector's dice fights, played out on game time. */
  private readonly fights: ColdFights;

  constructor(
    readonly sectorKey: string,
    private readonly trade: ColdTradeRecord,
    private readonly holds: HoldStore,
    private readonly now: () => number = gameNow,
    timers: ColdTimers = GAME_TIMERS,
    /** Lazy sectors S4 — a parked player hull died in the dice: its roster row goes. */
    hullLost: (shipInstanceId: string) => void = () => {},
    /** F4 M5 — structures per owner (the unload note), for the control meter. */
    private readonly owners: ReadonlyMap<string, number> = new Map(),
  ) {
    this.fights = new ColdFights(sectorKey, this.bus, holds, now, timers, hullLost);
    for (const r of trade.structures) if (r.uid !== undefined) this.byUid.set(r.uid, r);
    // Lazy sectors S4 — what was parked as the room went (a logged-off
    // player's hull among robots) fights now, as it would have stayed loaded.
    this.settleSoon();
  }

  eventBus(): Bus { return this.bus; }
  /** F4 M5 — the control meter's counts: none (the meter holds) unless a
   *  power's capital fleet is parked here (`coldLiveCounts`). */
  liveCounts(): SectorLiveCounts { return coldLiveCounts(parkedBots(this.sectorKey), this.owners); }
  hasFreeSlot(): boolean { return true; }
  isSectorAsleep(): boolean { return true; }
  clearPointNear(x: number, y: number): { x: number; y: number } { return { x, y }; }
  /** No player is there to defend or tell; NPC fights are dice (`settleColdFights`). */
  tradeBaseUnderAttack(): boolean { return false; }
  tradeNotify(): void { /* the player is elsewhere; their own room tells them */ }

  /** C10b — a move order for a parked ship: from now its pose closes on
   *  (x, y) at its kind's top speed (read in `getBotPose`), so a trade
   *  hauler reaches its dock in its flying time. The convoy director's
   *  sleeping path never orders a move: it paces the leg itself. */
  setBotMoveTarget(botId: string, x: number, y: number): void {
    if (parkedBot(this.sectorKey, botId) === undefined) return;
    this.getBotPose(botId);
    const leg = this.legs.get(botId);
    if (leg !== undefined && leg.x === x && leg.y === y) return;
    this.legs.set(botId, { x, y, at: this.now(), speed: 1, idx: 0 });
  }

  /** C10c — an AI hop's arrival lands here too: the ship keeps the hull it
   *  flew in with, parked until a player brings the room back. C10c-2: if it
   *  meets ships its side attacks on sight, the dice settle the fight (D2: from
   *  the end of this task, `settleSoon`; D3: over the fight's own time). */
  spawnLivingWorldBot(spec: {
    botId: string; kind: ShipKindId; x: number; y: number; vx?: number; vy?: number; health?: number; factionId?: string;
  }): boolean {
    const carry: BotCarry = {
      kind: spec.kind, health: spec.health ?? getDroneMaxHealth(spec.kind) ?? 40,
      x: spec.x, y: spec.y, vx: spec.vx ?? 0, vy: spec.vy ?? 0, angle: 0, angvel: 0,
    };
    // D1 — a flagship fleet's side rides on the record (`unparkBots` attributes it).
    parkBot(this.sectorKey, { botId: spec.botId, carry, ...(spec.factionId !== undefined ? { factionId: spec.factionId } : {}) });
    this.settleSoon();
    return true;
  }

  /** The sector's rebuild started (`ColdSectorSummary.retire`): no more dice here. */
  retire(): void {
    // S4b — every leg is flown up to now first: the rebuilt room takes the
    // pose from the park, so a ship is where its time away put it.
    for (const id of this.legs.keys()) this.getBotPose(id);
    this.fights.retire();
  }

  /** D2 — settle once the director's own spawn has finished (all in one
   *  task): a world-event boss or a flagship is tagged (`markElite`) and its
   *  escorts are parked before the first shot, so the whole group fights as
   *  one, as it arrives in a loaded room. */
  private settleSoon(): void {
    if (this.settleQueued) return;
    this.settleQueued = true;
    queueMicrotask(() => {
      this.settleQueued = false;
      this.adoptMoveOrders();
      this.fights.poke();
    });
  }

  /** Lazy sectors S4b — a hull parked with a running fleet Move (`moveTo`)
   *  flies it on as a leg, at that order's speed; one on Patrol (`patrol`)
   *  loops its route from the waypoint it was flying to. The room parks its
   *  ships after it made this stand-in, so this runs in the first settle. */
  private adoptMoveOrders(): void {
    for (const b of parkedBots(this.sectorKey)) {
      if (this.legs.has(b.botId)) continue;
      const m = b.moveTo, p = b.patrol;
      if (m !== undefined) this.legs.set(b.botId, { x: m.x, y: m.y, at: this.now(), speed: m.speed, idx: 0 });
      else if (p !== undefined && p.route.length >= 4) {
        const i = p.idx % (p.route.length / 2);
        this.legs.set(b.botId, { x: p.route[i * 2]!, y: p.route[i * 2 + 1]!, at: this.now(), speed: 1, route: p.route, idx: i });
      }
    }
  }

  despawnLivingWorldBot(botId: string): BotCarry | null {
    this.legs.delete(botId);
    return takeParkedBot(this.sectorKey, botId)?.carry ?? null;
  }

  /** D1 — a flagship's wander course: the same paced leg as a move order. */
  setBotFlockLeaderCourse(botId: string, x: number, y: number): void {
    this.setBotMoveTarget(botId, x, y);
  }

  /** D1 — a fleet's in-sector warp: the ship is at its drop point at once
   *  (its spool and run are seconds against a fleet's minutes of dwell). */
  warpBot(botId: string, x: number, y: number): boolean {
    const c = parkedBot(this.sectorKey, botId)?.carry;
    if (c === undefined) return false;
    this.legs.delete(botId);
    c.angle = Math.atan2(y - c.y, x - c.x);
    c.x = x; c.y = y; c.vx = 0; c.vy = 0;
    return true;
  }

  /** D1 — an elite, a world-event boss or a flagship: the tag rides on the
   *  parked record (`unparkBots` puts it back on the ship) and the hull fills
   *  to the boosted max, as `SectorRoom.markElite` does. */
  markElite(botId: string, name: string, healthMul = ELITE_HEALTH_MUL, bounty = ELITE_BOUNTY_CREDITS): boolean {
    const p = parkedBot(this.sectorKey, botId);
    if (p === undefined) return false;
    const maxHealth = (getDroneMaxHealth(p.carry.kind) ?? 40) * healthMul;
    p.elite = { name, maxHealth, bounty };
    p.carry.health = maxHealth;
    return true;
  }

  /** D1 — a world event's reward: a loot pod row, as a trade drop. */
  dropEventLoot(hold: Hold, x: number, y: number): void {
    this.tradeDropAt(hold, x, y);
  }

  /** D1 — no player is here to read a notice; the live rooms show it. */
  broadcastWorldNotice(): void { /* nobody here */ }

  getBotPose(botId: string): { x: number; y: number; angle: number } | null {
    const c = parkedBot(this.sectorKey, botId)?.carry;
    if (c === undefined) return null;
    const leg = this.legs.get(botId);
    if (leg !== undefined) {
      const now = this.now();
      let left = (getShipKind(c.kind).maxSpeed * leg.speed * Math.max(0, now - leg.at)) / 1000;
      // A patrol leg flies on round its route with the time left at each
      // waypoint (capped, so a route of one repeated point cannot spin).
      for (let n = 0; n < COLD_ROUTE_STEPS_MAX; n++) {
        const dx = leg.x - c.x;
        const dy = leg.y - c.y;
        const d = Math.hypot(dx, dy);
        const step = Math.min(d, left);
        if (d > 0) { c.x += (dx / d) * step; c.y += (dy / d) * step; c.angle = Math.atan2(dy, dx); }
        left -= step;
        const r = leg.route;
        if (r === undefined || left <= 0) break;
        leg.idx = (leg.idx + 1) % (r.length / 2);
        leg.x = r[leg.idx * 2]!; leg.y = r[leg.idx * 2 + 1]!;
      }
      leg.at = now;
    }
    return { x: c.x, y: c.y, angle: c.angle };
  }

  /** The bases as the convoy director plans with them, stock read from the rows. */
  npcBaseTrade(): NpcBaseTrade[] {
    return npcBaseTrade({ all: () => this.trade.structures.values() }, this);
  }

  tradeSnapshot(ownerId: string, networkUid: string): TradeNetworkSnapshot | null {
    const net = this.network(ownerId, networkUid);
    return net === null ? null : tradeSnapshotOf(net);
  }

  tradeTransfer(ownerId: string, networkUid: string, spec: TradeTransferSpec): TradeTransferResult | null {
    const net = this.network(ownerId, networkUid);
    if (net === null) return null;
    return tradeTransferOver(net, ownerId, spec, {
      holdStore: this.holds, sectorKey: this.sectorKey, persist: true,
      rowOf: (rec) => this.storageRow(rec),
    });
  }

  /** D4 — a cargo pad here, as its partner's jump sees it; null when `uid`
   *  is no cargo pad recorded at unload. */
  coldPad(uid: string): ColdPadEnd | null {
    const known = this.padEnds.get(uid);
    if (known !== undefined) return known;
    const pad = this.byUid.get(uid);
    if (pad === undefined || !isTeleporterKind(pad.kind) || isFreeTeleporterKind(pad.kind)) return null;
    const end: ColdPadEnd = { rec: pad, arrive: (incoming) => this.padArrive(pad, uid, incoming) };
    this.padEnds.set(uid, end); // read on every rule check (`link`): built once
    return end;
  }

  /** D4 — a jump lands `incoming` on the pad: it unloads at once into the
   *  pad's storage (as the live pad's arrival pulse does, `padUnload`), what
   *  does not fit waits on the pad, and the pad's old load goes back. */
  private padArrive(pad: StructureRecord, uid: string, incoming: Hold | undefined): ReturnType<ColdPadEnd['arrive']> {
    const rowUid = padRowUid(uid);
    const row = this.holds.get(rowUid);
    const left = incoming === undefined ? emptyHold() : cloneHold(incoming);
    const puts: HoldRecord[] = [];
    const deletes: string[] = [];
    for (const m of this.trade.nets.get(uid) ?? []) {
      if (isHoldEmpty(left)) break;
      const rec = this.fresh(m);
      if (rec === null || rec.owner !== pad.owner) continue;
      if (isHoldEmpty(transferInto((rec.hold ??= emptyHold()), left, holdCapacityOf(rec)).moved)) continue;
      const r = this.storageRow(rec);
      if (r !== null) puts.push(r);
    }
    if (!isHoldEmpty(left)) {
      puts.push({ holderUid: rowUid, holderType: 'fitted', ownerId: pad.owner, sectorKey: this.sectorKey, x: pad.x, y: pad.y, hold: left, expiresAt: null });
    } else if (row !== undefined) deletes.push(rowUid);
    return { back: row === undefined ? undefined : cloneHold(row.hold), puts, deletes };
  }

  private storageRow(rec: StructureRecord): HoldRecord | null {
    return rec.uid === undefined ? null : {
      holderUid: rec.uid, holderType: 'structure', ownerId: rec.owner,
      sectorKey: this.sectorKey, x: rec.x, y: rec.y, hold: storagePayload(rec), expiresAt: null,
    };
  }

  /** A loot pod row at (x, y); the rebuilt room spawns it with the rest of
   *  the sector's pods (`LootSubsystem.restore`). */
  tradeDropAt(hold: Hold, x: number, y: number): void {
    const row: HoldRecord = {
      holderUid: `pod-${randomUUID().slice(0, 12)}`, holderType: 'pod', ownerId: null, sectorKey: this.sectorKey,
      x, y, hold, expiresAt: this.now() + LOOT_POD_TTL_MS, look: podComponentIndex(0, holdBestTier(hold)),
    };
    this.holds.commit([row], [], true);
  }

  /** `owner`'s network at `uid` as fresh records (the anchor first), stock
   *  from the HoldStore rows; null when there is no such network. */
  private network(owner: string, uid: string): StructureRecord[] | null {
    const members = this.trade.nets.get(uid);
    if (members === undefined || this.byUid.get(uid)?.owner !== owner) return null;
    const out: StructureRecord[] = [];
    for (const m of members) {
      const rec = this.fresh(m);
      if (rec !== null) out.push(rec);
    }
    return out;
  }

  /** A fresh copy of the structure `uid`, stock from its HoldStore row. */
  private fresh(uid: string): StructureRecord | null {
    const base = this.byUid.get(uid);
    if (base === undefined) return null;
    const rec: StructureRecord = { ...base, hold: undefined, minerals: 0 };
    const row = this.holds.get(uid);
    if (row !== undefined) applyStoragePayload(rec, row.hold);
    return rec;
  }
}

/** C10a — the live rooms, then the cold stand-ins for keys with no live room,
 *  as one read-only map. Both maps are read live at every call. */
export function withColdRooms<A, B>(live: ReadonlyMap<string, A>, cold: ReadonlyMap<string, B>): ReadonlyMap<string, A | B> {
  function* entries(): IterableIterator<[string, A | B]> {
    yield* live.entries();
    for (const e of cold.entries()) if (!live.has(e[0])) yield e;
  }
  function* keys(): IterableIterator<string> { for (const e of entries()) yield e[0]; }
  function* values(): IterableIterator<A | B> { for (const e of entries()) yield e[1]; }
  return {
    get: (k) => live.get(k) ?? cold.get(k),
    has: (k) => live.has(k) || cold.has(k),
    get size() { let n = live.size; for (const k of cold.keys()) if (!live.has(k)) n++; return n; },
    entries, keys, values,
    forEach(fn, thisArg) { for (const [k, v] of entries()) fn.call(thisArg, v, k, this); },
    [Symbol.iterator]: entries,
    // Lazy sectors: the sectors this map stands for are the live side's.
    coveredKeys: () => {
      const out = roomKeysOf(live);
      for (const k of cold.keys()) if (!out.includes(k)) out.push(k);
      return out;
    },
  } as ReadonlyMap<string, A | B>;
}
