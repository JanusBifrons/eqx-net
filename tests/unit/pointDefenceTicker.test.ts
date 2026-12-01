/**
 * Point defence in the REAL WeaponMountTicker (plan ordnance 1b): a capital's
 * `pdc` mounts pick hostile missiles (ordnance candidates from
 * `visitOrdnance`), lock (short fixed lock) and fire at them; they never pick
 * or fire at a ship, and never at a friendly missile. The missile frigate
 * (no turret fire control) runs its PD mount on its own.
 */
import { describe, expect, it } from 'vitest';
import { WeaponMountTicker, type SwarmRecord } from '../../src/server/rooms/WeaponMountTicker';
import type { MissileNearVisitor } from '../../src/server/rooms/MissileSimulation';
import { getShipKind } from '../../src/shared-types/shipKinds';
import { isOrdnanceOnlyWeapon } from '../../src/core/combat/pointDefence';
import { SAB_TOTAL_BYTES, SLOT_X_OFF, SLOT_Y_OFF, SLOT_ANGLE_OFF, slotBase } from '../../src/shared-types/sabLayout';
import type { ShipState } from '../../src/server/rooms/schema/SectorState';

interface Missile { x: number; y: number; hostileTo: (id: string) => boolean }

function rig(shipKind: string, missiles: Missile[]) {
  const sab = new Float32Array(new ArrayBuffer(SAB_TOTAL_BYTES));
  const b = slotBase(10);
  sab[b + SLOT_X_OFF] = 0;
  sab[b + SLOT_Y_OFF] = 0;
  sab[b + SLOT_ANGLE_OFF] = 0;
  const recs: SwarmRecord[] = [{ id: 'cap', slot: 10, kind: 1, shipKind }];
  const players = new Map([['p1', 0]]);
  const poses = new Map([['p1', { x: 900, y: 0, vx: 0, vy: 0, angle: 0 }]]);
  const ship = { alive: true, isActive: true, kind: 'fighter' } as unknown as ShipState;
  const keys = missiles.map((_, i) => `missile-${i}`);
  let tick = 0;
  const fired: Array<{ mount: number; target: string }> = [];
  const t: WeaponMountTicker = new WeaponMountTicker({
    sabF32: sab,
    playerToSlot: players,
    swarmRegistry: { all: () => recs, size: () => 1 },
    shipPoseCache: poses,
    getActiveShip: () => ship,
    aiController: { getBehaviour: () => ({ hostileTo: new Set(['p1']) }) },
    swarmHealth: () => new Map(),
    resolveSlotMounts: (k) => k.mounts,
    resolveInstanceMounts: () => getShipKind('fighter').mounts,
    resolveInstanceFireMounts: () => getShipKind('fighter').mounts,
    currentTick: () => tick,
    fireBlocked: () => false, // every pilot lock complete
    fireDroneMount: (id, i) => { fired.push({ mount: i, target: t.droneMountTargetIds.get(id)![i]! }); },
    visitOrdnance: (v: MissileNearVisitor) => {
      missiles.forEach((m, i) => v(i, m.x, m.y, 0, 0, 4, 'raider', m.hostileTo, keys[i]!));
    },
  });
  const mounts = getShipKind(shipKind).mounts;
  const run = (ticks: number) => { const end = tick + ticks; for (; tick < end; tick++) t.tickDrone(); };
  return { t, fired, run, mounts };
}

describe('capital point defence', () => {
  it('PDC mounts fire at a hostile missile and never at the pilot', () => {
    const { fired, run, mounts } = rig('battleship', [{ x: -1500, y: -200, hostileTo: () => true }]);
    run(600);
    const pd = fired.filter((f) => isOrdnanceOnlyWeapon(mounts[f.mount]!.weaponId));
    expect(pd.length).toBeGreaterThan(0);
    expect(pd.every((f) => f.target === 'missile-0')).toBe(true);
    // No gun mount took the missile.
    expect(fired.filter((f) => f.target === 'missile-0').every((f) => isOrdnanceOnlyWeapon(mounts[f.mount]!.weaponId))).toBe(true);
  });

  it('with no missiles, PDC mounts hold fire (the pilot is not theirs)', () => {
    const { fired, run, mounts } = rig('battleship', []);
    run(600);
    expect(fired.some((f) => isOrdnanceOnlyWeapon(mounts[f.mount]!.weaponId))).toBe(false);
  });

  it('a friendly missile is never engaged', () => {
    const { fired, run } = rig('battleship', [{ x: -1500, y: -200, hostileTo: () => false }]);
    run(600);
    expect(fired.some((f) => f.target === 'missile-0')).toBe(false);
  });

  it('the missile frigate\'s PD mount engages a hostile missile on its own', () => {
    const { fired, run, mounts } = rig('missile-frigate', [{ x: -600, y: 0, hostileTo: () => true }]);
    run(600);
    const pd = fired.filter((f) => isOrdnanceOnlyWeapon(mounts[f.mount]!.weaponId));
    expect(pd.length).toBeGreaterThan(0);
    expect(pd.every((f) => f.target === 'missile-0')).toBe(true);
  });
});
