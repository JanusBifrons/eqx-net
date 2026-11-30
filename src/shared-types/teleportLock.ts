/**
 * Teleporter roles R5 — "Locking on": a jump between sectors keeps charging
 * until the far sector is loaded and awake. The pad's row carries the far
 * sector while it waits (`tpLockOn`: its index in `GALAXY_SECTORS` + 1, 0 =
 * not waiting), so the panel can name it (#16: from the snapshot). Both
 * sides read the words from here (#15).
 */
import { GALAXY_SECTORS } from '../core/galaxy/galaxy.js';

const SECTOR_CODE = new Map<string, number>();
for (let i = 0; i < GALAXY_SECTORS.length; i++) SECTOR_CODE.set(GALAXY_SECTORS[i]!.key, i + 1);

/** The far sector as a `tpLockOn` value (0: unknown or not a galaxy sector). */
export function encodeLockOn(sectorKey: string): number {
  return SECTOR_CODE.get(sectorKey) ?? 0;
}

/** The far sector's name for a `tpLockOn` value. */
export function lockOnSectorName(code: number): string {
  return GALAXY_SECTORS[code - 1]?.name ?? 'the far sector';
}

/** The panel's status while a jump waits for its far sector. */
export function lockingOnText(sectorName: string): string {
  return `Locking on to ${sectorName}…`;
}

/** The HUD notice when a jump gives up waiting. */
export function lockFailedText(sectorName: string): string {
  return `Couldn't lock on to ${sectorName}. Jump cancelled.`;
}
