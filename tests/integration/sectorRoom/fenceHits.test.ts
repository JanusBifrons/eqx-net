/**
 * Fence hits reach the client (bug, user report 2026-11-04: "the fence thing,
 * that's a bug" — fences showed nothing when shot).
 *
 * When a powered shield fence stops a bolt, the server used to delete the
 * projectile silently (ProjectilePipeline → ShieldWallManager.blockProjectile),
 * so no client could draw the impact. This crosses the real wire: a bolt is
 * fired into a two-pylon fence and the connected client must receive a
 * `wall_hit` with the impact point ON the wall.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { GATE_TEST_PREBUILT } from '../../../src/server/rooms/gateTestLayout.js';

describe('SectorRoom integration — fence hits reach the client', () => {
  let harness: SectorTestHarness;
  afterEach(async () => { if (harness) await harness.cleanup(); });

  it('a bolt stopped by a fence broadcasts wall_hit at the impact point', async () => {
    // Same base as shieldFence.test.ts: a powered fenced deck base. One laid
    // pylon and the pylon its active wall reaches give the wall.
    harness = await bootSectorTestServer({
      asteroidConfig: [],
      deck: true,
      prebuiltStructures: GATE_TEST_PREBUILT.map((p) => ({ ...p })),
    });
    const client = await harness.connectAs('player-1');
    const internals = harness.getServerRoom()!._internals;
    for (let i = 0; i < 3; i++) internals.pulseStructureGrid();
    const slice = internals.getStructuresSlice();
    const a = [...internals.structureRegistry.all()].find((r) => {
      const e = r.kind === 'shield_pylon' ? slice?.find((q) => q.id === internals.swarmRegistry.get(r.id)!.entityId) : undefined;
      return e?.shieldWallTo !== undefined && e.wallActive === true;
    });
    expect(a, 'a laid pylon projects an active wall').toBeDefined();
    const aEid = internals.swarmRegistry.get(a!.id)!.entityId;
    const bEid = slice!.find((q) => q.id === aEid)!.shieldWallTo!;
    const b = [...internals.structureRegistry.all()].find((r) => internals.swarmRegistry.get(r.id)?.entityId === bEid)!;
    // The wall's midpoint, its direction, and its normal pointing OUT of the
    // base (away from the origin plate), where the bolt starts.
    const mx = (a!.x + b.x) / 2, my = (a!.y + b.y) / 2;
    const len = Math.hypot(b.x - a!.x, b.y - a!.y);
    const tx = (b.x - a!.x) / len, ty = (b.y - a!.y) / len;
    const out = ty * mx - tx * my > 0 ? 1 : -1; // (ty, -tx)·m > 0: outward
    const nx = ty * out, ny = -tx * out;

    const hits: Array<{ x: number; y: number; kind: string }> = [];
    client.onMessage('wall_hit', (m: { x: number; y: number; kind: string }) => { hits.push(m); });

    // A bolt from 200 u outside, crossing the fence at its midpoint.
    internals.spawnTestProjectile('test-shooter', mx + nx * 200, my + ny * 200, -nx * 900, -ny * 900);
    for (let i = 0; i < 20 && hits.length === 0; i++) await harness.advance(100);

    expect(hits.length, 'the client hears about the fence hit').toBeGreaterThan(0);
    expect(hits[0]!.kind).toBe('bolt');
    const dx = hits[0]!.x - mx, dy = hits[0]!.y - my;
    expect(Math.abs(dx * nx + dy * ny)).toBeLessThan(40); // on the wall
    expect(Math.abs(dx * tx + dy * ty)).toBeLessThan(10); // where the bolt crossed it
  }, 25_000);
});
