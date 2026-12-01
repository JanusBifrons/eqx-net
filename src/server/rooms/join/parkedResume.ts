/**
 * Auto-join resume of a parked hull (lazy sectors follow-up 3).
 *
 * A join with no `shipId` and no `isNewShip` binds the roster's reuse-recent
 * row. When that row's hull is still parked in THIS room (a restart or
 * cold-rebuild restore, or a hull displaced by a fresh spawn), it owns a
 * `lingeringSlots` entry and a `linger-<id>` body, and the join's rebind check
 * does not see it (it is not the player's active hull). A plain bind would
 * clobber the parked ShipState under the same key (`ships_set_duplicate_key`)
 * and orphan the body. Returning its id makes the join resume it exactly like
 * a Hangar pick by shipId: evict-then-restore in `joinFreshSpawn`.
 */
import { getPlayerShipStore } from '../../db/PersistenceWorker.js';
import { pickResumableRow } from '../rosterSealing.js';
import type { JoinHandlerDeps } from './joinDeps.js';

/** The shipId of the player's reuse-recent row when its hull is parked in this
 *  room, else `''` (bind as before). */
export function parkedResumeShipId(
  d: Pick<JoinHandlerDeps, 'sectorKey' | 'lingeringSlots' | 'ownerlessShips'>,
  playerId: string,
): string {
  if (d.sectorKey === null) return '';
  const row = pickResumableRow(getPlayerShipStore().listByPlayer(playerId), d.sectorKey);
  if (row === null || row.lastSectorKey !== d.sectorKey) return '';
  return d.lingeringSlots.has(row.shipId) || d.ownerlessShips.has(row.shipId) ? row.shipId : '';
}
