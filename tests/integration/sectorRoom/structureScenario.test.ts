/**
 * Structures plan, Phase 3-5 — the testMode SCENARIO trigger
 * (`prebuiltStructures` + `scenarioDrones` + `scenarioAsteroids`), the bespoke
 * E2E primitive that seeds a pre-built, auto-connected, powered grid + targets.
 * This locks the seeding path server-side (the browser E2E that drives it can't
 * run in this environment).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { RIG_SANDBOX_PREBUILT, SCENARIO, STRUCTURE_SCENARIO_POSES, STRUCTURE_SCENARIO_PREBUILT } from '../../../src/server/rooms/scenarioLayouts.js';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';

describe('SectorRoom integration — structure scenario seeding (Phase 3-5)', () => {
  let harness: SectorTestHarness;
  afterEach(async () => { if (harness) await harness.cleanup(); });

  it('seeds a pre-built, auto-connected, powered grid that mines + fires', async () => {
    harness = await bootSectorTestServer({
      // Clean scene: suppress the ambient ASTEROIDS field (asteroid-0 sits at
      // (200,0) and would now correctly block the capital→solar(250,0) link once
      // Item D threads asteroids into the LOS check). Only `scenarioAsteroids`
      // — placed clear of every connecting segment — should exist.
      asteroidConfig: [],
      deck: true,
      prebuiltStructures: [...STRUCTURE_SCENARIO_PREBUILT], // laid on the deck (scenarioLayouts.ts)
      scenarioAsteroids: [{ ...SCENARIO.asteroid }],
      scenarioDrones: [{ ...SCENARIO.drone }],
    });
    await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;

    // Every laid structure exists (the Capital, the Connector anchoring the
    // next plate, its leaves), built, and the grid is powered.
    const structures = [...internals.structureRegistry.all()];
    expect(structures.length).toBe(STRUCTURE_SCENARIO_POSES.length);
    for (const s of structures) expect(s.isConstructed).toBe(true);
    const capital = structures.find((s) => s.kind === 'capital')!;
    const miner = structures.find((s) => s.kind === 'miner')!;
    const turret = structures.find((s) => s.kind === 'turret')!;
    // The Capital links to the next plate's Connector (leaves hang off it).
    expect(internals.structureRegistry.connectionCount(capital.id)).toBe(1);

    // Mining: a pulse grows the bank (miner powered, asteroid in range).
    const bankBefore = capital.minerals;
    internals.pulseStructureGrid();
    expect(capital.minerals).toBeGreaterThan(bankBefore);
    expect(miner.miningTargetEntityId).toBeDefined();

    // Turret: it locks, trains onto the parked drone, then damages it.
    // Since coastal defences (#365) structure guns traverse at their real rate
    // and fire only when on target, so the first tick may only turn the mount.
    // Traverse is timed off Date.now (StructureMountTicker.beginTick), so let
    // real time pass between ticks: up to 50 × 100 ms = 5 s, far more than any
    // traverse to this drone needs.
    // The scenario drone id is deterministic (`scenario-drone-*`).
    const droneId = [...internals.swarmRegistry.all()].find((r) => r.kind === 1)!.id;
    const droneHpBefore = internals.swarmHealth.get(droneId)!;
    expect(droneHpBefore).toBeGreaterThan(0);
    for (let i = 0; i < 50; i++) {
      if (i > 0) await harness.advance(100);
      internals.tickStructureTurrets();
      const hp = internals.swarmHealth.get(droneId);
      if (hp === undefined || hp < droneHpBefore) break;
    }
    const after = internals.swarmHealth.get(droneId);
    if (after !== undefined) {
      expect(after).toBeLessThan(droneHpBefore);
    } else {
      expect(internals.swarmRegistry.get(droneId) ?? null).toBeNull(); // overkilled
    }
    expect(turret.turretTargetEntityId).toBeDefined();
  }, 25_000);

  it('the articulation sandbox is wired and powered: its turret and dock show no unpowered marker', async () => {
    harness = await bootSectorTestServer({
      asteroidConfig: [],
      deck: true,
      prebuiltStructures: RIG_SANDBOX_PREBUILT.map((p) => ({ ...p })),
    });
    await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;
    for (let i = 0; i < 3; i++) internals.pulseStructureGrid();
    internals.rebuildStructuresSlice();
    const structures = [...internals.structureRegistry.all()];
    expect(structures.map((r) => r.kind).sort()).toEqual(['capital', 'connector', 'freight_dock', 'turret']);
    const adj = internals.structureRegistry.adjacencyMap();
    for (const r of structures) expect((adj.get(r.id) ?? []).length, `${r.kind} linked`).toBeGreaterThan(0);
    const rows = internals.getStructuresSlice() ?? [];
    expect(rows.length).toBe(4);
    for (const r of rows) expect(r.powered, `structure ${r.id} powered`).toBe(true);
  }, 25_000);
});
