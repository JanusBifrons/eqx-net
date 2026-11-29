/**
 * Structures plan, Phase 4 — mining, through the real SectorRoom. A built +
 * powered Miner near an asteroid extracts minerals each pulse and hauls them to
 * the Capital's bank. Pulses driven deterministically via _internals.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { deckSpot, siteAnchor, siteHex } from '../../../src/server/structures/deckScene.testutil.js';

/** Every room is a deck room (`deckScene.testutil.ts`): the Capital fills
 *  plate (0, 0), a connector at the centre of the site plate beside it
 *  anchors that plate (a deck link to the Capital), and the Solar and the
 *  Miner stand on the site plate's free hexes, cabled to the anchor. */
const CAPITAL = deckSpot(0, 0);
const ANCHOR = siteAnchor();
const SOLAR_AT = siteHex(0);
const MINER_AT = siteHex(1);

/** Seed the rock just past the placed miner, well within its mining range.
 *  After the anchor: a connector laying a plate needs the whole plate clear
 *  of rock. */
function seedRock(harness: SectorTestHarness, minerId: string): boolean {
  const internals = harness.getServerRoom()!._internals;
  const m = internals.structureRegistry.get(minerId)!;
  return internals.spawnTestAsteroid('mine-rock', m.x - 80, m.y + 180, 30);
}

async function placeAndWait(
  harness: SectorTestHarness,
  room: Awaited<ReturnType<SectorTestHarness['connectAs']>>,
  kind: string,
  x: number,
  y: number,
  rot?: number,
): Promise<string> {
  const internals = harness.getServerRoom()!._internals;
  const before = new Set<string>();
  for (const r of internals.structureRegistry.all()) before.add(r.id);
  room.send('place_structure', { type: 'place_structure', kind, x, y, rot });
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    for (const r of internals.structureRegistry.all()) {
      if (!before.has(r.id)) return r.id;
    }
    await harness.advance(40);
  }
  throw new Error(`structure ${kind} never placed`);
}

describe('SectorRoom integration — mining (Phase 4)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => { if (harness) await harness.cleanup(); });

  it('a powered miner near an asteroid grows the capital mineral bank', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;

    const cap = await placeAndWait(harness, room, 'capital', CAPITAL.x, CAPITAL.y, 180);
    // WS-5 capital-only-connectors: leaves route through a Connector relay
    // (the site plate's anchor).
    await placeAndWait(harness, room, 'connector', ANCHOR.x, ANCHOR.y);
    const sol = await placeAndWait(harness, room, 'solar', SOLAR_AT.x, SOLAR_AT.y); // offsets miner power draw
    const miner = await placeAndWait(harness, room, 'miner', MINER_AT.x, MINER_AT.y);
    // Seed an asteroid within the miner's mining range.
    expect(seedRock(harness, miner)).toBe(true);
    const capRec = internals.structureRegistry.get(cap)!;
    const minerRec = internals.structureRegistry.get(miner)!;

    // Build everything (construction drains the bank).
    for (let i = 0; i < 120; i++) internals.pulseStructureGrid();
    expect(internals.structureRegistry.get(sol)!.isConstructed).toBe(true);
    expect(minerRec.isConstructed).toBe(true);

    // Now mining refills the bank, and the miner is locked onto the asteroid.
    const before = capRec.minerals;
    internals.pulseStructureGrid();
    expect(minerRec.miningTargetEntityId).toBeDefined();
    expect(capRec.minerals).toBeGreaterThan(before);
  }, 25_000);

  it('an overdrawn miner browns out: it drills only on alternate pulses', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;

    // Capital + miner, NO solar: capital 50 − miner 60 = −10 ⇒ unpowered grid.
    // WS-5: the miner routes via a Connector relay (still draws the grid
    // negative, so the component stays unpowered — the behaviour under test).
    const cap = await placeAndWait(harness, room, 'capital', CAPITAL.x, CAPITAL.y, 180);
    await placeAndWait(harness, room, 'connector', ANCHOR.x, ANCHOR.y);
    const miner = await placeAndWait(harness, room, 'miner', MINER_AT.x, MINER_AT.y);
    seedRock(harness, miner);
    const capRec = internals.structureRegistry.get(cap)!;
    const minerRec = internals.structureRegistry.get(miner)!;
    for (let i = 0; i < 120; i++) internals.pulseStructureGrid();
    expect(minerRec.isConstructed).toBe(true);

    const before = capRec.minerals;
    internals.pulseStructureGrid();
    // Active power: idle, the miner draws a trickle (capital 50 − 12 > 0), so
    // it powers up and locks the rock; drilling draws its full 60 (net −10),
    // so the next pulse it is unpowered and drops the target. Brown-out.
    const active: boolean[] = [];
    for (let i = 0; i < 6; i++) {
      internals.pulseStructureGrid();
      active.push(minerRec.miningTargetEntityId !== undefined);
    }
    for (let i = 1; i < active.length; i++) expect(active[i]).toBe(!active[i - 1]);
    expect(capRec.minerals + minerRec.minerals).toBeGreaterThanOrEqual(before);
  }, 25_000);
});
