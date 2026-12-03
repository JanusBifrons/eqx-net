/**
 * Factions F4 M6 — a power's push: its capital fleet crosses into a neutral
 * sector next to the one it guards and stays there about 10 game minutes, so
 * its ships count on that sector's control meter (loaded or not, M5). If
 * nobody contests it, the power takes the sector and the border moves. The
 * order is the fleet's own state (`FlagshipDirector`, saved with the fleet):
 * while it runs, the fleet heads for the target instead of home and, once
 * there, stays (no re-home, no hop) until the order ends; then the fleet's
 * usual rules take over (home if the sector is still not its power's).
 *
 * Neutral only (owner 2026-12-03): a sector nobody holds on the live meter.
 */
import { getSector } from '../../core/galaxy/galaxy.js';

/** Once in the target, the fleet stays this long (game ms). */
export const PUSH_DWELL_MS = 10 * 60_000;
/** The fleet must reach the target within this long, else the order lapses. */
export const PUSH_REACH_MS = 10 * 60_000;

export interface FleetPush {
  /** The neutral sector to take. */
  target: string;
  /** The order lapses at this game time (reach deadline, then dwell end). */
  untilMs: number;
  /** In the target (its dwell is running). */
  arrived: boolean;
}

/** The order while it runs (null once lapsed or none). */
export function activePush(p: FleetPush | null, nowMs: number): FleetPush | null {
  return p !== null && nowMs < p.untilMs ? p : null;
}

/** The neutral neighbours of `from` a fleet there could push into (map
 *  order), among the sectors the director knows (`known`). */
export function pushTargets(from: string, known: (key: string) => boolean, holderOf: (key: string) => string | null): string[] {
  const out: string[] = [];
  for (const n of getSector(from)?.neighbours ?? []) if (known(n) && holderOf(n) === null) out.push(n);
  return out;
}

/** The new order for target `target` at `nowMs`. */
export function newPush(target: string, nowMs: number): FleetPush {
  return { target, untilMs: nowMs + PUSH_REACH_MS, arrived: false };
}

/** The fleet crossed into `sectorKey`: when that is the target, its dwell starts. */
export function pushArrived(p: FleetPush | null, sectorKey: string, nowMs: number): boolean {
  if (p === null || p.target !== sectorKey) return false;
  p.arrived = true;
  p.untilMs = nowMs + PUSH_DWELL_MS;
  return true;
}
