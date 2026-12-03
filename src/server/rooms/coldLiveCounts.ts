/**
 * Factions F4 M5 — the control meter in an unloaded sector. A cold sector's
 * meter stands still (its stand-in had no counts) EXCEPT while a power's
 * capital fleet sits there: then the stand-in counts the sector the way a
 * loaded room does (`sectorLiveCounts`) — every parked ship for its patrol
 * faction (else its owner, else its kind's allegiance) and every structure
 * for its owner's faction (the unload note's per-owner tally) — so a fleet
 * pushed into an unloaded neutral sector can win it, and anyone's bases there
 * still weigh against it. Read on the control tick (~1.5 s), never the loop.
 */
import { allegianceOfKind } from '../../shared-types/shipKinds.js';
import { parseOwner } from '../../shared-types/relations.js';
import { tallyFaction, type FactionPresenceMap } from '../livingworld/factionPresence.js';
import type { SectorLiveCounts } from '../livingworld/LivingWorldRoom.js';
import { isFlagshipBotId } from '../livingworld/directorBotIds.js';
import type { ParkedBot } from './coldBotPark.js';

/** No fleet here: nothing counts, the meter holds (as every cold sector did). */
const STILL: SectorLiveCounts = { players: 0, enemies: 0, neutrals: 0, structures: 0 };

/** The counts for a cold sector holding `parked` ships and `owners`
 *  (structures per owner string). */
export function coldLiveCounts(parked: readonly ParkedBot[], owners: ReadonlyMap<string, number>): SectorLiveCounts {
  if (!parked.some((b) => isFlagshipBotId(b.botId))) return STILL;
  const byFaction: FactionPresenceMap = new Map();
  for (const b of parked) tallyFaction(byFaction, b.factionId ?? b.owner ?? allegianceOfKind(b.carry.kind), 'ships');
  let structures = 0;
  let playerStructures = 0;
  for (const [owner, n] of owners) {
    const o = parseOwner(owner);
    structures += n;
    if (o.kind === 'player') playerStructures += n;
    for (let i = 0; i < n; i++) tallyFaction(byFaction, o.faction, 'structures');
  }
  return { players: 0, enemies: 0, neutrals: parked.length, structures, playerStructures, byFaction };
}
