/**
 * Build mirror (base loop job 4A): a structure placed with `mirror: true`
 * through the real `place_structure` message keeps the flag on its record and
 * sends it to clients in the room-state row's `flags` (the join payload and
 * every patch, #16), so a late joiner decodes it too. Both Solars go on free
 * outer hexes of the pilot's own deck (every room is a deck room).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { STRUCTURE_FLAG_MIRROR, type StructureStateView } from '../../../src/shared-types/structureStateWire.js';
import { DECK_TEST_OPTS } from '../../../src/server/rooms/testRooms/engineeringRooms.js';
import { freeOuterHex } from '../../../src/server/structures/deckScene.testutil.js';

describe('SectorRoom integration — mirrored structure placement (4A)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => {
    if (harness) await harness.cleanup();
  });

  it('a Solar placed with mirror carries the flag on its record and its room-state row', { timeout: 30_000 }, async () => {
    harness = await bootSectorTestServer(structuredClone(DECK_TEST_OPTS) as Record<string, unknown>);
    const room = await harness.connectActive(randomUUID());
    const internals = harness.getServerRoom()!._internals;
    const reg = internals.structureRegistry;
    const a = freeOuterHex(reg, -1, 0, 0);
    const b = freeOuterHex(reg, -1, 0, 1);
    const near = (p: { x: number; y: number }) => (r: { x: number; y: number }) => Math.hypot(r.x - p.x, r.y - p.y) < 1;
    room.send('place_structure', { type: 'place_structure', kind: 'solar', x: a.x, y: a.y, rot: 90, mirror: true });
    room.send('place_structure', { type: 'place_structure', kind: 'solar', x: b.x, y: b.y });
    await harness.advance(400);
    const solars = [...reg.all()].filter((r) => r.kind === 'solar');
    const flipped = solars.find(near(a));
    const plain = solars.find(near(b));
    expect(flipped?.mirror, 'the mirrored solar landed with its flag').toBe(true);
    expect(plain, 'the plain solar landed').toBeDefined();
    expect(plain?.mirror, 'an unmirrored placement stores no flag').toBeUndefined();

    // A LATE joiner reads the flag from its join payload alone (#16).
    const late = await harness.connectAs('player-2');
    await harness.advance(200);
    const flagsOf = (id: string): number => {
      const row = late.state.structures.get(String(internals.swarmRegistry.get(id)!.entityId)) as unknown as StructureStateView | undefined;
      return row?.flags ?? 0;
    };
    expect(flagsOf(flipped!.id) & STRUCTURE_FLAG_MIRROR).toBe(STRUCTURE_FLAG_MIRROR);
    expect(flagsOf(plain!.id) & STRUCTURE_FLAG_MIRROR).toBe(0);
  });
});
