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
import { holdBestTier } from '../../core/cargo/hold.js';
import type { Hold } from '../../shared-types/goods.js';
import type { ShipKindId } from '../../shared-types/shipKinds.js';
import { podComponentIndex } from '../../shared-types/shipKinds/cargoPod.js';
import { LOOT_POD_TTL_MS } from '../cargo/LootSubsystem.js';
import type { HoldRecord, HoldStore } from '../cargo/HoldStore.js';
import {
  applyStoragePayload, storagePayload, tradeSnapshotOf, tradeTransferOver,
  type ColdTradeRecord, type TradeNetworkSnapshot, type TradeTransferResult, type TradeTransferSpec,
} from '../cargo/tradeNetwork.js';
import { npcBaseTrade } from '../economy/npcBaseTrade.js';
import type { ConvoyRoom, NpcBaseTrade } from '../economy/convoyRoom.js';
import type { BotCarry } from '../livingworld/botTypes.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import { gameNow } from '../time/gameTime.js';
import { parkBot, parkedBot, takeParkedBot } from './coldBotPark.js';
import { getDroneMaxHealth } from './droneKindHelpers.js';

/** Nothing happens in a cold sector, so nothing is ever emitted here. */
const QUIET_BUS = new Bus();

export class ColdSectorRoom implements ConvoyRoom {
  private readonly byUid = new Map<string, StructureRecord>();

  constructor(
    readonly sectorKey: string,
    private readonly trade: ColdTradeRecord,
    private readonly holds: HoldStore,
    private readonly now: () => number = gameNow,
  ) {
    for (const r of trade.structures) if (r.uid !== undefined) this.byUid.set(r.uid, r);
  }

  eventBus(): Bus { return QUIET_BUS; }
  hasFreeSlot(): boolean { return true; }
  isSectorAsleep(): boolean { return true; }
  clearPointNear(x: number, y: number): { x: number; y: number } { return { x, y }; }
  setBotMoveTarget(): void { /* a parked ship does not fly; the director paces the leg */ }

  spawnLivingWorldBot(spec: { botId: string; kind: ShipKindId; x: number; y: number }): boolean {
    const carry: BotCarry = {
      kind: spec.kind, health: getDroneMaxHealth(spec.kind) ?? 40,
      x: spec.x, y: spec.y, vx: 0, vy: 0, angle: 0, angvel: 0,
    };
    parkBot(this.sectorKey, { botId: spec.botId, carry });
    return true;
  }

  despawnLivingWorldBot(botId: string): BotCarry | null {
    return takeParkedBot(this.sectorKey, botId)?.carry ?? null;
  }

  getBotPose(botId: string): { x: number; y: number; angle: number } | null {
    const c = parkedBot(this.sectorKey, botId)?.carry;
    return c === undefined ? null : { x: c.x, y: c.y, angle: c.angle };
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
      rowOf: (rec) => (rec.uid === undefined ? null : {
        holderUid: rec.uid, holderType: 'structure', ownerId: rec.owner,
        sectorKey: this.sectorKey, x: rec.x, y: rec.y, hold: storagePayload(rec), expiresAt: null,
      }),
    });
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
      const base = this.byUid.get(m);
      if (base === undefined) continue;
      const rec: StructureRecord = { ...base, hold: undefined, minerals: 0 };
      const row = this.holds.get(m);
      if (row !== undefined) applyStoragePayload(rec, row.hold);
      out.push(rec);
    }
    return out;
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
  } as ReadonlyMap<string, A | B>;
}
