/**
 * Macro terrain C5 on the deck (deck only 9c): every room is a deck room, so a
 * free connector lays a whole new plate, and the plate's 7 hexes must be clear
 * of rock (owner ruling, no rock clearing). A cut-field rock whose chunk is
 * NOT loaded (no ship near, so no body in the registry) still counts: the
 * room's `getObstacles(near)` adds the dormant rocks cut from the layout
 * (`CutFieldSubsystem.dormantObstacles`) over the whole plate's reach.
 * Real `place_structures` path, so the refusal reason is the one the player
 * sees (`place_structures_refused`).
 *
 * C5: a plate touching a dormant rock is refused `plate-blocked` (the
 * connector itself clear of it), a connector on a dormant rock is refused
 * `overlap-obstacle`; open space is fine; a broken-up rock no longer blocks.
 * C5b: a dormant rock refuses only by its real shape (its collider parts),
 * not by its bounding circle: a plate the circle reaches but the outline
 * misses is laid.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { cutFieldOpts, fieldRockBody, fieldRockId, fieldRocksInBox } from '../../../src/core/terrain/chunkStreamer.js';
import { CHUNK_SIZE } from '../../../src/core/terrain/fieldLayout.js';
import { clampToSectorBounds } from '../../../src/shared-types/sectorBounds.js';
import { placementRejection, type PlacementDeck } from '../../../src/core/structures/placementRules.js';
import { PlateSet } from '../../../src/core/hex/plateSet.js';
import { plateOverlapsObstacle } from '../../../src/core/structures/plateClearance.js';
import { PLATE_REACH, plateCentreWorldInto } from '../../../src/core/hex/plates.js';
import { rockObstacleParts, type GridObstacle } from '../../../src/core/structures/Grid.js';
import type { HexPoint } from '../../../src/core/hex/hex.js';

let harness: SectorTestHarness | undefined;
afterEach(async () => { await harness?.cleanup(); harness = undefined; });

const o = cutFieldOpts('look');
/** Field rocks in a box, shaped as the server's dormant obstacles are. */
const shaped = (x0: number, y0: number, x1: number, y1: number): Array<GridObstacle & { key: number }> =>
  fieldRocksInBox(o, x0, y0, x1, y1).map((n) => { const b = fieldRockBody(n); return { key: n.key, x: n.x, y: n.y, radius: n.radius, angle: 0, parts: rockObstacleParts(b.verts, b.parts, true) }; });

/** A plate of the far field (dormant: the player spawns at +60 km), with the
 *  rocks round it, what touches its hexes, and the connector's verdict at its centre. */
interface PlateSite { i: number; j: number; x: number; y: number; touching: Array<GridObstacle & { key: number }>; circleTouching: number; centre: string | null }
function farPlates(): PlateSite[] {
  const out: PlateSite[] = [];
  const c: HexPoint = { x: 0, y: 0 };
  for (let i = -24; i <= 24; i++) {
    for (let j = -24; j <= 24; j++) {
      plateCentreWorldInto(i, j, c);
      // The far chunks (-10..-6, 4..8) of the field, well clear of the spawn.
      if (c.x < -10 * CHUNK_SIZE || c.x > -6 * CHUNK_SIZE || c.y < 4 * CHUNK_SIZE || c.y > 8 * CHUNK_SIZE) continue;
      if (clampToSectorBounds(c.x - PLATE_REACH, c.y - PLATE_REACH).clamped || clampToSectorBounds(c.x + PLATE_REACH, c.y + PLATE_REACH).clamped) continue;
      const rocks = shaped(c.x - PLATE_REACH, c.y - PLATE_REACH, c.x + PLATE_REACH, c.y + PLATE_REACH);
      out.push({
        i, j, x: c.x, y: c.y,
        touching: rocks.filter((r) => plateOverlapsObstacle(i, j, r)),
        circleTouching: rocks.filter((r) => plateOverlapsObstacle(i, j, { x: r.x, y: r.y, radius: r.radius })).length,
        centre: placementRejection('connector', c.x, c.y, [], rocks),
      });
    }
  }
  return out;
}

async function boot(): Promise<{ int: SectorRoom['_internals']; build: (x: number, y: number) => Promise<string | null> }> {
  harness = await bootSectorTestServer({ sectorKey: null, deck: true, cutField: { seed: 'look' }, asteroidConfig: [], defaultSpawnX: 60_000, defaultSpawnY: 0 });
  const client = await harness.connectActive(randomUUID());
  const int = (harness.getServerRoom() as unknown as SectorRoom)._internals;
  const replies = new Map<number, string | null>();
  client.onMessage('place_structures_placed', (m: { batchId: number }) => { replies.set(m.batchId, null); });
  client.onMessage('place_structures_refused', (m: { batchId: number; refused: Array<{ code: string }> }) => { replies.set(m.batchId, m.refused[0]?.code ?? 'refused'); });
  let batchId = 0;
  /** Build one connector (lays a plate at a plate centre): null = placed, else the refusal code. */
  const build = async (x: number, y: number): Promise<string | null> => {
    const id = ++batchId, before = [...int.structureRegistry.all()].length;
    client.send('place_structures', { type: 'place_structures', batchId: id, items: [{ kind: 'connector', x, y }] });
    for (let k = 0; k < 40 && !replies.has(id); k++) await harness!.advance(25);
    expect(replies.has(id), `a reply to the build at (${x.toFixed(0)}, ${y.toFixed(0)})`).toBe(true);
    const code = replies.get(id)!;
    expect([...int.structureRegistry.all()].length, 'placed iff the reply says so').toBe(before + (code === null ? 1 : 0));
    return code;
  };
  return { int, build };
}

describe('SectorRoom integration — laying a plate by an unloaded cut-field rock (C5, deck)', () => {
  it('a plate touching the rock is refused plate-blocked, one on it overlap-obstacle; open space and a broken-up rock are fine', { timeout: 60_000 }, async () => {
    const plates = farPlates();
    // One rock alone touches the plate, and the connector at its centre is clear of it.
    const blocked = plates.find((p) => p.touching.length === 1 && p.centre === null);
    expect(blocked, 'a far plate one rock touches, its centre clear').toBeDefined();
    const onRock = plates.find((p) => p.centre === 'overlap-obstacle');
    expect(onRock, 'a far plate whose centre is on a rock').toBeDefined();
    const rockKey = blocked!.touching[0]!.key;
    // Control: the open core of the field (plate 0,0 at the origin).
    expect(shaped(-PLATE_REACH, -PLATE_REACH, PLATE_REACH, PLATE_REACH).filter((r) => plateOverlapsObstacle(0, 0, r)), 'the core plate is clear').toHaveLength(0);

    const { int, build } = await boot();
    // Streaming runs (rocks near the ship load) but the target chunks do not.
    let streamed = false;
    const deadline = Date.now() + 20_000;
    while (!streamed && Date.now() < deadline) {
      await harness!.advance(500);
      for (const r of int.swarmRegistry.all()) if (r.fieldRock === true) { streamed = true; break; }
    }
    expect(streamed, 'field rocks stream in near the ship').toBe(true);
    expect(int.swarmRegistry.get(fieldRockId(rockKey)), 'the rock by the plate has no body').toBeNull();
    for (const r of onRock!.touching) expect(int.swarmRegistry.get(fieldRockId(r.key)), 'the rock under the connector has no body').toBeNull();

    expect(await build(blocked!.x, blocked!.y), 'a plate touching the unloaded rock').toBe('plate-blocked');
    expect(await build(onRock!.x, onRock!.y), 'a connector on an unloaded rock').toBe('overlap-obstacle');
    expect(await build(0, 0), 'open space (the field core) is fine').toBeNull();
    int.cutFieldSub!.markConsumed(rockKey);
    expect(await build(blocked!.x, blocked!.y), 'a broken-up rock no longer blocks the plate').toBeNull();
  });

  it('lays a plate inside a rock\'s bounding circle but clear of its outline (C5b)', { timeout: 60_000 }, async () => {
    // A far plate a rock's bounding circle reaches but no rock's real shape
    // (collider parts, as the server builds them) touches.
    const spot = farPlates().find((p) => p.touching.length === 0 && p.circleTouching > 0 && p.centre === null);
    expect(spot, 'a plate inside a rock\'s circle but off its outline').toBeDefined();
    const near = shaped(spot!.x - PLATE_REACH, spot!.y - PLATE_REACH, spot!.x + PLATE_REACH, spot!.y + PLATE_REACH);
    const circleOnly = near.map((n) => ({ x: n.x, y: n.y, radius: n.radius }));
    const deck: PlacementDeck = { owner: 'nobody', plates: new PlateSet<string>() };
    expect(placementRejection('connector', spot!.x, spot!.y, [], circleOnly, 0, false, deck), 'the bounding circle alone refuses it').toBe('plate-blocked');

    const { int, build } = await boot();
    for (const r of near) expect(int.swarmRegistry.get(fieldRockId(r.key)), 'the rocks by the plate have no body (dormant)').toBeNull();
    expect(await build(spot!.x, spot!.y), 'a plate next to the dormant rock, off its outline, is laid').toBeNull();
  });
});
