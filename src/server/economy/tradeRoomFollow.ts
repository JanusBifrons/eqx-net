/**
 * The TradeDirector keeps its own copy of the galaxy room map (it must never
 * add a testMode room to the caller's). This keeps that copy in step with the
 * sector room list: a re-created room replaces the disposed one, and a room
 * that leaves (a cold sector, cold-sectors C8) leaves trade too. Without the
 * leave, the copy held the last room of every cold sector alive, with its bus
 * subscription: going cold freed no memory (found measuring C9).
 */
import type { TradeRoom } from './TradeDirector.js';

interface RoomListEvents<R> {
  onAdd(fn: (key: string, room: R) => void): unknown;
  onRemove(fn: (key: string, room: R) => void): unknown;
}

interface TradeRooms {
  registerRoom(sectorKey: string, room: TradeRoom): void;
  unregisterRoom(sectorKey: string, room: TradeRoom): void;
}

/** `galaxyRoom(key)` is the galaxy room of that key, or undefined for any
 *  other room (a test room joins trade through its own opt-in). */
export function followSectorRooms<R>(
  list: RoomListEvents<R>,
  trade: () => TradeRooms | null | undefined,
  galaxyRoom: (key: string) => TradeRoom | undefined,
): void {
  list.onAdd((key) => {
    const room = galaxyRoom(key);
    if (room) trade()?.registerRoom(key, room);
  });
  list.onRemove((key, room) => {
    trade()?.unregisterRoom(key, room as unknown as TradeRoom);
  });
}

interface ColdRoomEvents {
  room(key: string): TradeRoom | undefined;
  onColdRoom(fn: (key: string) => void): void;
}

/** Cold sectors C10b — a cold sector's stand-in (`ColdSectorRoom`) joins
 *  trade when it is made and leaves when it is retired (a rebuild starting),
 *  so a player's trade deal runs on while the sector is unloaded. Register
 *  and unregister compare the room itself, so the live room's leave and the
 *  stand-in's join may come in either order. */
export function followColdRooms(cold: ColdRoomEvents, trade: () => TradeRooms | null | undefined): void {
  const joined = new Map<string, TradeRoom>();
  cold.onColdRoom((key) => {
    const was = joined.get(key);
    const now = cold.room(key);
    if (was !== undefined && was !== now) { trade()?.unregisterRoom(key, was); joined.delete(key); }
    if (now !== undefined && now !== was) { trade()?.registerRoom(key, now); joined.set(key, now); }
  });
}
