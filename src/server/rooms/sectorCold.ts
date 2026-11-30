/**
 * Cold sectors C8: what may keep an empty, sleeping sector's room alive, and
 * how it goes cold. `SectorSleepDriver` asks this once per control tick for
 * each sleeping room.
 *
 * A room goes cold only when all of these hold:
 * - it is a galaxy sector, never a sealed one (the sandbox is never rebuilt);
 * - no client is connected (a pending join is a client);
 * - no seat is reserved (a warp or reconnect on its way in).
 *
 * Only a player keeps a sector loaded (owner, 2026-11-29). Lazy sectors S4: a
 * logged-off player's hull does not (owner, 2026-11-30: players aren't
 * special); it parks with the AI ships (`coldBotPark.ts`) and the save keeps
 * it (`SectorSnapshotRestore.lingeringHulls`). A convoy or a
 * player's trade deal never keeps one: its legs and its dock trade run on the
 * cold sector's stand-in (`ColdSectorRoom`, C10a/C10b), and AI ships hop
 * through it as parked records (C10c). Going cold is `room.disconnect()`, the same
 * dispose the dev reset uses; the save waits on its last write (C6) and the
 * directors keep their ships as records (C4).
 */
import { getSector } from '../../core/galaxy/galaxy.js';
import { isSealedSectorKey } from './sealedSectors.js';
import type { SectorColdOptions } from './SectorSleep.js';

/** Read once per process: on unless `EQX_SECTOR_COLD=0|false` (the kill switch). */
export function isSectorColdEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env['EQX_SECTOR_COLD'];
  return v !== '0' && v !== 'false';
}

/** Game ms a sector stays asleep before it goes cold (owner: unload at once;
 *  the warp's loading time covers the rebuild). */
export const SECTOR_COLD_AFTER_MS = 0;

/** What the cold check reads from a room. */
export interface ColdRoom {
  clients: { length: number };
  disconnect(): Promise<unknown>;
}

export interface SectorColdDeps {
  afterMs?: number;
  /** Told after a room is sent cold. */
  onCold?: (sectorKey: string) => void;
}

/** Seats Colyseus holds for a client on its way in (a protected field). */
function reservedSeatCount(room: ColdRoom): number {
  const seats = (room as unknown as { reservedSeats?: Record<string, unknown> }).reservedSeats;
  return seats === undefined ? 0 : Object.keys(seats).length;
}

export function roomCanGoCold(sectorKey: string, room: ColdRoom): boolean {
  if (isSealedSectorKey(sectorKey) || getSector(sectorKey) === undefined) return false;
  return room.clients.length === 0 && reservedSeatCount(room) === 0;
}

/** The driver's cold options for the live server. */
export function sectorColdOptions<R extends ColdRoom>(deps: SectorColdDeps): SectorColdOptions<R> {
  return {
    afterMs: deps.afterMs ?? SECTOR_COLD_AFTER_MS,
    canGoCold: (key, room) => roomCanGoCold(key, room),
    goCold: (key, room) => {
      deps.onCold?.(key);
      room.disconnect().catch(() => { /* already gone: the room list drops it either way */ });
    },
  };
}
