/**
 * Sealed sectors (docs/features/sandbox.md): rooms whose ships, holds and
 * credits never reach the real game. One predicate, shared by the roster
 * (reuse-recent, Hangar list, boot purge), exits (warp, teleport) and payouts.
 */

/** The sandbox room's sector key (`?room=sandbox`). */
export const SANDBOX_SECTOR_KEY = 'sandbox';

/** The battle scenario rooms (`?room=battle-*`, battleRooms.ts): sealed, so
 *  their scripted fleets (roster rows owned by the pilot) never reach the real
 *  hangar. Room name = sector key. */
export const BATTLE_SECTOR_KEYS = [
  'battle-capitals',
  'battle-caps-vs-subcaps',
  'battle-subcaps-vs-caps',
  'battle-subcaps',
  'battle-mixed',
  'battle-railguns',
  'battle-railguns-close',
  'battle-missile-storm',
  'battle-missile-storm-swarm',
  'battle-cruise-strike',
  'battle-cruise-strike-cruiser',
] as const;
export type BattleSectorKey = typeof BATTLE_SECTOR_KEYS[number];

const SEALED: ReadonlySet<string> = new Set([SANDBOX_SECTOR_KEY, ...BATTLE_SECTOR_KEYS]);

/** Is `sectorKey` a sealed sector? Null / undefined (no sector) = not sealed. */
export function isSealedSectorKey(sectorKey: string | null | undefined): boolean {
  return sectorKey != null && SEALED.has(sectorKey);
}

/** Exits: does a hop from `from` to `to` cross a seal? Warp, fleet warp and
 *  a teleporter (pairing, cargo swap, riders) all refuse it, both ways. */
export function crossesSeal(from: string | null | undefined, to: string | null | undefined): boolean {
  return from !== to && (isSealedSectorKey(from) || isSealedSectorKey(to));
}

/** Payouts: may a room in `sectorKey` move real credits (taxes, bounties,
 *  trader sales, tolls)? A sealed room pays and charges nothing. */
export function paysRealCredits(sectorKey: string | null | undefined): boolean {
  return !isSealedSectorKey(sectorKey);
}
