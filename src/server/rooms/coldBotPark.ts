/**
 * Cold sectors C4 — AI ships leave a disposed sector as data and come back
 * when it is rebuilt. The directors already hold everything about their ships
 * outside the room (squads, AI mode, bounties, escort links; cargo is a
 * HoldStore row keyed by the bot id), and a dispose emits no death, so their
 * records survive. What dies with the room is the ship itself: its pose,
 * health, kind (the transit `BotCarry`), its elite tag and the faction it is
 * attributed to. A disposing room parks those here
 * (`LivingWorldBotHooks.parkBots`); the next room of that key takes them back
 * (`unparkBots`) with the same ids before it joins the room list, so the
 * directors find their ships where they left them.
 *
 * In memory only: a server restart re-spawns ships the way it always has
 * (each director's own restore).
 *
 * Lazy sectors S4 — a logged-off player's ship is an AI ship like any other
 * (owner, 2026-11-30: "players aren't special"): it parks here too, tagged
 * with its `owner`, keyed by its shipInstanceId, and fights the same dice.
 * Its record lives in the roster and the sector save, so a rebuilt room
 * restores it from the save and takes only its pose and hull from the park
 * (`SectorSnapshotRestore.settleParkedHull`).
 */
import type { BotCarry } from '../livingworld/botTypes.js';
import type { FactionId } from '../../shared-types/factions.js';
import { FLEET_ROUTE_MIN } from '../../shared-types/messages/fleetStatusMessages.js';
import type { FleetShipOrders } from '../fleet/fleetShipOrders.js';

export interface ParkedBot {
  botId: string;
  carry: BotCarry;
  /** Patrol attribution (`PatrolSubsystem.attachShip`), e.g. a flagship fleet. */
  factionId?: FactionId;
  /** The elite tag (`markElite`): name, boosted max hull, bounty. */
  elite?: { name: string; maxHealth: number; bounty: number };
  /** Lazy sectors S4 — a player-owned hull: its owner's playerId (the
   *  PLAYERS side in a dice fight); `botId` is its shipInstanceId. */
  owner?: string;
  /** Lazy sectors S4b — the hull's running fleet Move order: the stand-in
   *  flies it as a paced leg (`ColdSectorRoom`); the rebuilt room re-issues it
   *  (`settleParkedHull`), so one that arrived resumes its job from there. */
  moveTo?: { x: number; y: number; speed: number };
  /** Lazy sectors — a hull on fleet Patrol with no Move running: its route
   *  (packed x0, y0, x1, y1, ...) and the waypoint it was flying to. The
   *  stand-in loops it; the rebuilt room's Patrol mode comes from the save and
   *  resumes from the waypoint nearest the hull. */
  patrol?: { route: readonly number[]; idx: number };
}

/** A disposing room's hull on fleet Patrol (its route copied out of the
 *  reused orders record), or nothing for any other mode. */
export function patrolOf(o: FleetShipOrders | null): Pick<ParkedBot, 'patrol'> {
  if (o === null || o.mode !== 'patrol' || o.routeLen < FLEET_ROUTE_MIN) return {};
  return { patrol: { route: Array.from(o.route.subarray(0, o.routeLen * 2)), idx: o.routeIdx } };
}

const parked = new Map<string, ParkedBot[]>();

/** A disposing room parks its ships (replaces anything parked for the key). */
export function parkBots(sectorKey: string, bots: ParkedBot[]): void {
  if (bots.length === 0) parked.delete(sectorKey);
  else parked.set(sectorKey, bots);
}

/** How many AI drones a cold sector has parked (the galaxy map's drone
 *  count; player-owned hulls are not drones). */
export function parkedBotCount(sectorKey: string): number {
  let n = 0;
  for (const b of parked.get(sectorKey) ?? []) if (b.owner === undefined) n++;
  return n;
}

/** The rebuilt room takes its ships back (once; the park is then empty). */
export function takeParkedBots(sectorKey: string): ParkedBot[] {
  const bots = parked.get(sectorKey) ?? [];
  parked.delete(sectorKey);
  return bots;
}

/** Cold sectors C10a — one ship arrives in a cold sector (a convoy hauler
 *  entering it): added to its park, replacing a ship of the same id. */
export function parkBot(sectorKey: string, bot: ParkedBot): void {
  const list = (parked.get(sectorKey) ?? []).filter((b) => b.botId !== bot.botId);
  list.push(bot);
  parked.set(sectorKey, list);
}

/** A ship parked in a cold sector, or undefined. */
export function parkedBot(sectorKey: string, botId: string): ParkedBot | undefined {
  return parked.get(sectorKey)?.find((b) => b.botId === botId);
}

/** One ship leaves a cold sector's park (a hauler flying out); undefined when
 *  it is not there. */
export function takeParkedBot(sectorKey: string, botId: string): ParkedBot | undefined {
  const list = parked.get(sectorKey);
  const i = list?.findIndex((b) => b.botId === botId) ?? -1;
  if (list === undefined || i < 0) return undefined;
  const [bot] = list.splice(i, 1);
  if (list.length === 0) parked.delete(sectorKey);
  return bot;
}

/** Cold sectors C10c-2 — the ships parked in a cold sector, read in place
 *  (a dice fight writes their hull back to `carry`). */
export function parkedBots(sectorKey: string): readonly ParkedBot[] {
  return parked.get(sectorKey) ?? [];
}
