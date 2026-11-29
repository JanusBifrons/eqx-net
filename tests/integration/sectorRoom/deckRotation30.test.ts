/**
 * Base platforms slice 15: a player's `place_structure` turns in 30° steps
 * (every room is a deck room). A 30° rot lands as rot 30 in the registry with
 * a body turned π/6 (the pose the swarm wire sends). The restore path
 * (`place()` from a saved row) keeps a 30° turn too, so a save loads facing
 * the same way.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { matchMaker } from 'colyseus';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { StructurePlacementSubsystem } from '../../../src/server/structures/StructurePlacementSubsystem.js';
import { DECK_TEST_OPTS } from '../../../src/server/rooms/testRooms/engineeringRooms.js';
import { freeOuterHex } from '../../../src/server/structures/deckScene.testutil.js';

function roomOf(roomId: string): SectorRoom {
  return matchMaker.getLocalRoomById(roomId) as unknown as SectorRoom;
}

describe('structure rotation in 30° steps (base platforms 15)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => {
    if (harness) await harness.cleanup();
  });

  async function placeSolarAt30() {
    harness = await bootSectorTestServer(structuredClone(DECK_TEST_OPTS) as Record<string, unknown>);
    const pilot = randomUUID();
    const cr = await harness.connectActive(pilot);
    const room = roomOf(cr.roomId);
    expect(room.state.deck).toBe(true);
    const internals = room._internals;
    const reg = internals.structureRegistry;
    // A free outer hex of the pilot's (-1, 0) plate (a player placement
    // off their own deck is refused).
    const at = freeOuterHex(reg, -1, 0);
    const before = new Set([...reg.all()].map((s) => s.id));
    cr.send('place_structure', { type: 'place_structure', kind: 'solar', x: at.x, y: at.y, rot: 30 });
    await harness.advance(400);
    const rec = [...reg.all()].find((s) => !before.has(s.id) && s.owner === pilot && s.kind === 'solar');
    expect(rec, 'the solar landed').toBeDefined();
    return { room, internals, rec: rec! };
  }

  it('rot 30 is kept and the body (wire pose) turns π/6', { timeout: 30_000 }, async () => {
    const { internals, rec } = await placeSolarAt30();
    expect(rec.rot).toBe(30);
    expect(internals.swarmPose(rec.id)!.angle).toBeCloseTo(Math.PI / 6, 4);
  });

  it('the restore path (place() with a saved rot) keeps 30°', { timeout: 30_000 }, async () => {
    const { room, internals } = await placeSolarAt30();
    const placement = (room as unknown as { structurePlacement: StructurePlacementSubsystem }).structurePlacement;
    const id = placement.place('restored-owner', 'solar', -3000, -3000, { rot: 30 });
    expect(id, 'restored solar placed').not.toBeNull();
    expect(internals.structureRegistry.get(id!)!.rot).toBe(30);
    expect(internals.swarmPose(id!)!.angle).toBeCloseTo(Math.PI / 6, 4);
  });
});
