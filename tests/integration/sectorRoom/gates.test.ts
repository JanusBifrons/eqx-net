/**
 * Phase V gates — a powered Shield Gate in a real room opens for the ships its
 * access setting admits, and the open state reaches clients through room state
 * (#16: a late joiner reads it from the join payload, never from an event).
 *
 * Layout: the gate-test base laid on the hex deck (`GATE_TEST_PREBUILT`): the
 * Capital and Solars inside a fence whose laid gates are powered. The test
 * gate is the fence's first gate (`GATE_TEST.openGate`'s pose; its access is
 * set per test). A ship spawned just outside it on its passage axis
 * (`gateApproach`) sits in the gate's approach zone (300 u either side of
 * the gap); shots and rays run along that axis.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { GATE_OPEN_A } from '../../../src/core/structures/gateLogic.js';
import { doorOpenMaskOf } from '../../../src/client/net/doorMotionDecode.js';
import type { StructureStateView } from '../../../src/shared-types/structureStateWire.js';
import { GATE_APPROACH_DEPTH } from '../../../src/core/structures/gateGeometry.js';
import { structureHalfExtents } from '../../../src/shared-types/structureKinds.js';
import { DEFAULT_SHIP_KIND } from '../../../src/shared-types/shipKinds.js';
import { tuningFor } from '../../../src/shared-types/shipScale/lookup.js';
import { GATE_TEST, GATE_TEST_PREBUILT, gateApproach } from '../../../src/server/rooms/gateTestLayout.js';

// Spawn in the approach zone but clear of the gate box (the join nudges a
// ship out of any structure by its kind's spawn clearance, which grows with
// the ship scale). Derived, so the layout holds at any scale.
const GATE = GATE_TEST.openGate;
const SPAWN_LY = structureHalfExtents('shield_gate').hh + tuningFor(DEFAULT_SHIP_KIND).spawnClearance + 10;

// Joins keep a requested playerId only when it is a UUID.
const OWNER = '6a7e0000-0000-4000-8000-0000000000a1';

/** The gate-test base with the test gate's access (none = the default). The
 *  laid poses do not depend on access, so the gate stays at `GATE`. */
function base(gateAccess?: 'allies' | 'owner' | 'open') {
  let first = true;
  return GATE_TEST_PREBUILT.map((p) => {
    if (p.kind !== 'shield_gate' || !first) return { ...p };
    first = false;
    return { kind: p.kind, ...(gateAccess ? { gateAccess } : {}) };
  });
}
/** A point `d` u along the gate's passage axis from its centre (< 0: outside). */
const along = (d: number): { x: number; y: number } => ({ x: GATE.x + GATE.in.x * d, y: GATE.y + GATE.in.y * d });

describe('SectorRoom integration — Shield Gate opens on approach (phase V gates)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => {
    if (harness) await harness.cleanup();
  });

  it('the spawn sits in the approach zone at this ship scale', () => {
    expect(SPAWN_LY).toBeLessThanOrEqual(GATE_APPROACH_DEPTH);
  });

  async function boot(gateAccess?: 'allies' | 'owner' | 'open') {
    harness = await bootSectorTestServer({
      sectorKey: 'sol-prime',
      droneCount: 0,
      testMode: true,
      asteroidConfig: [],
      deck: true,
      prebuiltStructures: base(gateAccess),
      prebuiltStructuresOwner: OWNER,
      defaultSpawnX: gateApproach(GATE, SPAWN_LY).x,
      defaultSpawnY: gateApproach(GATE, SPAWN_LY).y,
    });
    // The room exists once a client joins. A pending (not yet active) hull never
    // opens a gate, so this observer leaves the gate untouched.
    const observer = await harness.connectAs(randomUUID());
    const internals = harness.getServerRoom()!._internals;
    const gate = [...internals.structureRegistry.all()].find((r) => r.kind === 'shield_gate' && Math.hypot(r.x - GATE.x, r.y - GATE.y) < 1)!;
    expect(gate, 'the gate was seeded').toBeDefined();
    return { internals, gate, observer };
  }

  it('opens for its owner, and the open state is in room state', async () => {
    const { internals, gate, observer } = await boot();
    // Closed before anyone arrives. The gap has NO shield span (door-power
    // slice 10): the solid door leaves close it, so no shield wall absorbs here,
    // but the shut leaves block the shot and the gate takes the hit (10b).
    await harness.advance(300);
    expect(internals.gateMask(gate.id)).toBe(0);
    const ray = along(-200); // 200 u outside, 400 u through the gap
    expect(internals.blockShotAtWall(ray.x, ray.y, GATE.in.x, GATE.in.y, 400, 1)).toBeNull();
    expect(internals.rayHit(ray.x, ray.y, GATE.in.x, GATE.in.y, 400, '')?.id).toBe(gate.id);
    const shot = along(-(structureHalfExtents('shield_gate').hh + 20));
    const hp0 = internals.swarmHealth.get(gate.id)!;
    internals.spawnTestProjectile('door-tester', shot.x, shot.y, GATE.in.x * 2000, GATE.in.y * 2000, 'laser', 10);
    await harness.advance(200);
    expect(internals.swarmHealth.get(gate.id)!, 'a shut door takes the hit').toBeLessThan(hp0);

    await harness.connectActive(OWNER);
    await harness.advance(500);
    expect(internals.gateMask(gate.id)).toBe(GATE_OPEN_A);
    expect(internals.blockShotAtWall(ray.x, ray.y, GATE.in.x, GATE.in.y, 400, 1)).toBeNull();
    // Fully open (3 s of travel): the leaves sit in the towers, the gap is clear.
    await harness.advance(3500);
    expect(internals.rayHit(ray.x, ray.y, GATE.in.x, GATE.in.y, 400, '')?.id).not.toBe(gate.id);
    // The client sees it in room state (door slice 9: the door row heads open).
    const entityId = String(internals.swarmRegistry.get(gate.id)!.entityId);
    const row = observer.state.structures.get(entityId) as unknown as StructureStateView | undefined;
    expect(row && doorOpenMaskOf(row)).toBe(GATE_OPEN_A);
  }, 20_000); // 3.5 s of door travel plus the room boot outruns the 5 s default

  it('stays shut for a stranger under the default access (owner + allies)', async () => {
    const { internals, gate } = await boot();
    await harness.connectActive(randomUUID());
    await harness.advance(500);
    expect(internals.gateMask(gate.id)).toBe(0);
  });

  it('opens for a stranger when set to "anyone not hostile"', async () => {
    const { internals, gate } = await boot('open');
    await harness.connectActive(randomUUID());
    await harness.advance(500);
    expect(internals.gateMask(gate.id)).toBe(GATE_OPEN_A);
  });

  it('only the owner can change who it opens for', async () => {
    const { internals, gate } = await boot();
    const entityId = internals.swarmRegistry.get(gate.id)!.entityId;
    const stranger = await harness.connectAs(randomUUID());
    stranger.send('set_gate_access', { type: 'set_gate_access', entityId, access: 'open' });
    await harness.advance(200);
    expect(gate.gateAccess ?? 0).toBe(0);
    const owner = await harness.connectAs(OWNER);
    owner.send('set_gate_access', { type: 'set_gate_access', entityId, access: 'open' });
    await harness.advance(200);
    expect(gate.gateAccess).toBe(2);
  });
});
