/**
 * Factions F5 C5 — a convoy remembers the pilots who hit it, by the faction
 * that owns its goods, through the room's existing hauler hit report; NPC
 * attackers and haulers that aren't a convoy's are not recorded, and the
 * memory outlives the convoy.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { clearConvoyHaulers, convoyRaidBandsOf, convoyRaidersOf, forgetConvoyHauler, forgetConvoyRaider, noteConvoyAttacker, registerConvoyHauler } from './convoyCarriers.js';
import { MINOR_FACTIONS } from '../../shared-types/factions.js';
import { RAID_PARTY_ID_PREFIX } from '../livingworld/raidParties.js';
import { RoomHitStanding, type RoomHitStandingHost } from '../rooms/features/hitStanding.js';
import { setTradeSink, type TradeSink } from './tradeSink.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import { CONVOY_HAULER_ID_PREFIX } from '../livingworld/directorBotIds.js';

const HAULER = `${CONVOY_HAULER_ID_PREFIX}t1`;
const OTHER_HAULER = `${CONVOY_HAULER_ID_PREFIX}t2`;

afterEach(() => { setTradeSink(null); clearConvoyHaulers(); });

function room(now: { t: number }, shipFactions: Record<string, string> = {}) {
  const damaged: Array<[string, string | null]> = [];
  setTradeSink({ onHaulerDamaged: (h: string, a: string | null) => damaged.push([h, a]), onRobotDamaged: () => undefined } as unknown as TradeSink);
  const structs = new Map<string, StructureRecord>([['pstruct-t1', { id: 'pstruct-t1', owner: 'bob' } as StructureRecord]]);
  const host = {
    swarmRegistry: { get: () => undefined },
    gameClock: { now: () => now.t },
    playerToSlot: () => new Map([['alice', 0], ['bob', 1]]),
    structureRegistry: () => ({ get: (id: string) => structs.get(id) }),
    shipFactionOf: (id: string) => shipFactions[id],
  } as unknown as RoomHitStandingHost;
  return { hs: new RoomHitStanding(host), damaged };
}

describe('convoy raiders (F5 C5)', () => {
  it('a pilot or their structure hitting a convoy is remembered by its goods\' owner, latest first', () => {
    const now = { t: 1000 };
    const { hs, damaged } = room(now);
    registerConvoyHauler(HAULER, { owner: 'kestrel', carrier: 'traders' });
    hs.noteEconomicHit(HAULER, 'alice');
    now.t = 2000;
    hs.noteEconomicHit(HAULER, 'pstruct-t1');
    expect(damaged.map(([, a]) => a), 'the existing report still runs').toEqual(['alice', 'bob']);
    expect(convoyRaidersOf('kestrel', 0).sort(), 'galaxy game time').toEqual(['alice', 'bob']);
    noteConvoyAttacker(HAULER, 'alice', 9e15);
    expect(convoyRaidersOf('kestrel', 0), 'latest first').toEqual(['alice', 'bob']);
    expect(convoyRaidersOf('kestrel', 8e15)).toEqual(['alice']);
    expect(convoyRaidersOf('traders', 0), 'the carrier does not post the bounty').toEqual([]);
    forgetConvoyHauler(HAULER);
    expect(convoyRaidersOf('kestrel', 0), 'outlives the convoy').toEqual(['alice', 'bob']);
    forgetConvoyRaider('kestrel', 'alice');
    expect(convoyRaidersOf('kestrel', 0)).toEqual(['bob']);
  });

  it('an NPC attacker, or a hauler that is no convoy\'s, is not recorded', () => {
    const { hs } = room({ t: 5 });
    hs.noteEconomicHit(OTHER_HAULER, 'alice');
    registerConvoyHauler(HAULER, { owner: 'kestrel', carrier: 'kestrel' });
    hs.noteEconomicHit(HAULER, 'swarm-77');
    expect(convoyRaidersOf('kestrel', 0)).toEqual([]);
  });

  it('F6 R5: a raider band ship hitting a convoy is remembered as the band, apart from the pilots (never on the bounty list)', () => {
    const band = MINOR_FACTIONS.find((f) => f.specialty === 'raider')!.id;
    const raider = `${RAID_PARTY_ID_PREFIX}${band}-0-0`;
    const now = { t: 1000 };
    const { hs, damaged } = room(now, { [raider]: band, 'flagship-0-lead': 'kestrel-power' });
    registerConvoyHauler(HAULER, { owner: 'kestrel', carrier: 'kestrel' });
    hs.noteEconomicHit(HAULER, raider);
    hs.noteEconomicHit(HAULER, 'flagship-0-lead');
    expect(damaged.map(([, a]) => a), 'the existing report still runs (an NPC attacker)').toEqual([null, null]);
    expect(convoyRaidBandsOf('kestrel', 0), 'only a raider band is remembered').toEqual([band]);
    expect(convoyRaidersOf('kestrel', 0), 'the pilot list never holds a band').toEqual([]);
    expect(convoyRaidBandsOf('kestrel', 9e15), 'galaxy game time: older hits drop out').toEqual([]);
    hs.noteEconomicHit(OTHER_HAULER, raider);
    expect(convoyRaidBandsOf('kestrel', 0), 'a hauler on no convoy: not recorded').toEqual([band]);
  });
});
