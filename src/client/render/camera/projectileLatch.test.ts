import { describe, it, expect } from 'vitest';
import { LATCH_SEEN_CAP, ProjectileLatch, projectilePixiPose } from './projectileLatch.js';
import type { ProjectileRenderState } from '@core/contracts/IRenderer.js';

const shell = (ownerId: string, over: Partial<ProjectileRenderState> = {}): ProjectileRenderState => ({
  x: 10, y: 20, vx: 3000, vy: -1500, ownerId, weaponId: 'railgun', event: true, ...over,
});

describe('projectilePixiPose', () => {
  it('flips Y and converts u/s to pixi u/ms', () => {
    const m = new Map([['a', shell('p1')]]);
    const p = { x: 0, y: 0 };
    const v = { x: 0, y: 0 };
    expect(projectilePixiPose(m, 'a', p, v)).toBe(true);
    expect(p).toEqual({ x: 10, y: -20 });
    expect(v).toEqual({ x: 3, y: 1.5 });
  });

  it('is false for a missing or non-event projectile', () => {
    const m = new Map([['b', shell('p1', { event: false })]]);
    const p = { x: 0, y: 0 };
    expect(projectilePixiPose(m, 'a', p, p)).toBe(false);
    expect(projectilePixiPose(m, 'b', p, p)).toBe(false);
    expect(projectilePixiPose(undefined, 'a', p, p)).toBe(false);
  });
});

describe('ProjectileLatch', () => {
  it('latches only shells fired after arm', () => {
    const m = new Map([['old', shell('p1')]]);
    const l = new ProjectileLatch();
    l.arm(m, 'p1', undefined);
    expect(l.latch(m, 'p1', undefined)).toBeNull();
    m.set('new', shell('p1'));
    expect(l.latch(m, 'p1', undefined)).toBe('new');
  });

  it('re-arming forgets the old seen list', () => {
    const m = new Map([['a', shell('p1')]]);
    const l = new ProjectileLatch();
    l.arm(m, 'p1', undefined);
    l.arm(new Map(), 'p1', undefined);
    expect(l.latch(m, 'p1', undefined)).toBe('a');
  });

  it(`remembers at most ${LATCH_SEEN_CAP} in-flight shells`, () => {
    const m = new Map<string, ProjectileRenderState>();
    for (let i = 0; i <= LATCH_SEEN_CAP; i++) m.set(`s${i}`, shell('p1'));
    const l = new ProjectileLatch();
    l.arm(m, 'p1', undefined);
    expect(l.latch(m, 'p1', undefined)).toBe(`s${LATCH_SEEN_CAP}`);
  });
});
