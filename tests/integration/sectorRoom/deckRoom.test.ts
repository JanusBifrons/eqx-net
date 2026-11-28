/**
 * `?room=deck` (base-platforms prototype): boots the EXACT options the server
 * registers. The room's synced `deck` flag is on (and reaches the joining
 * client in its state, invariant 16), and the first joiner owns the laid deck
 * base: the Capital anchoring the origin plate, cabled to the next plate's
 * Connector. A room without the option keeps it off.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { matchMaker } from 'colyseus';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { DECK_TEST_OPTS } from '../../../src/server/rooms/testRooms/engineeringRooms.js';

function roomOf(roomId: string): SectorRoom {
  return matchMaker.getLocalRoomById(roomId) as unknown as SectorRoom;
}

describe('deck room flag', () => {
  let harness: SectorTestHarness;
  afterEach(async () => {
    if (harness) await harness.cleanup();
  });

  it('the deck room has deck on, and the joiner owns the laid deck base', { timeout: 30_000 }, async () => {
    harness = await bootSectorTestServer(structuredClone(DECK_TEST_OPTS) as Record<string, unknown>);
    const pilot = randomUUID();
    const cr = await harness.connectActive(pilot);
    const room = roomOf(cr.roomId);
    expect(room.state.deck).toBe(true);
    expect((cr.state as unknown as { deck?: boolean }).deck, 'client state carries the flag').toBe(true);
    const mine = [...room._internals.structureRegistry.all()].filter((s) => s.owner === pilot);
    const cap = mine.filter((s) => s.kind === 'capital' && s.isConstructed);
    expect(cap.length).toBe(1);
    const conn = mine.filter((s) => s.kind === 'connector');
    expect(conn.length).toBe(1);
    // The Capital anchors the origin plate; the deck link rule cables it to
    // the next plate's Connector.
    expect(cap[0]!.x).toBe(0);
    expect(cap[0]!.y).toBe(0);
    const links = room._internals.structureRegistry.adjacencyMap().get(conn[0]!.id) ?? [];
    expect(links.some((c) => c.getOtherNode(conn[0]!.id) === cap[0]!.id), 'connector cabled to the Capital').toBe(true);
  });

  it('a room without the option keeps deck off', { timeout: 30_000 }, async () => {
    harness = await bootSectorTestServer({ testMode: true, asteroidConfig: [], droneCount: 0 });
    const cr = await harness.connectActive(randomUUID());
    expect(roomOf(cr.roomId).state.deck).toBe(false);
    expect((cr.state as unknown as { deck?: boolean }).deck).toBe(false);
  });

  it('deck is ignored outside testMode (create options are client-suppliable)', { timeout: 30_000 }, async () => {
    harness = await bootSectorTestServer({ deck: true, testMode: false, asteroidConfig: [], droneCount: 0 });
    const cr = await harness.connectActive(randomUUID());
    expect(roomOf(cr.roomId).state.deck).toBe(false);
  });
});
