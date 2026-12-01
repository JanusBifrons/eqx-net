/**
 * Sensors S3a (#19): a player lock needs its side to see the target
 * (docs/architecture/sensors.md "Locks"). The `trackable` dep stands in for
 * `SensorSubsystem.lockTrackable`; the shared `stepLock` reads it.
 */
import { describe, expect, it } from 'vitest';
import { LockSubsystem, type LockSubsystemDeps, type LockTargetView } from './LockSubsystem.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { newLock, stepLock } from '../../core/combat/lockState.js';

const still = (x: number): LockTargetView => ({ x, y: 0, vx: 0, vy: 0, angle: 0, ship: false, kindId: null, shieldUp: false, radius: 30, hostile: true, terrain: false });

function harness(withGate: boolean): { locks: LockSubsystem; seen: Set<string>; auto: { key: string | null } } {
  const targets = new Map<string, LockTargetView>([['s:1', still(200)], ['s:2', still(250)]]);
  const seen = new Set<string>();
  const auto = { key: null as string | null };
  const deps: LockSubsystemDeps = {
    resolveTarget: (_p, key, out) => { const t = targets.get(key); if (!t) return false; Object.assign(out, t); return true; },
    shooterPose: (_p, out) => { out.x = 0; out.y = 0; out.vx = 0; out.vy = 0; out.angle = 0; return true; },
    shipOf: () => ({ kind: getShipKind('fighter'), activated: [] }),
    autoPick: () => auto.key,
    commitHostileAct: () => {},
    refreshHostility: () => {},
    ...(withGate ? { trackable: (_p: string, key: string) => seen.has(key) } : {}),
  };
  const locks = new LockSubsystem(deps);
  locks.enable('p1', false, 'manual');
  return { locks, seen, auto };
}
const steps = (l: LockSubsystem, n: number): void => { for (let i = 0; i < n; i++) l.step(); };
const stageOf = (l: LockSubsystem, key: string): number | undefined => l.wireFor('p1')?.find((g) => g.id === 'primary')?.l.find((x) => x.t === key)?.s;

describe('sensors S3a: locks need the side to see the target', () => {
  it('lock_request is refused for a GONE target and accepted for a SEEN / FADING one', () => {
    const h = harness(true);
    expect(h.locks.requestLock('p1', 'primary', 's:1')).toBe(false);
    expect(h.locks.wireFor('p1')?.[0]?.l ?? []).toEqual([]);
    h.seen.add('s:1');
    expect(h.locks.requestLock('p1', 'primary', 's:1')).toBe(true);
  });

  it('an in-progress lock fails as soon as the target goes GONE', () => {
    const h = harness(true);
    h.seen.add('s:1');
    h.locks.requestLock('p1', 'primary', 's:1');
    steps(h.locks, 2);
    expect(stageOf(h.locks, 's:1')).toBe(1); // acquiring
    h.seen.delete('s:1');
    steps(h.locks, 1);
    expect(stageOf(h.locks, 's:1')).toBeUndefined();
  });

  it('a completed lock holds when its target is not trackable (it is the sensor), and is visited by forEachLocked', () => {
    const h = harness(true);
    h.seen.add('s:1');
    h.locks.requestLock('p1', 'primary', 's:1');
    steps(h.locks, 40);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    h.seen.delete('s:1');
    steps(h.locks, 40);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    const got: string[] = [];
    h.locks.forEachLocked({ locked: (id, key) => { got.push(`${id}>${key}`); } });
    expect(got).toEqual(['p1>s:1']);
  });

  it('AUTO never picks a GONE target', () => {
    const h = harness(true);
    h.locks.setMode('p1', 'primary', 'auto');
    h.auto.key = 's:2';
    steps(h.locks, 3);
    expect(stageOf(h.locks, 's:2')).toBeUndefined();
    h.seen.add('s:2');
    steps(h.locks, 1);
    expect(stageOf(h.locks, 's:2')).toBe(1);
  });

  it('switch off (no trackable dep): unchanged, every target locks', () => {
    const h = harness(false);
    expect(h.locks.requestLock('p1', 'primary', 's:1')).toBe(true);
    steps(h.locks, 40);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
  });
});

describe('stepLock trackable (the one shared gate)', () => {
  it('default true: identical to before for every stage', () => {
    for (const hostile of [true, false]) {
      const a = newLock('k', hostile), b = newLock('k', hostile);
      for (let i = 0; i < 30; i++) expect(stepLock(a, 0.1, 1, 1, 1.5)).toBe(stepLock(b, 0.1, 1, 1, 1.5, 1.5, true));
      expect(a).toEqual(b);
    }
  });
  it('false: a failsafe or acquiring lock drops; a LOCKED one is untouched', () => {
    expect(stepLock(newLock('k', false), 0.1, 1, 1, 1.5, 1.5, false)).toBe('dropped');
    expect(stepLock(newLock('k', true), 0.1, 1, 1, 1.5, 1.5, false)).toBe('dropped');
    const l = newLock('k', true);
    l.stage = 'locked'; l.progress = 1;
    expect(stepLock(l, 0.1, 1, 1, 1.5, 1.5, false)).toBe('none');
    expect(l.stage).toBe('locked');
    // Range breaks keep the existing lostGrace contract.
    expect(stepLock(l, 1, Infinity, 1, 1.5, 1.5, false)).toBe('none');
    expect(stepLock(l, 0.6, Infinity, 1, 1.5, 1.5, false)).toBe('dropped');
  });
});
