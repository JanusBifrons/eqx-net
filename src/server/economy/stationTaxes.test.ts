/**
 * Factions plan F2b — station taxes pay the base's owner: a player's wallet
 * or an NPC faction's treasury; wild, ownerless and sandbox bases pay nobody.
 */
import { describe, expect, it } from 'vitest';
import { npcOwner, unownedOwner } from '../../shared-types/relations.js';
import { SANDBOX_SECTOR_KEY } from '../rooms/sealedSectors.js';
import { payNpcOwner, payStationTaxes, type StationTaxPayees } from './stationTaxes.js';

function payees(): StationTaxPayees & { players: Map<string, number>; factions: Map<string, number> } {
  const players = new Map<string, number>();
  const factions = new Map<string, number>();
  return {
    players, factions,
    creditPlayer: (p, n) => { players.set(p, (players.get(p) ?? 0) + n); },
    creditFaction: (f, n) => { factions.set(f, (factions.get(f) ?? 0) + n); },
  };
}

describe('station taxes (factions F2b)', () => {
  it('an NPC base pays its owner faction, a player base its owner', () => {
    const to = payees();
    payStationTaxes(npcOwner('core', 'b0'), 300, 'g-1-1', to);
    payStationTaxes(npcOwner('core', 'b1'), 800, 'g-1-1', to);
    payStationTaxes(npcOwner('traders', 'hub'), 300, 'g-1-1', to);
    payStationTaxes('player-1', 300, 'g-1-1', to);
    expect(to.factions).toEqual(new Map([['core', 1100], ['traders', 300]]));
    expect(to.players).toEqual(new Map([['player-1', 300]]));
  });

  it('wild sides, ownerless bases and the sandbox pay nobody', () => {
    const to = payees();
    payStationTaxes(npcOwner('robots', 'b0'), 300, 'g-1-1', to);
    payStationTaxes(npcOwner('drones'), 300, 'g-1-1', to);
    payStationTaxes(npcOwner('ancients', 'gate'), 300, 'g-1-1', to);
    payStationTaxes(unownedOwner('b9'), 300, 'g-1-1', to);
    payStationTaxes('', 300, 'g-1-1', to);
    payStationTaxes(npcOwner('core', 'b0'), 300, SANDBOX_SECTOR_KEY, to);
    payStationTaxes('player-1', 300, SANDBOX_SECTOR_KEY, to);
    payStationTaxes(npcOwner('core', 'b0'), 0, 'g-1-1', to);
    expect(to.factions.size + to.players.size).toBe(0);
  });

  it('a dock buy pays only an NPC owner faction (F2d)', () => {
    const to = payees();
    expect(payNpcOwner(npcOwner('core', 'b0'), 120, 'g-1-1', to.creditFaction)).toBe(true);
    expect(payNpcOwner('player-1', 120, 'g-1-1', to.creditFaction)).toBe(false);
    expect(payNpcOwner(npcOwner('robots', 'b0'), 120, 'g-1-1', to.creditFaction)).toBe(false);
    expect(payNpcOwner(npcOwner('core', 'b0'), 120, SANDBOX_SECTOR_KEY, to.creditFaction)).toBe(false);
    expect(to.factions).toEqual(new Map([['core', 120]]));
    expect(to.players.size).toBe(0);
  });
});
