/**
 * User ruling (2026-11-02): a fence blocks every ship and shot, the owner's
 * own turret fire included — "No they don't pass through."
 *
 * Before the fix a BEAM turret applied its damage straight to the target and
 * never asked the shield walls, so it fired through any fence (its owner's or
 * anyone's), while bolts were already absorbed. This locks the beam: a turret
 * behind its own powered wall engages a drone on the far side, and the hit
 * lands on the wall, not the drone.
 *
 * Layout: the shieldFence.test base (a powered fenced deck base) plus a Solar
 * for the guns' draw, a Battery and three guns of the kind, laid by the base
 * generator: the guns stand on a bastion plate OUTSIDE the fence. The gun
 * nearest a wall is the shooter; the drone is parked inside the fence, across
 * that wall from it, inside its range.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { GATE_TEST_PREBUILT } from '../../../src/server/rooms/gateTestLayout.js';
import { getStructureKind } from '../../../src/shared-types/structureKinds.js';

type Pt = { x: number; y: number };
/** The point of segment a-b nearest p. */
function nearestOn(p: Pt, a: Pt, b: Pt): Pt {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

describe('SectorRoom integration — turret fire vs its own fence', () => {
  let harness: SectorTestHarness;
  afterEach(async () => { if (harness) await harness.cleanup(); });

  for (const kind of ['turret', 'missile_turret'] as const) it(`a ${kind}'s fire stops at its own powered wall; the drone beyond is untouched`, { timeout: 30_000 }, async () => {
    harness = await bootSectorTestServer({
      asteroidConfig: [],
      droneCount: 0,
      testMode: true,
      peacefulDrones: true,
      prebuiltStructures: [
        ...GATE_TEST_PREBUILT.map((p) => ({ ...p })),
        { kind: 'solar' },
        // A charged battery so a missile is absorbed, not an overload stun
        // (a stunned wall is open by design).
        { kind: 'battery' },
        { kind }, { kind }, { kind },
      ],
    });
    const observer = await harness.connectAs(randomUUID());
    const hits: Array<{ shooterId?: string; targetId?: string }> = [];
    observer.onMessage('damage', (e: { shooterId?: string; targetId?: string }) => hits.push(e));
    const internals = harness.getServerRoom()!._internals;
    // Missiles spend munitions: stock the Capital's hold.
    const capital = [...internals.structureRegistry.all()].find((r) => r.kind === 'capital')!;
    capital.hold = { goods: { munitions: 10 }, blueprints: [] };
    const battery = [...internals.structureRegistry.all()].find((r) => r.kind === 'battery')!;
    for (let i = 0; i < 3; i++) internals.pulseStructureGrid();
    battery.storedPower = 100_000; // full (capped at its capacity on the next pulse)
    internals.pulseStructureGrid();
    // Every formed wall (a pylon and the pylon it reaches); the gun nearest one.
    const all = [...internals.structureRegistry.all()];
    const slice = internals.getStructuresSlice();
    const eidOf = (id: string): number => internals.swarmRegistry.get(id)!.entityId;
    const walls = all.filter((r) => r.kind === 'shield_pylon').flatMap((a) => {
      const e = slice?.find((q) => q.id === eidOf(a.id));
      const b = e?.shieldWallTo !== undefined ? all.find((r) => eidOf(r.id) === e.shieldWallTo) : undefined;
      return b ? [{ a, b, active: e!.wallActive === true }] : [];
    });
    let best: { turret: (typeof all)[number]; wall: (typeof walls)[number]; at: Pt; d: number } | undefined;
    for (const turret of all.filter((r) => r.kind === kind)) {
      for (const wall of walls) {
        const at = nearestOn(turret, wall.a, wall.b);
        const d = Math.hypot(at.x - turret.x, at.y - turret.y);
        if (best === undefined || d < best.d) best = { turret, wall, at, d };
      }
    }
    expect(best, 'a gun and a wall were laid').toBeDefined();
    const { turret, wall, at, d } = best!;
    expect(wall.active, 'the wall is up').toBe(true);
    // The drone: across the wall from the gun, up to 175 u inside it, in
    // range, and clear of every other structure: a gun holds fire on a line
    // through its own side, and a big kind (the option-B Solar) can stand
    // right behind the wall, so step in only as far as the line stays clear.
    const others = all.filter((r) => r.kind !== 'shield_pylon' && r.kind !== kind);
    const clearAt = (m: number): boolean => {
      for (const r of others) {
        const px = turret.x + ((at.x - turret.x) / d) * (d + m), py = turret.y + ((at.y - turret.y) / d) * (d + m);
        if (Math.abs(px - r.x) < (r.halfW ?? r.radius) + 40 && Math.abs(py - r.y) < (r.halfH ?? r.radius) + 40) return false;
      }
      return true;
    };
    const inside = [175, 150, 125, 100, 80, 60].find(clearAt);
    expect(inside, 'room for the drone between the wall and the base').toBeDefined();
    const reach = d + inside!;
    expect(reach, 'the drone is in the gun range').toBeLessThan(getStructureKind(kind).weaponRange!);
    const ux = (at.x - turret.x) / d, uy = (at.y - turret.y) / d;
    expect(internals.spawnTestDrone('raider', turret.x + ux * reach, turret.y + uy * reach)).toBe(true);
    await harness.advance(100);
    let engaged = false;
    let fired = 0;
    observer.onMessage('missile_fired', () => fired++);
    for (let i = 0; i < 6; i++) {
      internals.tickStructureTurrets();
      if (turret.turretTargetEntityId !== undefined) engaged = true;
      await new Promise((r) => setTimeout(r, 650)); // past the turret's 600 ms beam cadence
    }
    await harness.advance(kind === 'missile_turret' ? 3000 : 200);
    expect(engaged, 'the turret did engage the drone (powered ' + JSON.stringify({ noAmmo: turret.noAmmo, drawFull: turret.drawFull }) + ')').toBe(true);
    // It did fire (munitions spent), whether the wall caught the missile in
    // flight or at the muzzle.
    if (kind === 'missile_turret') expect(capital.hold?.goods.munitions ?? 0, 'it fired (fired msgs: ' + fired + ')').toBeLessThan(10);
    // None of the guns (all outside the fence) lands a hit on the drone inside it.
    const guns = new Set(all.filter((r) => r.kind === kind).map((r) => r.id));
    const onDrone = hits.filter((h) => h.shooterId !== undefined && guns.has(h.shooterId) && h.targetId !== undefined && !String(h.targetId).startsWith('pstruct-'));
    expect(onDrone, 'no hit got through its own fence: ' + JSON.stringify(onDrone)).toEqual([]);
  });
});
