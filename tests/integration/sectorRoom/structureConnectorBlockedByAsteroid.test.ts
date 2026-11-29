/**
 * Base platforms — a deck link between neighbouring plate anchors ignores a
 * rock between them. Every room is a deck room: the Capital fills plate
 * (0, 0) and a connector at the centre of plate (1, 0) anchors that plate; the
 * two anchors join by a deck link, which skips range and line of sight
 * (`canConnect` with `deck`, src/core/structures/Grid.ts). A rock spawned
 * AFTER placement on the straight line between them neither cuts the link nor
 * stops it re-forming on a manual reconnect.
 *
 * A rock blocking a NORMAL (non-deck) cable is covered by the unit test
 * "canConnect: an asteroid on the connecting segment ⇒ blocked" in
 * src/core/structures/Grid.test.ts.
 *
 * Drives the full production path: `place_structure` message → owner resolve →
 * deck snap → `StructurePlacementSubsystem.place` → auto-connect; then
 * `reconnectStructure` (the grid's manual reconnect) against the room's live
 * obstacles. `spawnTestAsteroid` writes the rock's SAB pose at spawn, so the
 * room's obstacles see it at once.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { canConnect, segmentHitsObstacle, type GridObstacle } from '../../../src/core/structures/Grid.js';
import { buildGridNodes } from '../../../src/server/structures/structureGridView.js';
import { deckSpot } from '../../../src/server/structures/deckScene.testutil.js';

/** The room's live connection obstacles (the list the grid hands `canConnect`). */
function liveRocks(h: SectorTestHarness): GridObstacle[] {
  return (h.getServerRoom() as unknown as { obstacles: { rocks(): GridObstacle[] } }).obstacles.rocks();
}

const CAPITAL = deckSpot(0, 0), ANCHOR = deckSpot(1, 0);

describe('SectorRoom integration — deck link ignores a rock between plate anchors', () => {
  let harness: SectorTestHarness;
  afterEach(async () => { if (harness) await harness.cleanup(); });

  /** Send `place_structure` and poll the registry until the record exists. */
  async function placeAndWait(
    room: Awaited<ReturnType<SectorTestHarness['connectAs']>>,
    kind: string,
    x: number,
    y: number,
  ): Promise<string> {
    const internals = harness.getServerRoom()!._internals;
    const before = new Set([...internals.structureRegistry.all()].map((s) => s.id));
    room.send('place_structure', { type: 'place_structure', kind, x, y });
    for (let i = 0; i < 80; i++) {
      const fresh = [...internals.structureRegistry.all()].find((s) => !before.has(s.id));
      if (fresh) return fresh.id;
      await harness.advance(25);
    }
    throw new Error(`place_structure(${kind}) never landed in the registry`);
  }

  it('a rock spawned between the Capital and a plate (1, 0) connector does not stop their deck link', async () => {
    // Clean scene (no ambient field) so only the rock seeded below exists.
    harness = await bootSectorTestServer({ droneCount: 0, asteroidConfig: [] });
    const room = await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;

    const capId = await placeAndWait(room, 'capital', CAPITAL.x, CAPITAL.y);
    const conId = await placeAndWait(room, 'connector', ANCHOR.x, ANCHOR.y);
    expect(internals.structureRegistry.hasConnection(capId, conId), 'the anchors link on placement').toBe(true);

    // A rock three quarters of the way from the Capital's centre to the
    // connector's: past the ring fortress's edge, short of the connector.
    const rx = CAPITAL.x + (ANCHOR.x - CAPITAL.x) * 0.75, ry = CAPITAL.y + (ANCHOR.y - CAPITAL.y) * 0.75;
    expect(internals.spawnTestAsteroid('between-rock', rx, ry, 200)).toBe(true);
    const rocks = liveRocks(harness);
    expect(rocks.length).toBe(1);
    expect(segmentHitsObstacle(CAPITAL.x, CAPITAL.y, ANCHOR.x, ANCHOR.y, rocks[0]!), 'the rock is on the line between them').toBe(true);

    // Core rule against the room's live rock: the deck link is fine; the same
    // pair as an ordinary cable is refused.
    const nodes = buildGridNodes(internals.structureRegistry);
    const cap = nodes.get(capId)!, con = nodes.get(conId)!;
    expect(canConnect(cap, con, new Map(), nodes, rocks, undefined, undefined, true), 'the deck link ignores the rock').toEqual({ ok: true });
    expect(canConnect(cap, con, new Map(), nodes, rocks).ok, 'not as an ordinary cable').toBe(false);

    // The link survives the grid pulse, and re-forms past the rock on a
    // manual reconnect after it is cut.
    for (let i = 0; i < 3; i++) internals.pulseStructureGrid();
    expect(internals.structureRegistry.hasConnection(capId, conId)).toBe(true);
    for (const c of [...internals.structureRegistry.connectionsOf(conId)]) internals.structureRegistry.removeConnection(c);
    expect(internals.structureRegistry.connectionCount(conId)).toBe(0);
    expect(internals.reconnectStructure(conId)).toBe(true);
    expect(internals.structureRegistry.hasConnection(capId, conId), 'the deck link re-forms past the rock').toBe(true);
  }, 25_000);
});
