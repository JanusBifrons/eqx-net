/**
 * Factions F4 M5 — the control meter in an unloaded sector: it holds while
 * nothing but ordinary parked ships are there, and steps once a power's
 * capital fleet sits there (counting every parked ship and structure, as a
 * loaded room would), so a fleet in an unloaded neutral sector can take it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { isNeutralSector } from '../../core/galaxy/control.js';
import { RobotTerritory } from '../livingworld/RobotTerritory.js';
import type { LivingWorldRoom } from '../livingworld/LivingWorldRoom.js';
import { FLAGSHIP_BOT_ID_PREFIX } from '../livingworld/directorBotIds.js';
import { parkBot, takeParkedBots, type ParkedBot } from './coldBotPark.js';
import { coldLiveCounts } from './coldLiveCounts.js';

const NEUTRAL = GALAXY_SECTORS.find((s) => isNeutralSector(s.key))!.key;
const P = 'azure-deep';

const ship = (botId: string, factionId?: string): ParkedBot => ({ botId, factionId: factionId as never, carry: { kind: 'light-cruiser', health: 100, x: 0, y: 0 } as never });

afterEach(() => { takeParkedBots(NEUTRAL); });

describe('the control meter in an unloaded sector (F4 M5)', () => {
  it('counts nothing without a capital fleet; with one, every parked ship and structure', () => {
    const owners = new Map([['npc:traders:b0', 3]]);
    expect(coldLiveCounts([ship('patrol-1', P)], owners).byFaction).toBeUndefined();
    const c = coldLiveCounts([ship(`${FLAGSHIP_BOT_ID_PREFIX}${P}-0`, P), ship(`${FLAGSHIP_BOT_ID_PREFIX}${P}-1`, P), ship('patrol-1', 'traders')], owners);
    expect(c.byFaction?.get(P)).toEqual({ ships: 2, structures: 0 });
    expect(c.byFaction?.get('traders')).toEqual({ ships: 1, structures: 3 });
    expect(c.structures).toBe(3);
  });

  it('a power\'s fleet parked in an unloaded neutral sector takes it; without the fleet the meter holds', () => {
    // The stand-in's meter hook, over the real park (as ColdSectorRoom does).
    const bus = new Bus();
    const room = { eventBus: () => bus, playerCount: () => 0, hasFreeSlot: () => false, liveCounts: () => coldLiveCounts(parkedOf(), new Map()) } as unknown as LivingWorldRoom;
    const parked: ParkedBot[] = [];
    const parkedOf = (): readonly ParkedBot[] => parked;
    const clock = { now: 0 };
    const t = new RobotTerritory(new Map([[NEUTRAL, room]]), () => new Map(), { nowMs: () => clock.now, nexusSector: '__none__' });
    t.start();
    const run = (s: number): void => { for (let i = 0; i < s; i++) { clock.now += 1000; t.tick(clock.now); } };
    parked.push(ship('patrol-9', P));
    run(600);
    expect(t.sectorOwner(NEUTRAL), 'no fleet: the meter holds').toBeNull();
    for (let i = 0; i < 4; i++) parked.push(ship(`${FLAGSHIP_BOT_ID_PREFIX}${P}-${i}`, P));
    run(600);
    expect(t.sectorOwner(NEUTRAL)?.factionId).toBe(P);
    t.stop();
    // The real park feeds the same counts.
    parkBot(NEUTRAL, ship(`${FLAGSHIP_BOT_ID_PREFIX}${P}-0`, P));
    expect(coldLiveCounts(takeParkedBots(NEUTRAL), new Map()).byFaction?.get(P)?.ships).toBe(1);
  });
});
