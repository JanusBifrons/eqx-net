/**
 * Teleporters across sectors (plan soft-leaping-truffle v4, T3). A
 * process-wide service, like the trade sink: it reads the one sector room list
 * (`rooms/sectorRooms.ts`), so a teleporter can reach its partner in another sector's
 * room (all galaxy rooms are live in one process).
 *
 * The broker only finds rooms and moves NPC bots; each room still owns its
 * own teleporters, storage and ships.
 *
 * Cold sectors C7: a galaxy room that leaves the list (a cold sector) leaves
 * a light record of its teleporters here, so pairs and listings still reach
 * it; using one warms the sector (`liveRoomListing`). The record goes when
 * the sector's room is back.
 */
import type { TeleportRoom } from './teleportRoom.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import { getSectorRooms } from '../rooms/sectorRooms.js';
import { isSealedSectorKey } from '../rooms/sealedSectors.js';
import { liveRoomListing } from '../rooms/sectorWarmup.js';
import { getSector } from '../../core/galaxy/galaxy.js';
import { isTeleporterKind } from '../../shared-types/teleport.js';
import { serverLogEvent } from '../debug/ServerEventLog.js';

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
/** A teleporter in a cold sector: what pairing and listings need. */
export interface ColdTeleporter {
  uid: string;
  kind: StructureRecord['kind'];
  owner: string;
  isConstructed: boolean;
}

/** One of an owner's teleporters, in a live or a cold sector. */
export interface TeleporterRef {
  sectorKey: string;
  uid: string;
  kind: StructureRecord['kind'];
}

export type BotMover = (botId: string, fromSector: string, toSector: string, x: number, y: number) => boolean;

export class TeleportBroker {
  /** Every listed room outside the sandbox seal (`rooms/sectorRooms.ts`): a
   *  sealed room is never in it, so no pad elsewhere can reach the sandbox. */
  private readonly rooms = getSectorRooms().view((key) => !isSealedSectorKey(key));
  private readonly movers: BotMover[] = [];
  private readonly requests = new Map<string, PairRequest>();
  /** Cold galaxy sectors' teleporters, by sector key. */
  private readonly cold = new Map<string, ColdTeleporter[]>();

  constructor() {
    getSectorRooms().onAdd((key) => { this.cold.delete(key); });
    getSectorRooms().onRemove((key, room) => { this.recordCold(key, room.teleportRoom); });
  }

  /** A galaxy room leaves: keep its teleporters (cold sectors C7). */
  private recordCold(key: string, room: TeleportRoom): void {
    if (isSealedSectorKey(key) || !getSector(key)) return;
    const out: ColdTeleporter[] = [];
    for (const r of room.structures()) {
      if (r.uid === undefined || !isTeleporterKind(r.kind)) continue;
      out.push({ uid: r.uid, kind: r.kind, owner: r.owner, isConstructed: r.isConstructed });
    }
    if (out.length > 0) this.cold.set(key, out);
  }

  /** A teleporter in a sector that is cold right now, if known. */
  coldTeleporter(sectorKey: string, uid: string): ColdTeleporter | null {
    if (this.rooms.has(sectorKey)) return null;
    return this.cold.get(sectorKey)?.find((t) => t.uid === uid) ?? null;
  }

  /** Build a cold galaxy sector's room (on use; never for a sealed or
   *  non-galaxy key). Returns at once; the room joins the list when built. */
  warm(sectorKey: string): void {
    if (this.rooms.has(sectorKey) || isSealedSectorKey(sectorKey) || !getSector(sectorKey)) return;
    liveRoomListing(`galaxy-${sectorKey}`).catch((err: unknown) => {
      serverLogEvent('cold_warm_failed', { sectorKey, err: String(err) });
    });
  }

  /** A partner teleporter, building its cold sector first when needed. */
  async findOrWarm(sectorKey: string, uid: string): Promise<{ room: TeleportRoom; rec: StructureRecord } | null> {
    const now = this.find(sectorKey, uid);
    if (now !== null || this.coldTeleporter(sectorKey, uid) === null) return now;
    try {
      await liveRoomListing(`galaxy-${sectorKey}`);
    } catch (err) {
      serverLogEvent('cold_warm_failed', { sectorKey, err: String(err) });
      return null;
    }
    return this.find(sectorKey, uid);
  }

  /** Teleporter roles R5 — a cold far end that is known: its jump can arm and
   *  lock on while the sector loads. Alloc-free (read by `required`). */
  hasColdTeleporter(sectorKey: string, uid: string): boolean {
    if (this.rooms.has(sectorKey)) return false;
    const list = this.cold.get(sectorKey);
    if (list === undefined) return false;
    for (let i = 0; i < list.length; i++) if (list[i]!.uid === uid) return true;
    return false;
  }

  /** R5 — the sector's room is listed and not asleep. */
  isAwake(sectorKey: string): boolean {
    const r = this.rooms.get(sectorKey);
    return r !== undefined && r.isSectorAsleep?.() !== true;
  }

  /** R5 — wake a listed, sleeping room (a jump is locking on to it). */
  wake(sectorKey: string): void {
    const r = this.rooms.get(sectorKey);
    if (r?.isSectorAsleep?.() === true) r.setSectorAsleep?.(false);
  }

  /** R5 — a jump from another listed room is in flight to `sectorKey` (arming,
   *  locking on or running), so that sector must stay loaded and awake. */
  isJumpTarget(sectorKey: string): boolean {
    for (const { teleportRoom: room } of this.rooms.values()) if (room.teleporters.jumpsTo(sectorKey)) return true;
    return false;
  }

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

  /** Every built teleporter the owner has, in every registered sector and
   *  every cold one. */
  ownTeleporters(owner: string): TeleporterRef[] {
    const out: TeleporterRef[] = [];
    for (const [sectorKey, { teleportRoom: room }] of this.rooms) {
      for (const rec of room.ownTeleporters(owner)) if (rec.uid !== undefined) out.push({ sectorKey, uid: rec.uid, kind: rec.kind });
    }
    for (const [sectorKey, list] of this.cold) {
      if (this.rooms.has(sectorKey)) continue;
      for (const t of list) if (t.owner === owner && t.isConstructed) out.push({ sectorKey, uid: t.uid, kind: t.kind });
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
    this.cold.clear();
  }
}

let _broker: TeleportBroker | null = null;

/** The process-wide broker (created on first use). */
export function getTeleportBroker(): TeleportBroker {
  return (_broker ??= new TeleportBroker());
}
