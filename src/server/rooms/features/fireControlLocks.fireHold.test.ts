/**
 * Ship intent S0: `FireControlLocks.mountFireHold` names which part of the
 * mount fire gate refused (no lock / out of reach / off bearing / line
 * blocked), and `mountBearsOnLock` stays its yes/no (the gate itself is
 * still `mountFiresOn`, #15).
 */
import { describe, it, expect } from 'vitest';
import { FireControlLocks, type FireControlLocksHost } from './fireControlLocks.js';
import { fillFireTargetShape, type FireTargetShape } from '../../../core/combat/fireControlBearing.js';
import { mountWeaponReach } from '../../../core/combat/mountReach.js';
import { FIRE_HOLD } from '../../../shared-types/fireHold.js';

/** A lock helper whose lock (if any) is a kindless circle at (0, d), seen
 *  from a mount at the origin. */
function locks(d: number, opts: { locked?: boolean; lineHeld?: boolean } = {}): FireControlLocks {
  return Object.assign(new FireControlLocks({ lineHeld: () => opts.lineHeld === true } as unknown as FireControlLocksHost), {
    locksFor: () => ({ aimKeyFor: () => (opts.locked === false ? null : 'r:1') }),
    lockOwner: (pid: string) => pid,
    resolveLockTarget: (_o: string, _k: string, out: FireTargetShape) => {
      fillFireTargetShape(out, 0, d, 0, false, null, false, 0);
      return true;
    },
  });
}

describe('FireControlLocks.mountFireHold — why a mount may not fire', () => {
  const reach = mountWeaponReach({ weaponId: 'laser', size: undefined });
  const hold = (fc: FireControlLocks, angle: number): number => fc.mountFireHold('p1', 'm', 0, 0, 0, angle, 'laser', undefined);

  it('firing when in reach and on bearing (and mountBearsOnLock agrees)', () => {
    const fc = locks(reach * 0.5);
    expect(hold(fc, 0)).toBe(FIRE_HOLD.firing);
    expect(fc.mountBearsOnLock('p1', 'm', 0, 0, 0, 0, 'laser', undefined)).toBe(true);
  });

  it('no_lock when the group has no lock', () => {
    expect(hold(locks(reach * 0.5, { locked: false }), 0)).toBe(FIRE_HOLD.noLock);
  });

  it('out_of_reach beyond the mount reach, even on bearing', () => {
    const fc = locks(reach * 1.5);
    expect(hold(fc, 0)).toBe(FIRE_HOLD.outOfReach);
    expect(fc.mountBearsOnLock('p1', 'm', 0, 0, 0, 0, 'laser', undefined)).toBe(false);
  });

  it('off_bearing in reach but the barrel points away', () => {
    expect(hold(locks(reach * 0.5), Math.PI / 2)).toBe(FIRE_HOLD.offBearing);
  });

  it('line_blocked when a beam line is held', () => {
    expect(hold(locks(reach * 0.5, { lineHeld: true }), 0)).toBe(FIRE_HOLD.lineBlocked);
  });
});
