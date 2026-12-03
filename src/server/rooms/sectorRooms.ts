/**
 * The process-wide sector room list (cold-sectors plan C1): every SectorRoom
 * with a sector key, the sandbox included, joins in onCreate and leaves in
 * onDispose. Readers take a live `view`, never a copy:
 * - the teleport broker: every room outside the sandbox seal;
 * - the squad, economy and trade directors: the galaxy rooms the boot made
 *   (`galaxyRoomsBoot.ts`), which stays right after a dev reset re-creates one;
 * - sector sleep: those plus the sealed sandbox.
 */
import type { TeleportRoom } from '../teleport/teleportRoom.js';
import { SectorRoomList } from './SectorRoomList.js';
import type { WorldNotice } from '../../shared-types/worldNotice.js';
import type { ColdTradeRecord } from '../cargo/tradeNetwork.js';

/** What a listed room offers. Only SectorRoom joins, so the boot may read its
 *  views as SectorRoom maps. */
export interface ListedSectorRoom {
  readonly teleportRoom: TeleportRoom;
  /** C10a — what trade needs once the room is gone (`ColdSectorRoom`). */
  coldTrade?(): ColdTradeRecord;
  /** Sector sleep (SectorRoom): whether it sleeps now; wake it (false). */
  isSectorAsleep?(): boolean;
  setSectorAsleep?(asleep: boolean): boolean;
  /** Factions F3 S3: pack the living garrison back into storage (server shutdown). */
  bankGarrisons?(): void;
  /** Factions F4 M4: put up a power's newly bought fort here now. */
  seedFort?(): boolean;
  /** Living World P4: a galaxy-wide notice to this room's players. */
  broadcastWorldNotice?(notice: WorldNotice): void;
}

let _list: SectorRoomList<ListedSectorRoom> | null = null;

export function getSectorRooms(): SectorRoomList<ListedSectorRoom> {
  return (_list ??= new SectorRoomList<ListedSectorRoom>());
}
