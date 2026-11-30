/**
 * Cold sectors C8: what may keep an empty, sleeping sector's room alive, and
 * how it goes cold. `SectorSleepDriver` asks this once per control tick for
 * each sleeping room.
 *
 * A room goes cold only when all of these hold:
 * - it is a galaxy sector, never a sealed one (the sandbox is never rebuilt);
 * - it holds no ship at all: no pending-join hull, no lingering (parked or
 *   AI-flown) player hull. Those stay in their room, so their sector stays warm;
 * - no seat is reserved (a warp or reconnect on its way in);
 * - no player trade deal there is still running or scheduled;
 * - no teleporter jump is in flight there or to there (teleporter roles R5).
 *
 * A convoy never keeps one: its legs and its dock trade run on the cold
 * sector's stand-in (`ColdSectorRoom`, C10a). Inbound director bots already
 * keep a sector awake (`SectorAttention`), so an asleep room never has any. Going cold is `room.disconnect()`, the same
 * dispose the dev reset uses; the save waits on its last write (C6) and the
 * directors keep their ships as records (C4).
 */
import { getSector } from '../../core/galaxy/galaxy.js';
import { isActiveDeal, type TradeDeal } from '../../core/economy/deals.js';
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
  state: { ships: { size: number } };
  disconnect(): Promise<unknown>;
}

export interface SectorColdDeps {
  /** Every player trade deal (`EconomyStore.allDeals()`). */
  deals?: () => Iterable<TradeDeal>;
  afterMs?: number;
  /** R5 — a teleporter jump holds the sector (`TeleporterSubsystem.holdsSectorAwake`). */
  teleporting?: (sectorKey: string) => boolean;
  /** Told after a room is sent cold. */
  onCold?: (sectorKey: string) => void;
}

/** Seats Colyseus holds for a client on its way in (a protected field). */
function reservedSeatCount(room: ColdRoom): number {
  const seats = (room as unknown as { reservedSeats?: Record<string, unknown> }).reservedSeats;
  return seats === undefined ? 0 : Object.keys(seats).length;
}

/** Whether anything outside the room still needs `sectorKey`. */
export function sectorIsNeeded(sectorKey: string, deps: SectorColdDeps): boolean {
  if (deps.teleporting?.(sectorKey) === true) return true;
  for (const d of deps.deals?.() ?? []) {
    if (d.sectorKey === sectorKey && isActiveDeal(d)) return true;
  }
  return false;
}

export function roomCanGoCold(sectorKey: string, room: ColdRoom, deps: SectorColdDeps): boolean {
  if (isSealedSectorKey(sectorKey) || getSector(sectorKey) === undefined) return false;
  if (room.state.ships.size > 0 || reservedSeatCount(room) > 0) return false;
  return !sectorIsNeeded(sectorKey, deps);
}

/** The driver's cold options for the live server. */
export function sectorColdOptions<R extends ColdRoom>(deps: SectorColdDeps): SectorColdOptions<R> {
  return {
    afterMs: deps.afterMs ?? SECTOR_COLD_AFTER_MS,
    canGoCold: (key, room) => roomCanGoCold(key, room, deps),
    goCold: (key, room) => {
      deps.onCold?.(key);
      room.disconnect().catch(() => { /* already gone: the room list drops it either way */ });
    },
  };
}
