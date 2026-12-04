/**
 * Cold sectors C7 — what the galaxy map still knows about a sector with no
 * room. When a galaxy room leaves the room list it leaves its structure count
 * and who owns them; the drone count is its parked ships (`coldBotPark`). The
 * record goes when the sector's room comes back.
 *
 * C10a: it also keeps the sector's trade record and a `ColdSectorRoom` stand-in
 * over it, so a convoy keeps trading with the sector while it is unloaded.
 * The stand-in retires when a rebuild of the sector starts.
 */
import { getSector } from '../../../core/galaxy/galaxy.js';
import { isSealedSectorKey } from '../../rooms/sealedSectors.js';
import { getSectorRooms } from '../../rooms/sectorRooms.js';
import { parkedBotCount } from '../../rooms/coldBotPark.js';
import type { SectorRoomList } from '../../rooms/SectorRoomList.js';
import type { ListedSectorRoom } from '../../rooms/sectorRooms.js';
import { ColdSectorRoom } from '../../rooms/coldSectorRoom.js';
import { onSectorBuildStarting } from '../../rooms/sectorSaveBarrier.js';
import { coldNoteOf, coldNoteStructureCount, coldTradeOfNote, type SectorColdNote } from '../../rooms/sectorColdNote.js';
import type { HoldStore } from '../../cargo/HoldStore.js';
import { coldTaxesOf, type ColdTax } from '../../economy/coldStationTaxes.js';

export interface ColdSector {
  structures: number;
  /** Structures per owner. */
  owners: ReadonlyMap<string, number>;
  /** Factions F2c: station taxes its NPC bases keep paying while unloaded. */
  taxes: readonly ColdTax[];
  /** Sensors S9b — owners with a broadcasting main building. */
  broadcast: readonly string[];
}

export class ColdSectorSummary {
  private readonly cold = new Map<string, ColdSector>();
  private readonly standIns = new Map<string, ColdSectorRoom>();
  private readonly roomListeners: Array<(key: string) => void> = [];
  /** Set by the economy boot (`tradeWith`); no stand-ins without it. */
  private holds: (() => HoldStore) | null = null;
  /** Lazy sectors S4 — a parked player hull died in a stand-in's dice. */
  private hullLost: (shipInstanceId: string) => void = () => {};

  constructor(
    list: SectorRoomList<ListedSectorRoom> = getSectorRooms(),
    buildStarting: (fn: (key: string) => void) => void = onSectorBuildStarting,
  ) {
    list.onAdd((key) => { this.cold.delete(key); this.retire(key); });
    list.onRemove((key, room) => { this.recordNote(key, coldNoteOf(room.teleportRoom.structures(), room.coldTrade?.())); });
    buildStarting((key) => { this.retire(key); });
  }

  /** Lazy sectors S2 — know sector `key` as unloaded from its note: at unload
   *  (the room's own note) or from its last save (a sector never loaded). */
  recordNote(key: string, note: SectorColdNote): void {
    if (isSealedSectorKey(key) || !getSector(key)) return;
    this.cold.set(key, { structures: coldNoteStructureCount(note), owners: new Map(note.owners), taxes: coldTaxesOf(note.taxes), broadcast: note.broadcast ?? [] });
    const trade = coldTradeOfNote(note);
    if (trade === undefined || this.holds === null) return;
    this.standIns.set(key, new ColdSectorRoom(key, trade, this.holds(), undefined, undefined, this.hullLost));
    this.changed(key);
  }

  private retire(key: string): void {
    this.standIns.get(key)?.retire();
    if (this.standIns.delete(key)) this.changed(key);
  }

  private changed(key: string): void {
    for (const fn of this.roomListeners) fn(key);
  }

  /** Keep a trade stand-in for each cold sector over `holds` (the boot's HoldStore). */
  tradeWith(holds: () => HoldStore, hullLost: (shipInstanceId: string) => void): void {
    this.holds = holds;
    this.hullLost = hullLost;
  }

  /** The stand-in for cold sector `key` (none once a rebuild has started). */
  room(key: string): ColdSectorRoom | undefined {
    return this.standIns.get(key);
  }

  /** Every cold sector's stand-in, live. */
  rooms(): ReadonlyMap<string, ColdSectorRoom> {
    return this.standIns;
  }

  /** `fn(key)` runs when a sector's stand-in is made or retired. */
  onColdRoom(fn: (key: string) => void): void {
    this.roomListeners.push(fn);
  }

  /** Cold sectors by key (a key whose room is back is gone from here). */
  sectors(): ReadonlyMap<string, ColdSector> {
    return this.cold;
  }

  /** Ships parked in a cold sector. */
  drones(key: string): number {
    return parkedBotCount(key);
  }
}

let _summary: ColdSectorSummary | null = null;

/** The process-wide summary (subscribes to the room list on first use). */
export function getColdSectorSummary(): ColdSectorSummary {
  return (_summary ??= new ColdSectorSummary());
}
