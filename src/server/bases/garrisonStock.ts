/**
 * F3 S3 — a garrison flies only ships it has (owner design 2026-12-03:
 * "ships are an economy"; no ships from nowhere, no ships bought with
 * credits from nowhere). An NPC faction's military base keeps packed
 * interceptors in storage (its garrison Shipyard builds them in Pack mode
 * from the base's minerals). A patrol ship to put up takes one crate to a
 * Shipyard on the same network (`requestHull`, the same hand-off a player's
 * Unpack makes: `pickUnpackYard` + `takePacked` + `rec.unpacking`); the yard
 * readies it and launches it from its bay through `launchHull` →
 * `PatrolSubsystem.launchFrom`. When the room goes, the living ships are
 * packed back into storage (`bank`), never paid out as money.
 *
 * Which garrisons are from stock: an NPC faction that earns money, in a
 * galaxy sector that pays real credits (`npcPayer`). Wild sides, the sandbox
 * and test rooms keep their free patrols.
 *
 * Message / patrol-tick cadence (1 Hz, only while a garrison is short); not a
 * hot loop.
 */
import { MILITARY_BASE_ID } from '../../core/bases/galaxyBases.js';
import { addPacked, packedCount, takePacked } from '../../core/cargo/hold.js';
import type { Hold } from '../../shared-types/goods.js';
import { npcOwner } from '../../shared-types/relations.js';
import { RECIPES, type RecipeId } from '../../shared-types/recipes.js';
import { isHullYardKind } from '../../shared-types/recipes.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { npcPayer } from '../economy/stationTaxes.js';
import { isOperationalStorage } from '../cargo/storageHolds.js';
import type { StorageService } from '../cargo/StorageService.js';
import type { StructureRecord, StructureRegistry } from '../structures/StructureRegistry.js';
import { pickUnpackYard } from '../structures/shipyardUnpack.js';
import { newHullOrigin } from '../rooms/features/newHullOrigin.js';
import { GARRISON_HULL_KIND, type PatrolHooks } from './PatrolSubsystem.js';

/** The packed product a garrison ship is. */
export const GARRISON_HULL = `hull:${GARRISON_HULL_KIND}`;

export interface GarrisonStockHost {
  registry(): Pick<StructureRegistry, 'all' | 'get'>;
  componentOf(id: string): readonly string[];
  storage(): (Pick<StorageService, 'networkFor' | 'commitChanged'> & Partial<Pick<StorageService, 'tradeTransfer'>>) | undefined;
  sectorKey(): string | null;
}

/** Is `rec` one of `owner`'s built Shipyards? */
function isYardOf(rec: StructureRecord, owner: string): boolean {
  return rec.owner === owner && rec.isConstructed && isHullYardKind(rec.kind);
}

/** Packed garrison hulls already waiting at `owner`'s Shipyards. */
export function waitingAtYards(owner: string, h: GarrisonStockHost): number {
  let n = 0;
  for (const r of h.registry().all()) {
    if (!isYardOf(r, owner) || r.unpacking === undefined) continue;
    for (const p of r.unpacking) if (p.product === GARRISON_HULL) n++;
  }
  return n;
}

/** Hand one packed garrison hull from `owner`'s storage to a Shipyard on the
 *  same network with room. False (nothing moved) with no yard or no crate. */
export function requestGarrisonHull(owner: string, h: GarrisonStockHost): boolean {
  const storage = h.storage();
  if (storage === undefined) return false;
  const reg = h.registry();
  for (const r of reg.all()) {
    if (!isYardOf(r, owner)) continue;
    const yard = pickUnpackYard(r, reg, h.componentOf);
    if (yard === null) continue;
    const from = storage.networkFor(yard).find((s) => s.hold !== undefined && packedCount(s.hold, GARRISON_HULL) > 0);
    if (from === undefined) continue;
    const item = takePacked(from.hold!, GARRISON_HULL)!;
    storage.commitChanged([from], []);
    (yard.unpacking ??= []).push(item);
    return true;
  }
  return false;
}

/** Pack one living garrison ship of `quality` back into `owner`'s storage:
 *  storage on a Shipyard's network first, else any of theirs. Dropped (with
 *  nowhere to keep it) only when the owner has no operational storage left. */
export function bankGarrisonHull(owner: string, quality: number, h: GarrisonStockHost): void {
  bankPackedHull(owner, GARRISON_HULL, quality, h);
}

/** Pack one living ship (packed product `product`) back into `owner`'s
 *  storage, as `bankGarrisonHull` does for a garrison ship. */
export function bankPackedHull(owner: string, product: string, quality: number, h: GarrisonStockHost): void {
  const storage = h.storage();
  if (storage === undefined) return;
  let to: StructureRecord | undefined;
  for (const r of h.registry().all()) {
    if (isYardOf(r, owner)) to = storage.networkFor(r).find(holdsCargo);
    if (to !== undefined) break;
  }
  if (to === undefined) for (const r of h.registry().all()) if (r.owner === owner && holdsCargo(r)) { to = r; break; }
  if (to === undefined) return;
  addPacked(to.hold ??= { goods: {}, blueprints: [] }, product, quality);
  storage.commitChanged([to], []);
}

/** Operational storage with a cargo hold. */
function holdsCargo(r: StructureRecord): boolean {
  return isOperationalStorage(r) && (getStructureKind(r.kind).holdCapacity ?? 0) > 0;
}

/** The patrol hooks that make a garrison fly from stock (spread into the
 *  room's `PatrolSubsystem` hooks). */
export function garrisonStockHooks(h: GarrisonStockHost): Required<Pick<PatrolHooks, 'fromStock' | 'waitingAtYards' | 'requestHull' | 'bank'>> {
  return {
    fromStock: (owner) => npcPayer(owner, h.sectorKey()) !== null,
    waitingAtYards: (owner) => waitingAtYards(owner, h),
    requestHull: (owner) => requestGarrisonHull(owner, h),
    bank: (owner, quality) => bankGarrisonHull(owner, quality, h),
  };
}

/** F6 R3 — a raid ship packed (the raid yard's `build_gunship`), and how many a
 *  new hideout starts with: one raid party (`RAID_PARTY_SIZE`), as a new
 *  garrison starts with its first patrol. */
export const RAID_HULL_CRATE = 'hull:gunship';
export const RAID_START_CRATES = 2;

/** F6 R3 — where a raid party leaves from and what its ships were packed as. */
export interface RaidHullTake { x: number; y: number; qualities: number[] }

/** Does `yard` build `product` (its recipe's hull output)? */
function buildsProduct(yard: StructureRecord, product: string): boolean {
  const def = yard.recipe !== undefined ? RECIPES[yard.recipe as RecipeId] : undefined;
  return def?.outputs.some((o) => 'hull' in o && `hull:${o.hull}` === product) === true;
}

/**
 * F6 R3 — a raider band's party takes `n` packed `hull:<kind>` crates from
 * its hideout's storage on the network of the yard that builds them (or any
 * yard of the hideout), ALL or none, and leaves from that yard's bay. Ships
 * from stock only: null (nothing moved) with no yard, no storage or too few
 * crates (the garrison's own interceptors are a different product, so its
 * floor is never touched).
 */
export function takeRaidHulls(band: string, kind: string, n: number, h: GarrisonStockHost): RaidHullTake | null {
  const storage = h.storage();
  if (storage === undefined || n <= 0) return null;
  const owner = npcOwner(band, MILITARY_BASE_ID), product = `hull:${kind}`;
  let yard: StructureRecord | undefined;
  for (const r of h.registry().all()) {
    if (!isYardOf(r, owner)) continue;
    if (buildsProduct(r, product)) { yard = r; break; }
    yard ??= r;
  }
  if (yard === undefined) return null;
  const net = storage.networkFor(yard).filter((s) => s.hold !== undefined && packedCount(s.hold, product) > 0);
  let have = 0;
  for (const s of net) have += packedCount(s.hold!, product);
  if (have < n) return null;
  const qualities: number[] = [];
  const changed: StructureRecord[] = [];
  for (const s of net) {
    while (qualities.length < n && packedCount(s.hold!, product) > 0) qualities.push(takePacked(s.hold!, product)!.quality);
    changed.push(s);
    if (qualities.length === n) break;
  }
  storage.commitChanged(changed, []);
  const o = newHullOrigin(yard.kind, yard.x, yard.y, yard.rot ?? 0, kind, yard.prodCycles, yard.mirror);
  return { x: o.parkX, y: o.parkY, qualities };
}

/** F6 R3 — a raid ship home at its hideout is packed back into stock. */
export function bankRaidHull(band: string, kind: string, quality: number, h: GarrisonStockHost): void {
  bankPackedHull(npcOwner(band, MILITARY_BASE_ID), `hull:${kind}`, quality, h);
}

/**
 * F6 R6 — a raid party home at its hideout unloads: every ship's whole hold
 * goes into the storage network of the hideout's raid yard in ONE atomic
 * `tradeTransfer` group (`release`: value only moves). What doesn't fit
 * comes back as `overflow` (with where to drop it, at that storage). Null
 * (nothing moved) with no yard, no storage there, or no trade path.
 */
export function unloadRaidHolds(band: string, shipIds: readonly string[], h: GarrisonStockHost): { overflow: Hold; x: number; y: number } | null {
  const storage = h.storage();
  if (storage?.tradeTransfer === undefined || shipIds.length === 0) return null;
  const owner = npcOwner(band, MILITARY_BASE_ID);
  for (const r of h.registry().all()) {
    if (!isYardOf(r, owner)) continue;
    const to = storage.networkFor(r).find(holdsCargo);
    if (to?.uid === undefined) continue;
    const res = storage.tradeTransfer(owner, to.uid, { release: shipIds });
    return res === null ? null : { overflow: res.overflow, x: res.x, y: res.y };
  }
  return null;
}
