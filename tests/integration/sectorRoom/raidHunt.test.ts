/**
 * Factions F6 R5 in a real room: a raid party lying in wait hunts a company
 * convoy hauler (`RaidParties.huntStep`: `markBotHostileToShip` + `goTo`) and
 * its gunships, flown by their own AI pilots, kill it: the hunt's whole path
 * (brain hostility → lock → fire → damage), not a mock. The R8 stills run
 * measured why live raids missed (the hauler left before the party reached
 * it); this locks that the hit itself works.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { MINOR_FACTIONS } from '../../../src/shared-types/factions.js';
import { RaidParties } from '../../../src/server/livingworld/raidParties.js';
import type { SpecialsRoom } from '../../../src/server/livingworld/LivingWorldRoom.js';

const SECTOR = 'sol-prime';
const HAULER = 'hauler-convoy-raidhunt';

describe('SectorRoom integration — a raid party kills a convoy hauler (F6 R5)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => { if (harness) await harness.cleanup(); });

  it('two gunships lying in wait hunt the hauler down', async () => {
    harness = await bootSectorTestServer({ sectorKey: SECTOR, droneCount: 0, testMode: true, asteroidConfig: [], defaultSpawnX: 20_000, defaultSpawnY: 20_000 });
    await harness.connectActive(randomUUID());
    const room = harness.getServerRoom()!;
    const band = MINOR_FACTIONS.find((f) => f.specialty === 'raider')!.id;
    const parties = new RaidParties(new Map([[SECTOR, room as unknown as SpecialsRoom]]));
    expect(parties.launch(band, SECTOR, ['gunship', 'gunship'], 0, 0, SECTOR), 'home === goal: lies in wait at once').toBe(true);
    expect(room.spawnLivingWorldBot({ botId: HAULER, kind: 'trader-hauler', x: 900, y: 0 })).toBe(true);
    parties.hunt = { preyIn: (k, b) => (k === SECTOR && b === band && room.getBotPose(HAULER) ? [HAULER] : []) };
    const start = room._internals.swarmHealth.get(HAULER)!;
    let t = 0;
    for (let s = 0; s < 180 && room.getBotPose(HAULER) !== null; s++) {
      parties.tick(t += 500);
      await harness.advance(500);
    }
    expect(start).toBeGreaterThan(0);
    expect(room.getBotPose(HAULER), 'the hauler is dead within 90 s').toBeNull();
    expect(parties.partyOf(band)?.ships, 'both raiders still flying').toHaveLength(2);
  }, 300_000);
});
