/**
 * Phase V — a structure placed with a quarter turn must have a ROTATED physics
 * body. Before the fix the spawner forwarded the spawn angle to the worker for
 * scrap only, so a rotated Solar collided — and drew, since the client reads
 * the pose angle — at 0° while placement, connections and weapon hits used the
 * rotated box. Driven through the real `place_structure` message, on a free
 * outer hex of the pilot's own deck (every room is a deck room).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { DECK_TEST_OPTS } from '../../../src/server/rooms/testRooms/engineeringRooms.js';
import { freeOuterHex } from '../../../src/server/structures/deckScene.testutil.js';

describe('SectorRoom integration — rotated structure placement (phase V)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => {
    if (harness) await harness.cleanup();
  });

  it('a Solar placed with rot 90 has its body and pose rotated a quarter turn', { timeout: 30_000 }, async () => {
    harness = await bootSectorTestServer(structuredClone(DECK_TEST_OPTS) as Record<string, unknown>);
    const pilot = randomUUID();
    const room = await harness.connectActive(pilot);
    const internals = harness.getServerRoom()!._internals;
    const reg = internals.structureRegistry;
    const at = freeOuterHex(reg, -1, 0);
    const before = new Set([...reg.all()].map((s) => s.id));
    room.send('place_structure', { type: 'place_structure', kind: 'solar', x: at.x, y: at.y, rot: 90 });
    await harness.advance(400);
    const rec = [...reg.all()].find((r) => !before.has(r.id) && r.kind === 'solar');
    expect(rec, 'the solar landed').toBeDefined();
    const pose = internals.swarmPose(rec!.id)!;
    expect(pose.angle).toBeCloseTo(Math.PI / 2, 3);
    expect(pose.x).toBeCloseTo(at.x, 0);
    expect(pose.y).toBeCloseTo(at.y, 0);
  });
});
