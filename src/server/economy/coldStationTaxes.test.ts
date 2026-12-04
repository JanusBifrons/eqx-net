/**
 * Factions plan F2c — an unloaded sector's NPC bases keep paying station
 * taxes at the rate they pay when loaded; a player's modules (they need
 * goods) and unbuilt ones pay nothing.
 */
import { describe, expect, it } from 'vitest';
import { npcOwner } from '../../shared-types/relations.js';
import { RECIPES } from '../../shared-types/recipes.js';
import { coldNoteOf, parseColdNote } from '../rooms/sectorColdNote.js';
import { SANDBOX_SECTOR_KEY } from '../rooms/sealedSectors.js';
import { ColdStationTaxes, coldTaxesOf, type ColdTaxSector } from './coldStationTaxes.js';
import { stationTaxPerSec, type StationTaxPayees } from './stationTaxes.js';

const HAB = 300 / RECIPES.habitat_upkeep.cyclePulses;
const TOWER = 800 / RECIPES.tower_upkeep.cyclePulses;

function payees(): StationTaxPayees & { factions: Map<string, number>; players: Map<string, number> } {
  const factions = new Map<string, number>();
  const players = new Map<string, number>();
  return {
    factions, players,
    creditPlayer: (p, n) => { players.set(p, (players.get(p) ?? 0) + n); },
    creditFaction: (f, n) => { factions.set(f, (factions.get(f) ?? 0) + n); },
  };
}

describe('cold-sector station taxes (factions F2c)', () => {
  it('the unload note carries each NPC owner\'s rate from its built habitats and towers', () => {
    expect(stationTaxPerSec('habitat_module')).toBeCloseTo(HAB);
    expect(stationTaxPerSec('tower_module')).toBeCloseTo(TOWER);
    expect(stationTaxPerSec('smelter')).toBe(0);
    const core = npcOwner('core', 'b0');
    const note = coldNoteOf([
      { kind: 'habitat_module', owner: core, isConstructed: true },
      { kind: 'habitat_module', owner: core, isConstructed: true },
      { kind: 'tower_module', owner: core, isConstructed: true },
      { kind: 'habitat_module', owner: core, isConstructed: false },
      { kind: 'smelter', owner: core, isConstructed: true },
      { kind: 'habitat_module', owner: 'player-1', isConstructed: true },
    ], undefined);
    expect(note.taxes).toHaveLength(1);
    expect(note.taxes![0]![0]).toBe(core);
    expect(note.taxes![0]![1]).toBeCloseTo(2 * HAB + TOWER);
    // Saved and read back; a sector with no taxes carries no field.
    expect(parseColdNote(JSON.parse(JSON.stringify(note)))?.taxes).toEqual(note.taxes);
    expect(coldNoteOf([{ kind: 'smelter', owner: core, isConstructed: true }], undefined).taxes).toBeUndefined();
    expect(parseColdNote({ owners: [], teleporters: [], taxes: [['x', -1]] })).toBeNull();
  });

  it('pays the loaded rate on the galaxy tick, whole credits, no back pay', () => {
    const to = payees();
    const sectors = new Map<string, ColdTaxSector>([
      ['g-1-1', { taxes: coldTaxesOf([[npcOwner('core', 'b0'), 2 * HAB + TOWER], [npcOwner('traders', 'hub'), HAB]]) }],
      [SANDBOX_SECTOR_KEY, { taxes: coldTaxesOf([[npcOwner('core', 'sb'), 100]]) }],
    ]);
    const taxes = new ColdStationTaxes(() => sectors, to, 60_000);
    taxes.tick(1_000); // first sight: the clock starts, nothing paid
    expect(to.factions.size).toBe(0);
    taxes.tick(30_000); // inside the period: nothing
    expect(to.factions.size).toBe(0);
    let t = 1_000;
    for (let i = 0; i < 10; i++) { t += 60_000; taxes.tick(t); }
    const secs = (t - 1_000) / 1000;
    // The fraction carries: ten minutes pays the rate to within one credit.
    expect(to.factions.get('core')).toBeGreaterThan((2 * HAB + TOWER) * secs - 1);
    expect(to.factions.get('core')).toBeLessThanOrEqual((2 * HAB + TOWER) * secs);
    expect(to.factions.get('traders')).toBe(Math.floor(HAB * secs));
    expect(Number.isInteger(to.factions.get('core'))).toBe(true);
    // The sealed sandbox never mints credits.
    expect(to.players.size).toBe(0);
    expect([...to.factions.keys()].sort()).toEqual(['core', 'traders']);
  });
});
