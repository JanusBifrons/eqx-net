/**
 * The trade value move over one storage network, apart from the room that
 * owns it (cold sectors C10a). `StorageService` runs it over a live room's
 * structures; a cold sector's stand-in (`ColdSectorRoom`) runs it over
 * records rebuilt from the saved hold rows. One function, so a trade with an
 * unloaded sector moves exactly what a live one would.
 *
 * Only a structure's kind, hold and mineral bank are read, so a cold record
 * needs nothing else.
 */
import { GOOD_IDS, type GoodId, type Hold } from '../../shared-types/goods.js';
import type { PersistOp } from '../../core/contracts/IPersistenceSink.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { cloneHold, emptyHold, holdWeight, transferInto } from '../../core/cargo/hold.js';
import { holdCapacityOf, releaseIntoNetwork, takeFromNetwork } from './storageHolds.js';
import type { HolderType, HoldRecord, HoldStore } from './HoldStore.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';

export interface TradeNetworkSnapshot {
  goods: Partial<Record<GoodId, number>>;
  freeCapacity: number;
  /** Pose of the network's anchor storage (the hauler docks beside it). */
  x: number;
  y: number;
}

export interface TradeTransferSpec {
  /** `intoOwner` overrides the receiving hold's owner (default: the network
   *  owner — escrow). A robot raid passes null: stolen cargo is nobody's. */
  take?: { want: Hold; intoUid: string; intoOwner?: string | null; intoType?: HolderType };
  release?: readonly string[];
  destroy?: readonly string[];
  extraOps?: readonly PersistOp[];
  /** Ops that depend on what `take` actually moved (a payment for exactly
   *  the goods taken); built after the take, before the commit,
   *  so they land in the SAME atomic group. */
  extraOpsFor?: (taken: Hold) => readonly PersistOp[];
}

export interface TradeTransferResult {
  taken: Hold;
  overflow: Hold;
  x: number;
  y: number;
}

/** What the network helpers read of a storage structure. */
export type TradeNetRecord = Pick<StructureRecord, 'kind' | 'hold' | 'minerals' | 'x' | 'y'>;

/** The full persisted payload of a structure: its goods hold PLUS (for a
 *  Capital) the construction bank as `minerals`. */
export function storagePayload(rec: TradeNetRecord): Hold {
  const h = cloneHold(rec.hold ?? emptyHold());
  if (getStructureKind(rec.kind).storageCapacity > 0 && rec.minerals > 0) {
    h.goods.minerals = (h.goods.minerals ?? 0) + rec.minerals;
  }
  return h;
}

/** Load a saved payload onto a structure: minerals go back to a Capital's
 *  bank (capped), everything else into its goods hold. */
export function applyStoragePayload(rec: TradeNetRecord, payload: Hold): void {
  const h = cloneHold(payload);
  const bankCap = getStructureKind(rec.kind).storageCapacity;
  if (bankCap > 0) {
    const m = h.goods.minerals ?? 0;
    rec.minerals = Math.min(bankCap, m);
    const rest = m - rec.minerals;
    if (rest > 0) h.goods.minerals = rest;
    else delete h.goods.minerals;
  }
  rec.hold = h;
}

/** What a network can trade right now (goods incl. a Capital's mineral bank,
 *  free weight capacity), anchored at `target` (the first of `net`). */
export function tradeSnapshotOf(net: readonly TradeNetRecord[]): TradeNetworkSnapshot {
  const target = net[0]!;
  const goods: Partial<Record<GoodId, number>> = {};
  let free = 0;
  for (const rec of net) {
    const h = rec.hold ?? emptyHold();
    for (const g of GOOD_IDS) {
      const n = h.goods[g] ?? 0;
      if (n > 0) goods[g] = (goods[g] ?? 0) + n;
    }
    if (rec.minerals > 0) goods.minerals = (goods.minerals ?? 0) + rec.minerals;
    free += Math.max(0, holdCapacityOf(rec) - holdWeight(h));
  }
  return { goods, freeCapacity: free, x: target.x, y: target.y };
}

export interface TradeTransferContext<R extends TradeNetRecord> {
  holdStore: HoldStore;
  sectorKey: string | null;
  /** Write to disk (false for a room with no sector key). */
  persist: boolean;
  /** The hold row a touched structure saves as (null: not saved). */
  rowOf(rec: R): HoldRecord | null;
}

/**
 * ONE atomic trade value move against `owner`'s network `net` (its anchor
 * first):
 *  - `take`: move up to `want` out of the network into holder `intoUid`
 *    (only what exists moves — the caller reads `taken`);
 *  - `release`: move each listed holder's whole hold INTO the network, then
 *    delete the holder (anything that doesn't fit is returned as `overflow`
 *    for the caller to drop as a pod at the storage);
 *  - `destroy`: holders deleted outright (value leaves the economy);
 *  - `extraOps`: the deal-state write that must land in the same group.
 */
export function tradeTransferOver<R extends TradeNetRecord>(
  net: readonly R[], owner: string, spec: TradeTransferSpec, ctx: TradeTransferContext<R>,
): TradeTransferResult {
  const target = net[0]!;
  const touched = new Set<R>();
  const puts: HoldRecord[] = [];
  const deletes: string[] = [];
  const taken = emptyHold();
  const overflow = emptyHold();

  if (spec.take) {
    takeFromNetwork(net, spec.take.want, taken, touched);
    const existing = ctx.holdStore.get(spec.take.intoUid);
    const into = existing ? cloneHold(existing.hold) : emptyHold();
    transferInto(into, cloneHold(taken), Infinity);
    puts.push({
      holderUid: spec.take.intoUid, holderType: spec.take.intoType ?? 'hauler',
      ownerId: spec.take.intoOwner === undefined ? owner : spec.take.intoOwner,
      sectorKey: ctx.sectorKey, x: null, y: null, hold: into, expiresAt: null,
    });
  }

  for (const uid of spec.release ?? []) {
    const rec = ctx.holdStore.get(uid);
    deletes.push(uid);
    if (rec === undefined) continue;
    const src = cloneHold(rec.hold);
    releaseIntoNetwork(net, src, touched);
    transferInto(overflow, src, Infinity);
  }

  for (const uid of spec.destroy ?? []) deletes.push(uid);

  for (const rec of touched) {
    const r = ctx.rowOf(rec);
    if (r !== null) puts.push(r);
  }
  const ops = spec.extraOpsFor ? [...(spec.extraOps ?? []), ...spec.extraOpsFor(taken)] : (spec.extraOps ?? []);
  ctx.holdStore.commit(puts, deletes, ctx.persist, ops);
  return { taken, overflow, x: target.x, y: target.y };
}

/** Cold sectors C10a — what trade with a sector needs once its room is gone
 *  (`StorageService.coldTrade`, recorded by `ColdSectorSummary` at unload).
 *  Holds are NOT kept here: the HoldStore rows are the authority and are
 *  re-read at every use. */
export interface ColdTradeRecord {
  /** Copies of the structures trade planning reads (storage, NPC bases,
   *  fence emitters, Freight Docks; D4: cargo pads). */
  structures: readonly StructureRecord[];
  /** Each operational storage's network by uid: member uids, itself first.
   *  D4: a cargo pad's uid maps to the storage it unloads into. */
  nets: ReadonlyMap<string, readonly string[]>;
}

/** A teleporter pad's hold row. */
export function padRowUid(uid: string): string {
  return `tppad:${uid}`;
}

/** Cold sectors D4 — a cargo pad in an unloaded sector, as its partner's jump
 *  sees it (`ColdSectorRoom.coldPad`). */
export interface ColdPadEnd {
  /** The pad as recorded at unload (its place, for the jump charge). */
  rec: StructureRecord;
  /** The jump lands `incoming` here: it unloads into the pad's storage
   *  network (what does not fit stays on the pad) and the pad's old load goes
   *  back. The rows to write go in ONE group with the near pad's. */
  arrive(incoming: Hold | undefined): { back: Hold | undefined; puts: HoldRecord[]; deletes: string[] };
}
