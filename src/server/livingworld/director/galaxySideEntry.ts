/**
 * Sensors S12: one sector's galaxy-feed entry as one side knows it, built from
 * the shared entry (`GalaxyStatsView`) and that side's counts. A loaded room
 * with the `sensors` switch on answers with its picture (`sideCounts`); an
 * unloaded one has no picture, so a side knows only its own buildings and the
 * broadcasting bases (S9, KNOWN to everyone). The drones keep the shared wave
 * split, capped at what the side knows. Fighting and a capital sighted there
 * show only to a side with an eye in the sector. Name, owner, control, elite
 * and world event are public (the map colours and the Contracts board).
 * Guide: docs/architecture/sensors.md "S12 galaxy feed by side".
 */
import { parseOwner } from '../../../shared-types/relations.js';
import type { SectorLiveState } from '../../../shared-types/galaxySnapshot.js';
import { NO_SIDE, type SideSectorCounts } from '../../sensors/sideCounts.js';
import type { ColdSector } from './coldSectorSummary.js';

/** The shared entry, re-counted for one side. */
export function sideEntryOf(shared: SectorLiveState, c: SideSectorCounts): SectorLiveState {
  const enemies = Math.min(shared.enemies, c.drones);
  const e: SectorLiveState = { ...shared, players: c.players, enemies, neutrals: c.drones - enemies, structures: c.structures };
  if (!c.here) {
    e.recentCombat = null;
    e.capital = null;
  }
  return e;
}

/** An unloaded sector's counts for `side`: its own buildings (by the saved
 *  note's owners) plus one per broadcasting base of anyone else. */
export function coldSideCounts(c: ColdSector, side: string): SideSectorCounts {
  let structures = 0;
  let here = false;
  if (side !== NO_SIDE) {
    for (const [owner, n] of c.owners) {
      if (parseOwner(owner).faction !== side) continue;
      structures += n;
      here = true;
    }
  }
  for (const owner of c.broadcast) if (side === NO_SIDE || parseOwner(owner).faction !== side) structures++;
  return { players: 0, drones: 0, structures, here };
}
