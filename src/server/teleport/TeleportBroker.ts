/**
 * Teleporters across sectors (plan soft-leaping-truffle v4, T3). A
 * process-wide service, like the trade sink: it reads the one sector room list
 * (`rooms/sectorRooms.ts`), so a teleporter can reach its partner in another sector's
 * room (all galaxy rooms are live in one process).
 *
 * The broker only finds rooms and moves NPC bots; each room still owns its
 * own teleporters, storage and ships.
 */
import type { TeleportRoom } from './teleportRoom.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import { getSectorRooms } from '../rooms/sectorRooms.js';
import { isSealedSectorKey } from '../rooms/sealedSectors.js';

export type { TeleportRoom, HandedOffHull, RiderBatch } from './teleportRoom.js';

/** T4 — a request to pair another owner's teleporter with one of yours. */
export interface PairRequest {
  id: string;
  /** The other owner's teleporter (they accept or decline). */
  targetSector: string;
  targetUid: string;
  toOwner: string;
  /** The requester's own teleporter. */
  fromSector: string;
  fromUid: string;
  fromOwner: string;
  atMs: number;
}

/** Pending pair requests expire after this long. */
export const PAIR_REQUEST_TTL_MS = 10 * 60_000;

/** Moves a director-owned NPC bot between sectors (a director registers one). */
export type BotMover = (botId: string, fromSector: string, toSector: string, x: number, y: number) => boolean;

export class TeleportBroker {
  /** Every listed room outside the sandbox seal (`rooms/sectorRooms.ts`): a
   *  sealed room is never in it, so no pad elsewhere can reach the sandbox. */
  private readonly rooms = getSectorRooms().view((key) => !isSealedSectorKey(key));
  private readonly movers: BotMover[] = [];
  private readonly requests = new Map<string, PairRequest>();

  room(sectorKey: string): TeleportRoom | null {
    return this.rooms.get(sectorKey)?.teleportRoom ?? null;
  }

  /** A partner teleporter in another sector, with its room. */
  find(sectorKey: string, uid: string): { room: TeleportRoom; rec: StructureRecord } | null {
    const room = this.room(sectorKey);
    if (!room) return null;
    const rec = room.teleporterByUid(uid);
    return rec ? { room, rec } : null;
  }

  /** Every built teleporter the owner has, in every registered sector. */
  ownTeleporters(owner: string): Array<{ sectorKey: string; rec: StructureRecord }> {
    const out: Array<{ sectorKey: string; rec: StructureRecord }> = [];
    for (const [sectorKey, { teleportRoom: room }] of this.rooms) {
      for (const rec of room.ownTeleporters(owner)) out.push({ sectorKey, rec });
    }
    return out;
  }

  addBotMover(m: BotMover): void {
    this.movers.push(m);
  }

  /** Move an NPC bot to another sector; false when no director owns it. */
  moveBot(botId: string, fromSector: string, toSector: string, x: number, y: number): boolean {
    for (const m of this.movers) if (m(botId, fromSector, toSector, x, y)) return true;
    return false;
  }

  /** Send to a player in whichever registered room they are in. */
  sendToPlayer(playerId: string, type: string, msg: unknown): boolean {
    for (const { teleportRoom: room } of this.rooms.values()) if (room.sendToPlayer(playerId, type, msg)) return true;
    return false;
  }

  addRequest(req: PairRequest): void {
    for (const [id, r] of this.requests) if (req.atMs - r.atMs > PAIR_REQUEST_TTL_MS) this.requests.delete(id);
    this.requests.set(req.id, req);
  }

  /** Take a pending request (it is answered once). */
  takeRequest(id: string, nowMs: number): PairRequest | null {
    const r = this.requests.get(id);
    if (!r) return null;
    this.requests.delete(id);
    return nowMs - r.atMs > PAIR_REQUEST_TTL_MS ? null : r;
  }

  clear(): void {
    this.movers.length = 0;
    this.requests.clear();
  }
}

let _broker: TeleportBroker | null = null;

/** The process-wide broker (created on first use). */
export function getTeleportBroker(): TeleportBroker {
  return (_broker ??= new TeleportBroker());
}
