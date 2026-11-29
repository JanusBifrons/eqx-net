/**
 * The room side of the teleport broker (plan soft-leaping-truffle v4, T3), in
 * its own file so the sector room list (`rooms/sectorRooms.ts`) can name it
 * without importing the broker. Re-exported from `TeleportBroker.ts`.
 */
import type { StorageService } from '../cargo/StorageService.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import type { TeleporterSubsystem } from '../structures/TeleporterSubsystem.js';
import type { FleetSavedShip, FleetSavedSquad } from '../fleet/fleetPersistence.js';

/** What the broker needs from a room. SectorRoom implements it. */
export interface TeleportRoom {
  readonly sectorKey: string | null;
  readonly teleporters: TeleporterSubsystem;
  readonly storage: StorageService;
  /** The built teleporter with this structure uid, or null. */
  teleporterByUid(uid: string): StructureRecord | null;
  /** The owner's built teleporters in this room (for the pairing list). */
  ownTeleporters(owner: string): StructureRecord[];
  /** v4 H — every structure in this room (link lookups). */
  structures(): Iterable<StructureRecord>;
  /** Who is on `from`'s pad right now (pad-local offsets). Both ends of
   *  a jump are collected BEFORE either is dispatched, so nobody rides twice. */
  collectRiders(from: StructureRecord): RiderBatch;
  /**
   * Send a collected batch to `toRoom`'s pad `to` (offsets turned into its frame). Pilots leave
   * by an instant transit; parked hulls are rebuilt on the far side; NPC bots
   * move through their director (a bot no director owns stays behind).
   */
  dispatchRiders(batch: RiderBatch, toRoom: TeleportRoom, to: StructureRecord): void;
  /** T4 — send a message to a player if they are in this room. */
  sendToPlayer(playerId: string, type: string, msg: unknown): boolean;
  /** True when a parked hull `shipInstanceId` can be rebuilt here right now
   *  (a free physics slot, and no ship with that id already in this room).
   *  The hand-off asks BEFORE it removes the hull at the source, so a hull
   *  that can't fit stays where it is and is never lost. */
  canReceiveHull(shipInstanceId: string): boolean;
  /** Rebuild a parked hull that rode a jump (teleporter or fleet warp) into
   *  this room. True when it is now here. */
  receiveLingeringHull(row: HandedOffHull): boolean;
  /** Re-form the squads whose members just arrived (`FleetCommandSubsystem.restoreSquads`). */
  receiveFleetSquads(rows: readonly FleetSavedSquad[]): void;
}

/**
 * A parked hull handed to another sector. The fleet fields are the AI pilot's
 * standing job (`FleetCommandSubsystem.exportShip`); the destination applies
 * the arrival rule (guard where it lands; stance and squad carry).
 */
export interface HandedOffHull extends FleetSavedShip {
  shipInstanceId: string;
  playerId: string;
  kind: string;
  x: number; y: number; vx: number; vy: number; angle: number; angvel: number;
  health: number;
  shieldDown: boolean;
  /** How it arrived: a fleet `warp` is nudged clear of what is already there;
   *  a `teleport` keeps its exact place on the pad. */
  arrival: 'warp' | 'teleport';
}

/** Everything on one pad at the swap, as offsets from the pad's centre in the
 *  pad's LOCAL frame (un-turned by its rotation; hull headings and velocities
 *  too), so the far pad's turn decides where each rider lands (S7). */
export interface RiderBatch {
  pilots: Array<{ playerId: string; dx: number; dy: number }>;
  hulls: Array<{
    shipInstanceId: string;
    playerId: string;
    kind: string;
    dx: number; dy: number; vx: number; vy: number; angle: number; angvel: number;
    health: number;
    shieldDown: boolean;
  }>;
  bots: Array<{ botId: string; dx: number; dy: number }>;
}
