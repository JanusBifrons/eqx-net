/**
 * Structures plan, Phase 3 — the power grid + connector web, through the real
 * SectorRoom (the "new visible entity ⇒ integration test through the full path"
 * mandate). Drives placement over the wire, then advances the grid pulse
 * deterministically via `_internals.pulseStructureGrid()` (no wall-clock wait),
 * and asserts the `structures[]` snapshot slice the client renders from.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SnapshotMessage } from '../../../src/shared-types/messages.js';
import { getStructureKind } from '../../../src/shared-types/structureKinds.js';
import { deckSpot, siteAnchor, siteHex } from '../../../src/server/structures/deckScene.testutil.js';

/** Every room is a deck room (`deckScene.testutil.ts`): the Capital fills
 *  plate (0, 0), a connector at the centre of the site plate beside it
 *  anchors that plate (a deck link to the Capital), and buildings stand on
 *  the site plate's free hexes, cabled to the anchor. */
const CAPITAL = deckSpot(0, 0);
const ANCHOR = siteAnchor();
const HEX = [0, 1, 2, 3, 4].map(siteHex);

type StructuresSlice = NonNullable<SnapshotMessage['structures']>;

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

/** Pulse the grid until every structure in the slice is built (construction
 *  time scales with the catalogue's `constructionCost`, so no fixed count),
 *  then a few more so power settles on the finished grid. */
function buildAll(harness: SectorTestHarness): void {
  const internals = harness.getServerRoom()!._internals;
  for (let i = 0; i < 1000; i++) {
    if (internals.getStructuresSlice()?.every((s) => s.built)) {
      for (let j = 0; j < 3; j++) internals.pulseStructureGrid();
      return;
    }
    internals.pulseStructureGrid();
  }
  throw new Error('structures never finished building');
}

function sliceEntry(slice: StructuresSlice | undefined, entityId: number): StructuresSlice[number] | undefined {
  return slice?.find((s) => s.id === entityId);
}

/** Resolve a structure's dense entityId (the slice key) from its string id. */
function eid(harness: SectorTestHarness, structureId: string): number {
  return harness.getServerRoom()!._internals.swarmRegistry.get(structureId)!.entityId;
}

describe('SectorRoom integration — structure grid (Phase 3)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => { if (harness) await harness.cleanup(); });

  it('capital → connector → solar form a powered web (connTo + positive netPower)', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;

    const cap = await placeAndWait(harness, room, 'capital', CAPITAL.x, CAPITAL.y, 180);
    const con = await placeAndWait(harness, room, 'connector', ANCHOR.x, ANCHOR.y);
    const sol = await placeAndWait(harness, room, 'solar', HEX[0]!.x, HEX[0]!.y);
    const [capE, conE, solE] = [eid(harness, cap), eid(harness, con), eid(harness, sol)];

    // The web forms on placement (connTo present immediately), even as blueprints.
    let slice = internals.getStructuresSlice();
    expect(sliceEntry(slice, conE)?.connTo).toContain(capE);
    expect(sliceEntry(slice, solE)?.connTo).toContain(conE);

    // Drive construction to completion (connector then solar).
    buildAll(harness);

    slice = internals.getStructuresSlice();
    const solEntry = sliceEntry(slice, solE)!;
    expect(solEntry.built).toBe(true);
    expect(solEntry.powered).toBe(true);
    expect(solEntry.netPower).toBe(getStructureKind('capital').powerOutput + getStructureKind('solar').powerOutput);
    // buildPct omitted once complete.
    expect(solEntry.buildPct).toBeUndefined();
  }, 20_000);

  it('a Solar placed off every deck is refused ("off your deck")', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;
    const notices: string[] = [];
    room.onMessage('notice', (m: { text: string }) => notices.push(m.text));

    // A hub-less leaf can't exist any more: a building stands on its owner's
    // plates. With only the Capital's plate (0, 0) laid, a Solar on a hex of a
    // plate nobody anchored is refused and nothing lands.
    await placeAndWait(harness, room, 'capital', CAPITAL.x, CAPITAL.y, 180);
    const far = deckSpot(4, 0, 0);
    room.send('place_structure', { type: 'place_structure', kind: 'solar', x: far.x, y: far.y });
    for (let i = 0; i < 20 && notices.length === 0; i++) await harness.advance(40);

    expect(notices).toContain("Can't build here: off your deck");
    expect([...internals.structureRegistry.all()].map((r) => r.kind)).toEqual(['capital']);
  }, 20_000);

  it('destroying the plate anchor strands a SOLE-PATH solar on the rebuilt anchor blueprint (unpowered)', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;

    const cap = await placeAndWait(harness, room, 'capital', CAPITAL.x, CAPITAL.y, 180);
    const con = await placeAndWait(harness, room, 'connector', ANCHOR.x, ANCHOR.y);
    // The site plate's anchor is the Solar's SOLE path to a hub: the Capital
    // links only Connectors (WS-5), and the neighbouring plates' anchors are
    // out of cable reach of a hex on this plate.
    const sol = await placeAndWait(harness, room, 'solar', HEX[0]!.x, HEX[0]!.y);
    // Capture entityIds BEFORE the connector is destroyed (its swarm record
    // is gone afterwards).
    const [capE, conE, solE] = [eid(harness, cap), eid(harness, con), eid(harness, sol)];
    buildAll(harness);
    expect(sliceEntry(internals.getStructuresSlice(), solE)?.powered).toBe(true);

    // Destroy the connector via the same damage entry every weapon uses.
    internals.applyDamage(con, 'player-1', 99999);
    expect(internals.structureRegistry.has(con)).toBe(false);
    // A destroyed plate anchor goes back as a blueprint on the same spot
    // (`plateAnchorRebuild.ts`), so the plate stays.
    const rebuilt = [...internals.structureRegistry.all()].find(
      (r) => r.kind === 'connector' && r.x === ANCHOR.x && r.y === ANCHOR.y,
    );
    expect(rebuilt, 'the anchor is put back as a blueprint').toBeDefined();
    const rebuiltE = eid(harness, rebuilt!.id);
    // Pulse a few times so the reconnect sweep gets every chance to (fail to) heal.
    for (let i = 0; i < 3; i++) internals.pulseStructureGrid();

    const slice = internals.getStructuresSlice();
    expect(sliceEntry(slice, conE)).toBeUndefined();
    expect(sliceEntry(slice, rebuiltE)?.built).toBe(false);
    // The Solar's one link is to the unbuilt blueprint (a grid dead end), so
    // it is unpowered until the anchor is rebuilt.
    expect(sliceEntry(slice, solE)?.connTo).toEqual([rebuiltE]);
    expect(sliceEntry(slice, solE)?.powered).toBe(false);
    // Capital still present + powered (its own component).
    expect(sliceEntry(slice, capE)?.powered).toBe(true);
  }, 20_000);

  it('a battery rides the slice with storedPower, charging from the capital surplus (batteries plan)', async () => {
    harness = await bootSectorTestServer({ asteroidConfig: [] });
    const room = await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;

    await placeAndWait(harness, room, 'capital', CAPITAL.x, CAPITAL.y, 180);
    await placeAndWait(harness, room, 'connector', ANCHOR.x, ANCHOR.y); // WS-5: battery routes via a relay
    const bat = await placeAndWait(harness, room, 'battery', HEX[0]!.x, HEX[0]!.y);
    const batE = eid(harness, bat);

    // Blueprint first: the field is present (battery kind) but empty.
    expect(sliceEntry(internals.getStructuresSlice(), batE)?.storedPowerMax).toBe(300);
    expect(sliceEntry(internals.getStructuresSlice(), batE)?.storedPower).toBe(0);

    // Drive construction (cost 600 / 5 per pulse = 120 pulses; +16 for the relay
    // Connector that must build FIRST under WS-5) then a few more so the built
    // battery banks the capital's +50/pulse surplus.
    for (let i = 0; i < 160; i++) internals.pulseStructureGrid();

    const entry = sliceEntry(internals.getStructuresSlice(), batE)!;
    expect(entry.built).toBe(true);
    expect(entry.powered).toBe(true); // capital-connected
    expect(entry.storedPowerMax).toBe(300); // the new wire field round-trips
    expect(entry.storedPower!).toBeGreaterThan(0); // charged from surplus
  }, 25_000);

  // "Phase 5 — destroying a relay ORPHANS a downstream leaf" is gone: on
  // plates a leaf's only hub is its own plate's anchor (connectors stand only
  // on plate centres, a neighbouring plate's anchor is out of cable reach), so
  // there is no backup relay to not auto-heal onto; what is left is the
  // sole-path case, "destroying the plate anchor strands a SOLE-PATH solar…" above.
});
