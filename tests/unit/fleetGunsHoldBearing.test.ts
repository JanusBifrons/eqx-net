/**
 * Ship intent S1: a fleet ship's guns hold their bearing when it has no
 * target (the owner's pick: "guns keep their bearing"), where a piloted
 * ship's guns slew home. Drives the REAL WeaponMountTicker (fake room, as
 * turretsTrackWhileReloading.test.ts): the hull aims at a lock abeam, the lock
 * goes, and `tickHull(..., holdBearing)` decides what the guns do next.
 */
import { describe, expect, it } from 'vitest';
import { WeaponMountTicker } from '../../src/server/rooms/WeaponMountTicker';
import { getShipKind } from '../../src/shared-types/shipKinds';
import { SAB_TOTAL_BYTES } from '../../src/shared-types/sabLayout';
import type { ShipState } from '../../src/server/rooms/schema/SectorState';

function rig() {
  const kind = getShipKind('heavy-cruiser');
  const pose = { x: 0, y: 0, angle: 0 };
  const ship = { alive: true, isActive: true, kind: 'heavy-cruiser' } as unknown as ShipState;
  let locked = true;
  const t = new WeaponMountTicker({
    sabF32: new Float32Array(new ArrayBuffer(SAB_TOTAL_BYTES)),
    playerToSlot: new Map(),
    swarmRegistry: { all: () => [], size: () => 0 },
    shipPoseCache: new Map(),
    getActiveShip: () => undefined,
    aiController: { getBehaviour: () => undefined },
    swarmHealth: () => new Map(),
    resolveSlotMounts: (k) => k.mounts,
    resolveInstanceMounts: () => kind.mounts,
    resolveInstanceFireMounts: () => kind.mounts,
    // A target abeam to starboard while locked; nothing after.
    aimTargetFor: (_id, _m, out) => { if (!locked) return false; out.x = 3000; out.y = 0; out.vx = 0; out.vy = 0; return true; },
  });
  // Train onto the target.
  for (let i = 0; i < 600; i++) t.tickHull('h', ship, pose);
  const trained = Array.from(t.playerMountAngles.get('h')!);
  locked = false;
  return { t, ship, pose, trained };
}

describe('fleet guns hold their bearing with no target (ship intent S1)', () => {
  it('an AI-flown fleet hull keeps every gun where it was', () => {
    const { t, ship, pose, trained } = rig();
    expect(trained.some((a) => Math.abs(a) > 0.2), 'precondition: some gun trained off its rest').toBe(true);
    for (let i = 0; i < 600; i++) t.tickHull('h', ship, pose, true);
    expect(Array.from(t.playerMountAngles.get('h')!)).toEqual(trained);
  });

  it('a piloted hull (no hold) still slews its guns home', () => {
    const { t, ship, pose, trained } = rig();
    for (let i = 0; i < 600; i++) t.tickHull('h', ship, pose);
    const after = t.playerMountAngles.get('h')!;
    for (let i = 0; i < after.length; i++) {
      if (Math.abs(trained[i]!) > 0.2) expect(Math.abs(after[i]!), `mount ${i} went home`).toBeLessThan(Math.abs(trained[i]!));
    }
  });
});
