/**
 * Cold sectors C7 — the one way server code reaches a sector room that may
 * not be running. A cold sector has no room; the first warp, teleport or
 * director spawn that needs it builds it (`matchMaker.createRoom`, which
 * resolves once `onCreate` has hydrated the sector from its save). Calls for
 * the same room while it builds share the one build, so two arrivals never
 * make two rooms of one sector.
 *
 * A player joining from the client needs none of this: the client's
 * join-or-create already builds a missing room.
 */
import { matchMaker } from 'colyseus';

/** A room's matchmaker listing (what `reserveSeatFor` takes). */
export type RoomListing = Awaited<ReturnType<typeof matchMaker.createRoom>>;

export interface WarmupMatchMaker {
  query(conditions: { name: string }): Promise<RoomListing[]>;
  createRoom(roomName: string, options: Record<string, unknown>): Promise<RoomListing>;
}

const building = new Map<string, Promise<RoomListing>>();

/** The live room of this name, built first when the sector is cold. */
export async function liveRoomListing(roomName: string, mm: WarmupMatchMaker = matchMaker): Promise<RoomListing> {
  const inFlight = building.get(roomName);
  if (inFlight) return inFlight;
  const rooms = await mm.query({ name: roomName });
  if (rooms.length > 0) return rooms[0]!;
  // A build may have started while the query ran.
  const started = building.get(roomName);
  if (started) return started;
  const build = mm.createRoom(roomName, {}).finally(() => building.delete(roomName));
  building.set(roomName, build);
  return build;
}
