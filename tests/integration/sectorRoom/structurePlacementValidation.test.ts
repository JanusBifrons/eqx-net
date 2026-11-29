/**
 * Phase-4 C2 — structure placement must reject overlapping an ASTEROID, driven
 * through the REAL wire handler (Invariant #13: the bug lives where `getObstacles`
 * is populated from real swarm asteroids, not in the pure predicate).
 *
 * User report: "it places [a capital] on an asteroid". The server's placement
 * overlap check iterated PLACED STRUCTURES only — never asteroids — so a Capital
 * dropped on a rock landed. The room already wires
 * `getObstacles: () => SectorObstacles.rocks()` (asteroid poses from the SAB)
 * for the auto-connect LOS check; the fix routes the placement check through the
 * SAME hook via the shared `placementRejection` predicate. This test drives a
 * `place_structure` message end-to-end and asserts:
 *
 *   1. a Capital centred ON a seeded asteroid is REJECTED (registry stays empty);
 *   2. a Capital placed CLEAR of the rock lands (registry grows to 1).
 *
 * Pre-fix assertion #1 FAILS — the capital lands on the rock (registry size 1).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSectorTestServer, withCapitalCrates, type SectorTestHarness } from './harness.js';
import { placementRejection } from '../../../src/core/structures/placementRules.js';
import type { GridObstacle } from '../../../src/core/structures/Grid.js';
import { snapPlacementToDeck } from '../../../src/core/structures/deckPlacement.js';
import type { DeckSnap } from '../../../src/core/hex/deckSnap.js';
import { pixelToAxial } from '../../../src/core/hex/hex.js';
import { DECK_HEX_SIZE, plateOfHex } from '../../../src/core/hex/plates.js';
import { asteroidShapeSeed, generateAsteroidVertices } from '../../../src/core/swarm/asteroidShape.js';
import { SITE_FREE_HEXES, SITE_PLATE, deckSpot, siteAnchor, siteHex } from '../../../src/server/structures/deckScene.testutil.js';

/** Every room is a deck room: a player's Capital snaps to a plate centre, so
 *  the rock sits on one plate's centre and the clear Capital goes on another. */
const ROCK_AT = deckSpot(1, 0), CLEAR_AT = deckSpot(-1, 0);

describe('SectorRoom integration — placement rejects asteroid overlap (C2)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => {
    if (harness) await harness.cleanup();
  });

  it('rejects a Capital dropped on an asteroid, accepts one placed clear of it', async () => {
    // Clean scene (no ambient rocks) + one KNOWN asteroid well away from origin so
    // the SAB pose is unambiguous (an unpopulated SAB reads 0,0 — placing the rock
    // off-origin makes the test honest about reading the real authoritative pose).
    harness = await bootSectorTestServer({
      sectorKey: 'sol-prime',
      droneCount: 0,
      testMode: true,
      asteroidConfig: [],
      scenarioAsteroids: [{ x: ROCK_AT.x, y: ROCK_AT.y, radius: 120 }],
    });
    // `connectAs` (not connectActive) — placement resolves `owner` from the
    // join-time session→player map (set in onJoin), so no active hull is needed;
    // this also dodges the host-load-sensitive isActive wait. One Capital crate:
    // the refused placement keeps it for the one that lands.
    const room = await harness.connectAs('player-1', { initialCargo: withCapitalCrates() });
    // Let the worker process the asteroid spawn so its pose lands in the SAB
    // (SectorObstacles.rocks reads SAB x/y).
    await harness.advance(300);

    const internals = harness.getServerRoom()!._internals;
    // Precondition: the asteroid is registered (kind 0) — the obstacle the
    // placement check must see.
    const asteroids = [...internals.swarmRegistry.all()].filter((r) => r.kind === 0);
    expect(asteroids.length).toBe(1);
    expect(internals.structureRegistry.size).toBe(0);

    // (1) Place a Capital CENTRED on the asteroid (same point ⇒ deep overlap)
    // → must be rejected, nothing recorded.
    room.send('place_structure', { type: 'place_structure', kind: 'capital', x: ROCK_AT.x, y: ROCK_AT.y });
    await harness.advance(200);
    expect(internals.structureRegistry.size, 'capital on the asteroid must be rejected').toBe(0);

    // (2) Place a Capital WELL CLEAR of the rock (two plates away) → lands.
    room.send('place_structure', { type: 'place_structure', kind: 'capital', x: CLEAR_AT.x, y: CLEAR_AT.y });
    await harness.advance(200);
    expect(internals.structureRegistry.size, 'capital clear of the asteroid must land').toBe(1);
    const placed = [...internals.structureRegistry.all()][0]!;
    expect(placed.kind).toBe('capital');
    expect(placed.x).toBe(CLEAR_AT.x);
  }, 25_000);

  it('tests a live rock by its outline at its pose: a building beside a rock inside its circle but off its outline lands (C5b)', async () => {
    // Geometry: the Capital on plate (0, 0) and a connector anchoring plate
    // (1, 0) (laid first: a plate must be clear of rock). Then a radius-600
    // rock is spawned just off plate (1, 0)'s outer edge, straight out from
    // one of its outer hexes, and a Turret (a small, one-third-of-a-hex
    // building) goes on the rhombus of that hex facing the rock. The rock sits
    // where its bounding circle overlaps the Turret's footprint but its real
    // outline (at its live pose) does not: the outline test lands it, a circle
    // test would have refused it.
    harness = await bootSectorTestServer({
      sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [],
    });
    const room = await harness.connectAs('player-1', { initialCargo: withCapitalCrates() });
    const internals = harness.getServerRoom()!._internals;
    const send = async (kind: string, x: number, y: number): Promise<void> => {
      room.send('place_structure', { type: 'place_structure', kind, x, y });
      await harness.advance(200);
    };
    await send('capital', deckSpot(0, 0).x, deckSpot(0, 0).y);
    await send('connector', siteAnchor().x, siteAnchor().y);
    expect(internals.structureRegistry.size, 'the Capital and the plate anchor land').toBe(2);

    // Pick the hex + rock spot from the rock's own outline (deterministic per
    // id, the spawner's generator), unturned as spawned.
    const ROCK_ID = 'edge-rock', R = 600;
    const outline = generateAsteroidVertices(asteroidShapeSeed(ROCK_ID), R);
    const plateC = siteAnchor(), snap = { x: 0, y: 0, q: 0, r: 0, rhombus: -1, slot: 'small', rot: 0 } as DeckSnap;
    const offSite = (x: number, y: number): boolean => {
      const p = plateOfHex(pixelToAxial(x, y, DECK_HEX_SIZE)).plate;
      return p.i !== SITE_PLATE.i || p.j !== SITE_PLATE.j;
    };
    let pick: { rx: number; ry: number; bx: number; by: number; rot: number } | null = null;
    for (let n = 0; n < SITE_FREE_HEXES.length && pick === null; n++) {
      const h = siteHex(n), ux = (h.x - plateC.x) / Math.hypot(h.x - plateC.x, h.y - plateC.y), uy = (h.y - plateC.y) / Math.hypot(h.x - plateC.x, h.y - plateC.y);
      snapPlacementToDeck('turret', h.x + ux * 300, h.y + uy * 300, snap, 0);
      for (let d = R * 0.5; d < R * 1.5 && pick === null; d += 4) {
        const rx = snap.x + ux * d, ry = snap.y + uy * d;
        if (!offSite(rx, ry)) continue; // the rock is off the plate
        if (placementRejection('turret', snap.x, snap.y, [], [{ x: rx, y: ry, radius: R, angle: 0, parts: [outline] }], snap.rot) !== null) continue;
        if (placementRejection('turret', snap.x, snap.y, [], [{ x: rx, y: ry, radius: R }], snap.rot) !== 'overlap-obstacle') continue;
        pick = { rx, ry, bx: snap.x, by: snap.y, rot: snap.rot };
      }
    }
    expect(pick, 'an edge hex with a rock spot inside the circle but off the outline').not.toBeNull();

    expect(internals.spawnTestAsteroid(ROCK_ID, pick!.rx, pick!.ry, R)).toBe(true);
    await harness.advance(100);
    const rec = internals.swarmRegistry.get(ROCK_ID)!;
    expect(rec.vertices, 'the spawned rock carries the outline the spot was picked from').toEqual(outline);
    // Re-check at the rock's LIVE pose (what the server tests), not the spawn point.
    const pose = rec.lastBroadcast;
    const live: GridObstacle = { x: pose.x, y: pose.y, radius: rec.radius, angle: pose.angle, parts: [rec.vertices!] };
    expect(placementRejection('turret', pick!.bx, pick!.by, [], [live], pick!.rot), 'off the live outline').toBeNull();
    expect(placementRejection('turret', pick!.bx, pick!.by, [], [{ x: pose.x, y: pose.y, radius: rec.radius }], pick!.rot), 'the circle alone refuses it').toBe('overlap-obstacle');

    // Send the snapped point itself (the server snaps it to the same slot).
    await send('turret', pick!.bx, pick!.by);
    const turret = [...internals.structureRegistry.all()].find((s) => s.kind === 'turret');
    expect(turret, 'the Turret off the outline lands').toBeDefined();
    expect([turret!.x, turret!.y]).toEqual([pick!.bx, pick!.by]);
  }, 25_000);

  // "auto-connects two connectors whose line passes inside a live rock's
  // circle but clear of its outline (C5c)" is gone: connectors stand only on
  // plate centres and two neighbouring anchors join by a deck link, which
  // skips line of sight, so a rock's clearance no longer decides a link. See
  // structureConnectorBlockedByAsteroid.test.ts (a deck link ignores a rock
  // between plate anchors).
});
