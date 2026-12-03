/**
 * Factions F4 M6 — a region power's border moved: the control meter flipped a
 * sector to or from one of the four powers (a push won, or a sector lost).
 * Every player hears of it as a `faction` world notice; flips between other
 * sides (players, robots, minor factions) stay quiet, as before.
 */
import { getFaction, getSector } from '../../core/galaxy/galaxy.js';
import { REGION_POWER_IDS } from '../../shared-types/factions.js';
import type { WorldNotice } from '../../shared-types/worldNotice.js';

const POWERS: ReadonlySet<string> = new Set(REGION_POWER_IDS);

const nameOf = (faction: string): string => getFaction(faction)?.displayName ?? faction;

/** The notice for sector `sectorKey` flipping `from` → `to`, or null when no power is involved. */
export function powerFlipNotice(sectorKey: string, from: string | null, to: string | null): WorldNotice | null {
  const sector = getSector(sectorKey)?.name ?? sectorKey;
  if (to !== null && POWERS.has(to)) return { type: 'world_notice', kind: 'faction', message: `${nameOf(to)} has taken ${sector}.` };
  if (from !== null && POWERS.has(from)) return { type: 'world_notice', kind: 'faction', message: `${nameOf(from)} has lost ${sector}.` };
  return null;
}
