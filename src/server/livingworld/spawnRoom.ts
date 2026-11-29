/**
 * Cold sectors C8: the room a director spawns into.
 *
 * A cold sector has no room. A spawn there starts building it
 * (`TeleportBroker.warm`, which skips live, sealed and non-galaxy keys) and
 * gets `undefined` now; every spawn site already retries on its next control
 * tick, by which time the room is live. Only spawn sites call this: a plain
 * read of a missing room (a parked squad's sector) must never warm it.
 */
import { getTeleportBroker } from '../teleport/TeleportBroker.js';

export function spawnRoom<R>(rooms: ReadonlyMap<string, R>, sectorKey: string): R | undefined {
  const room = rooms.get(sectorKey);
  if (room === undefined) getTeleportBroker().warm(sectorKey);
  return room;
}
