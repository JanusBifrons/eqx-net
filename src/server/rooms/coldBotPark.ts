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
 */
import type { BotCarry } from '../livingworld/botTypes.js';
import type { FactionId } from '../../shared-types/factions.js';

export interface ParkedBot {
  botId: string;
  carry: BotCarry;
  /** Patrol attribution (`PatrolSubsystem.attachShip`), e.g. a flagship fleet. */
  factionId?: FactionId;
  /** The elite tag (`markElite`): name, boosted max hull, bounty. */
  elite?: { name: string; maxHealth: number; bounty: number };
}

const parked = new Map<string, ParkedBot[]>();

/** A disposing room parks its ships (replaces anything parked for the key). */
export function parkBots(sectorKey: string, bots: ParkedBot[]): void {
  if (bots.length === 0) parked.delete(sectorKey);
  else parked.set(sectorKey, bots);
}

/** How many ships a cold sector has parked (the galaxy map's drone count). */
export function parkedBotCount(sectorKey: string): number {
  return parked.get(sectorKey)?.length ?? 0;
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
