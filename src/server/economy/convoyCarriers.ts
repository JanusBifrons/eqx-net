/**
 * Freight contracting (plan soft-leaping-truffle v4, phase C): which factions
 * a convoy hauler flies for, so a room can charge a raider standing with both.
 * Process-wide (the `ConvoyDirector` is), like the trade sink. Written when a
 * convoy launches, removed when it ends.
 *
 * Factions F5 C5 — the same record remembers the pilots who hit a company's
 * convoys (`noteConvoyAttacker`, from the room's hit report beside
 * `TradeSink.onHaulerDamaged`), by the faction that owns the goods (it posts
 * the bounty, owner 2026-12-03), with the game time of their last hit. It
 * outlives the convoy (a bounty can follow a raid that ended it). Memory
 * only: a restart forgets old raids.
 *
 * Factions F6 R5 — it remembers the raider BANDS that hit a company's
 * convoys too (`noteConvoyBand`), in their own record, apart from the pilots:
 * the bounty board is for pilots (`convoyRaidersOf` never lists a band).
 */
import type { FactionId } from '../../shared-types/factions.js';
import { gameNow } from '../time/gameTime.js';

export interface HaulerFactions {
  owner: FactionId;
  carrier: FactionId;
}

const HAULERS = new Map<string, HaulerFactions>();

export function registerConvoyHauler(haulerId: string, f: HaulerFactions): void {
  HAULERS.set(haulerId, f);
}

export function convoyHaulerFactions(haulerId: string): HaulerFactions | undefined {
  return HAULERS.get(haulerId);
}

export function forgetConvoyHauler(haulerId: string): void {
  HAULERS.delete(haulerId);
}

/** Goods-owner faction → pilot → game time of their last hit on its convoys. */
const RAIDERS = new Map<string, Map<string, number>>();

/** A pilot hit convoy hauler `haulerId` at `nowMs` (no-op for a hauler that
 *  isn't a convoy's). Galaxy game time (`gameNow`), like the faction turns
 *  that read it, never a sector's own clock. Steady state allocates nothing (#14). */
export function noteConvoyAttacker(haulerId: string, playerId: string, nowMs: number = gameNow()): void {
  const f = HAULERS.get(haulerId);
  if (f === undefined) return;
  let row = RAIDERS.get(f.owner);
  if (row === undefined) { row = new Map(); RAIDERS.set(f.owner, row); }
  row.set(playerId, nowMs);
}

/** The pilots who hit `owner`'s convoys at or after `sinceMs`, latest first. */
export function convoyRaidersOf(owner: string, sinceMs: number): string[] {
  const row = RAIDERS.get(owner);
  if (row === undefined) return [];
  return [...row].filter(([, t]) => t >= sinceMs).sort((a, b) => b[1] - a[1]).map(([p]) => p);
}

/** Forget one pilot's raids on `owner` (its bounty is posted). */
export function forgetConvoyRaider(owner: string, playerId: string): void {
  RAIDERS.get(owner)?.delete(playerId);
}

/** Goods-owner faction → raider band → game time of its last hit (F6 R5). */
const BANDS = new Map<string, Map<string, number>>();

/** A raider band's ship hit convoy hauler `haulerId` at `nowMs` (no-op for a
 *  hauler that isn't a convoy's). Steady state allocates nothing (#14). */
export function noteConvoyBand(haulerId: string, band: string, nowMs: number = gameNow()): void {
  const f = HAULERS.get(haulerId);
  if (f === undefined) return;
  let row = BANDS.get(f.owner);
  if (row === undefined) { row = new Map(); BANDS.set(f.owner, row); }
  row.set(band, nowMs);
}

/** The raider bands that hit `owner`'s convoys at or after `sinceMs`, latest first. */
export function convoyRaidBandsOf(owner: string, sinceMs: number): string[] {
  const row = BANDS.get(owner);
  if (row === undefined) return [];
  return [...row].filter(([, t]) => t >= sinceMs).sort((a, b) => b[1] - a[1]).map(([b]) => b);
}

/** Tests: start clean. */
export function clearConvoyHaulers(): void {
  HAULERS.clear();
  RAIDERS.clear();
  BANDS.clear();
}
