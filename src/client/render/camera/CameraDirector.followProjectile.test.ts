/**
 * `followProjectile` (docs/architecture/cinematic-camera.md "Projectile follow"):
 * the director over a real `ProjectileLatch` and a plain `mirror.projectiles`
 * map, the way `pixi/cameraDirector.ts` wires them.
 */
import { describe, it, expect } from 'vitest';
import {
  CameraDirector,
  FOLLOW_PROJECTILE_IMPACT_SMOOTH_MS,
  FOLLOW_PROJECTILE_SMOOTH_MS,
  type CameraTargetLookup,
  type DirectorTarget,
  type MutablePoint,
} from './CameraDirector.js';
import { ProjectileLatch, projectilePixiPose } from './projectileLatch.js';
import type { ProjectileRenderState } from '@core/contracts/IRenderer.js';
import type { CameraCue } from '@core/contracts/cameraScript.js';

const SHOOTER = 'p1';

/** Shooter sprite at pixi (0, 0); shells in `shells` (game space). */
function world(): { shells: Map<string, ProjectileRenderState>; lookup: CameraTargetLookup } {
  const shells = new Map<string, ProjectileRenderState>();
  const latch = new ProjectileLatch();
  const owner = (s: string): string => (s === 'local' ? SHOOTER : s);
  const lookup: CameraTargetLookup = {
    pose(id: string, out: MutablePoint) {
      if (id !== SHOOTER && id !== 'local') return false;
      out.x = 0;
      out.y = 0;
      return true;
    },
    groupBounds: () => 0,
    idsBounds: () => 0,
    viewport(out: MutablePoint) {
      out.x = 1000;
      out.y = 500;
    },
    armProjectileLatch: (s, w) => latch.arm(shells, owner(s), w),
    latchProjectile: (s, w) => latch.latch(shells, owner(s), w),
    projectilePose: (id, out, vel) => projectilePixiPose(shells, id, out, vel),
  };
  return { shells, lookup };
}

function shell(x: number, y: number, vx: number, vy: number, over: Partial<ProjectileRenderState> = {}): ProjectileRenderState {
  return { x, y, vx, vy, ownerId: SHOOTER, weaponId: 'railgun', event: true, isGhost: false, ...over };
}

function out(): DirectorTarget {
  return { x: 0, y: 0, zoom: 1, smoothMs: 0 };
}

const follow = (leadMs?: number, weapon?: string): CameraCue[] => [
  { atMs: 0, shot: { kind: 'followProjectile', shooter: SHOOTER, zoom: 1.5, ...(weapon ? { weapon } : {}), ...(leadMs !== undefined ? { leadMs } : {}) } },
];

describe('CameraDirector followProjectile', () => {
  it('tracks the shooter until it fires', () => {
    const { lookup } = world();
    const d = new CameraDirector();
    d.play(follow(), 0);
    const o = out();
    expect(d.update(10, lookup, o)).toBe('active');
    expect(o).toMatchObject({ x: 0, y: 0, zoom: 1.5, smoothMs: 450 });
  });

  it('rides a new shell: Y-flipped pose + its exact velocity lead on a short spring', () => {
    const { shells, lookup } = world();
    const d = new CameraDirector();
    d.play(follow(100), 0);
    d.update(10, lookup, out());
    shells.set('s1', shell(1000, 200, 3000, -600));
    const o = out();
    d.update(26, lookup, o);
    const lead = 100 + FOLLOW_PROJECTILE_SMOOTH_MS;
    // pixi y = -game y; velocity u/s → u/ms.
    expect(o.x).toBeCloseTo(1000 + 3 * lead);
    expect(o.y).toBeCloseTo(-200 + 0.6 * lead);
    expect(o.smoothMs).toBe(FOLLOW_PROJECTILE_SMOOTH_MS);
    expect(o.zoom).toBe(1.5);
  });

  it('ignores shells already in flight, ghosts, other shooters and other guns', () => {
    const { shells, lookup } = world();
    shells.set('old', shell(500, 0, 3000, 0));
    const d = new CameraDirector();
    d.play(follow(0, 'railgun'), 0);
    d.update(10, lookup, out());
    shells.set('ghost', shell(600, 0, 3000, 0, { isGhost: true }));
    shells.set('other', shell(700, 0, 3000, 0, { ownerId: 'p2' }));
    shells.set('cannon', shell(800, 0, 3000, 0, { weaponId: 'cannon' }));
    shells.set('bolt', shell(900, 0, 3000, 0, { event: false }));
    const o = out();
    d.update(26, lookup, o);
    expect(o).toMatchObject({ x: 0, y: 0 }); // still on the shooter
    shells.set('rail', shell(2000, 0, 3000, 0));
    d.update(42, lookup, o);
    expect(o.x).toBeCloseTo(2000 + 3 * FOLLOW_PROJECTILE_SMOOTH_MS);
  });

  it('keeps riding through a pass-through hit and holds the last drawn pose once gone', () => {
    const { shells, lookup } = world();
    const d = new CameraDirector();
    d.play(follow(0), 0);
    d.update(10, lookup, out());
    shells.set('s1', shell(1000, 0, 3000, 0));
    d.update(26, lookup, out());
    shells.set('s1', shell(1048, 50, 3000, 0)); // pierced: still flying
    const o = out();
    d.update(42, lookup, o);
    expect(o.x).toBeCloseTo(1048 + 3 * FOLLOW_PROJECTILE_SMOOTH_MS);
    shells.delete('s1'); // the hit that stopped it
    d.update(58, lookup, o);
    expect(o).toMatchObject({ x: 1048, y: -50, smoothMs: FOLLOW_PROJECTILE_IMPACT_SMOOTH_MS });
  });

  it('waitZoom frames the shooter wider; latchEaseMs glides the hand-over to the ride', () => {
    const { shells, lookup } = world();
    const d = new CameraDirector();
    d.play([{ atMs: 0, smoothMs: 600, shot: { kind: 'followProjectile', shooter: SHOOTER, zoom: 1.5, waitZoom: 0.4, latchEaseMs: 1000 } }], 0);
    const o = out();
    d.update(10, lookup, o);
    expect(o).toMatchObject({ x: 0, y: 0, zoom: 0.4, smoothMs: 600 });
    shells.set('s1', shell(1000, 0, 3000, 0));
    d.update(100, lookup, o); // latched: the spring starts at the cue's
    expect(o.zoom).toBe(1.5);
    expect(o.smoothMs).toBeCloseTo(600);
    expect(o.x).toBeCloseTo(1000 + 3 * 600); // the lead cancels that spring's lag
    d.update(600, lookup, o); // half way: smoothstep(0.5) = 0.5
    expect(o.smoothMs).toBeCloseTo(600 + (FOLLOW_PROJECTILE_SMOOTH_MS - 600) * 0.5);
    d.update(1200, lookup, o); // eased in
    expect(o.smoothMs).toBe(FOLLOW_PROJECTILE_SMOOTH_MS);
  });

  it('waitOffsetX/Y frame the gun off the shooter centre while waiting (game Y-up)', () => {
    const { lookup } = world();
    const d = new CameraDirector();
    d.play([{ atMs: 0, shot: { kind: 'followProjectile', shooter: SHOOTER, zoom: 1, waitOffsetX: 300, waitOffsetY: 500 } }], 0);
    const o = out();
    d.update(10, lookup, o);
    expect(o).toMatchObject({ x: 300, y: -500 });
  });

  it('never re-latches within the cue', () => {
    const { shells, lookup } = world();
    const d = new CameraDirector();
    d.play(follow(0), 0);
    d.update(10, lookup, out());
    shells.set('s1', shell(1000, 40, 3000, 0));
    d.update(26, lookup, out());
    shells.delete('s1');
    d.update(42, lookup, out());
    shells.set('s2', shell(-4000, 0, 3000, 0));
    const o = out();
    d.update(58, lookup, o);
    expect(o).toMatchObject({ x: 1000, y: -40 });
  });

  it('a later cue re-arms: the next followProjectile latches a fresh shell', () => {
    const { shells, lookup } = world();
    const d = new CameraDirector();
    d.play(
      [
        { atMs: 0, shot: { kind: 'followProjectile', shooter: SHOOTER, zoom: 1 } },
        { atMs: 1000, shot: { kind: 'followProjectile', shooter: SHOOTER, zoom: 1 } },
      ],
      0,
    );
    d.update(10, lookup, out());
    shells.set('s1', shell(1000, 0, 0, 0));
    d.update(26, lookup, out());
    const o = out();
    d.update(1010, lookup, o); // new cue: s1 is in flight, so it is skipped
    expect(o).toMatchObject({ x: 0, y: 0 });
    shells.set('s2', shell(3000, 40, 0, 0));
    d.update(1026, lookup, o);
    expect(o).toMatchObject({ x: 3000, y: -40 });
  });
});
