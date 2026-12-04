/**
 * Sensors S12: a room's galaxy-map counts as ONE side knows them (the galaxy
 * feed by side). Walks the same entities, with the same liveness predicates, as
 * `SensorSubsystem.beat` lists, and asks the room's picture about each: own and
 * allied always count; anything else only while the side SEES or sees FADING it;
 * a broadcasting main building (S9) is KNOWN to everyone. Read at most once per
 * side per feed window (`GalaxyFeed`), never on the 60 Hz loop.
 * Guide: docs/architecture/sensors.md "S12 galaxy feed by side".
 */
import { isLingeringHull, isPilotedActive } from '../../core/entity/shipLiveness.js';
import { parseOwner } from '../../shared-types/relations.js';
import { allegianceOfKind } from '../../shared-types/shipKinds.js';
import { SWARM_KIND_DRONE } from '../../shared-types/swarmWireFormat.js';
import { isBroadcastingBase } from '../../shared-types/sensors/baseBroadcast.js';
import type { SwarmEntityRegistry } from '../net/SwarmEntityRegistry.js';
import type { StructureRegistry } from '../structures/StructureRegistry.js';

/** The slice of `SensorHost` (`rooms/SensorSubsystem.ts`) the count reads;
 *  declared here so the two files do not import each other. */
export interface SideCountHost {
  playerToSlot(): ReadonlyMap<string, number>;
  getActiveShip(playerId: string): { alive: boolean; isActive: boolean; playerId: string } | undefined;
  lingeringSlots(): ReadonlyMap<string, number>;
  ship(shipKey: string): { alive: boolean; isActive: boolean; playerId: string } | undefined;
  swarmRegistry: Pick<SwarmEntityRegistry, 'all'>;
  structureRegistry: Pick<StructureRegistry, 'all'>;
  patrolFactionOf(droneId: string): string | undefined;
}

/** The side of a viewer who is not logged in: owns nothing, sees only what is KNOWN. */
export const NO_SIDE = '';

/** One room's counts for one side (`SectorLiveState`'s shape, drones unsplit). */
export interface SideSectorCounts {
  /** Active pilot hulls (`isPilotedActive`), as `sectorLiveCounts.players`. */
  players: number;
  /** NPC drones; the feed splits them into enemies and neutrals. */
  drones: number;
  structures: number;
  /** The side has something of its own (or an ally's) here: an eye on the
   *  sector, so it knows about the fighting and a capital sighted here. */
  here: boolean;
}

/** What the count asks of the room's picture. */
export interface SideKnowledge {
  /** `side` is `owner` (a side string) or allied with it. */
  isFriend(side: string, owner: string): boolean;
  /** `side` SEES or sees FADING picture id `id`. */
  sees(side: string, id: string): boolean;
}

/** Count what `side` knows in the room behind `h`. Allocates only the result. */
export function sectorSideCounts(h: SideCountHost, k: SideKnowledge, side: string): SideSectorCounts {
  const out: SideSectorCounts = { players: 0, drones: 0, structures: 0, here: false };
  const anon = side === NO_SIDE;
  // Covers ACTIVE pilot hulls (isPilotedActive), as `sectorLiveCounts` does.
  for (const [pid] of h.playerToSlot()) {
    const ship = h.getActiveShip(pid);
    if (ship === undefined || !isPilotedActive(ship)) continue;
    const owner = parseOwner(ship.playerId || pid).faction;
    if (!anon && k.isFriend(side, owner)) { out.players++; out.here = true; }
    else if (!anon && k.sees(side, pid)) out.players++;
  }
  // Lingering hulls are not counted on the map (as today), but are an eye.
  if (!anon && !out.here) {
    for (const [key] of h.lingeringSlots()) {
      const ship = h.ship(key);
      if (ship !== undefined && isLingeringHull(ship) && k.isFriend(side, parseOwner(ship.playerId || key).faction)) { out.here = true; break; }
    }
  }
  for (const rec of h.swarmRegistry.all()) {
    if (rec.kind !== SWARM_KIND_DRONE) continue;
    const owner = h.patrolFactionOf(rec.id) ?? allegianceOfKind(rec.shipKind);
    if (!anon && k.isFriend(side, owner)) { out.drones++; out.here = true; }
    else if (!anon && k.sees(side, rec.id)) out.drones++;
  }
  for (const rec of h.structureRegistry.all()) {
    const owner = parseOwner(rec.owner).faction;
    if (!anon && k.isFriend(side, owner)) { out.structures++; out.here = true; }
    else if (isBroadcastingBase(rec.kind, rec.broadcastOff) || (!anon && k.sees(side, rec.id))) out.structures++;
  }
  return out;
}
