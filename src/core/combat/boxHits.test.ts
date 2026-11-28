/**
 * Phase V — weapons hit a structure's FOOTPRINT box, not its bounding circle.
 * From structure shapes S1a a structure's box is one kind-frame polygon
 * (`boxHitParts`) hit on the one turned-polygon path every fire path uses for
 * kind-2 records (`wreckRayHit` / `wreckSweepHit` with padded parts:
 * PlayerFireResolver, AiFireResolver, ProjectilePipeline, MissileSimulation).
 */
import { gateColliderParts } from '../structures/gateGeometry.js';
import { boxHitParts, structureHitBound } from '../structures/structureHitParts.js';
import { GATE_DEPTH, GATE_POSTS } from '../../shared-types/structureKinds/gatePosts.js';
import { describe, expect, it } from 'vitest';
import { rayHitsSphere } from './Weapons.js';
import { wreckRayHit, wreckSweepHit } from '../destruction/wreckHits.js';

const SOLAR = boxHitParts(180, 75);
const SOLAR_R = Math.hypot(180, 75);
const ray = (fx: number, fy: number, dx: number, dy: number, max: number, cx: number, cy: number) =>
  wreckRayHit(SOLAR, SOLAR_R, fx, fy, dx, dy, max, cx, cy, 0);
const sweep = (fx: number, fy: number, sx: number, sy: number, r: number, cx: number, cy: number) =>
  wreckSweepHit(SOLAR, SOLAR_R, fx, fy, sx, sy, r, cx, cy, 0, true);

describe('structure box ray hits', () => {
  it('hits the near face at the right distance', () => {
    // Box 360×150 (a Solar) at (500, 0); ray from the origin along +x.
    expect(ray(0, 0, 1, 0, 2000, 500, 0)).toBeCloseTo(320, 6);
  });

  it("misses the bounding circle's empty corner — a beam that grazes past the box", () => {
    // Ray along y = 120 (above the 75 half-height) passes the box but crosses
    // its 195-radius bounding circle.
    expect(ray(0, 120, 1, 0, 2000, 500, 0)).toBeNull();
    expect(rayHitsSphere(0, 120, 1, 0, 2000, 500, 0, 195)).not.toBeNull();
  });

  it('respects max distance and handles axis-parallel rays + rays starting inside', () => {
    expect(ray(0, 0, 1, 0, 300, 500, 0)).toBeNull(); // face at 320
    expect(ray(500, -1000, 0, 1, 2000, 500, 0)).toBeCloseTo(925, 6);
    expect(ray(500, 0, 1, 0, 2000, 500, 0)).toBe(0); // inside
    expect(ray(0, 0, -1, 0, 2000, 500, 0)).toBeNull(); // pointing away
  });
});

describe('structure box projectile sweeps', () => {
  it('a bolt sweeping into a box hits at the grown face', () => {
    const r = sweep(0, 0, 400, 0, 5, 500, 0)!;
    expect(r.entry).toBeCloseTo(315, 6); // 320 − projectile radius 5
    expect(r.hitX).toBeCloseTo(315, 6);
  });

  it('a step that stops short (or passes the corner gap) is a miss', () => {
    expect(sweep(0, 0, 200, 0, 5, 500, 0)).toBeNull();
    expect(sweep(0, 100, 1000, 0, 5, 500, 0)).toBeNull(); // 100 > 75 + 5
  });

  it('the grown box is mitred, as the old padded box: a corner graze hits', () => {
    // Level with the grown corner (180 + 5, 75 + 5): a round corner would
    // meet it ~3 u later (x ≈ 682.2), the mitred one at the full face.
    expect(wreckSweepHit(SOLAR, SOLAR_R, 900, 79.5, -800, 0, 5, 500, 0, 0, true)!.entry).toBeCloseTo(900 - 685, 6);
    expect(wreckSweepHit(SOLAR, SOLAR_R, 900, 80.5, -800, 0, 5, 500, 0, 0, true)).toBeNull();
  });
});

describe('gate parts (phase V gates)', () => {
  const parts = gateColliderParts('shield_gate')!; // towers either side of the opening
  const R = structureHitBound('shield_gate');
  const HH = GATE_DEPTH / 2, POST_X = GATE_POSTS[1]![0];

  it('a shot straight through the gap misses the gate', () => {
    expect(wreckRayHit(parts, R, 0, -500, 0, 1, 1000, 0, 0, 0)).toBeNull();
    expect(wreckSweepHit(parts, R, 0, -100, 0, 200, 5, 0, 0, 0, true)).toBeNull();
  });

  it('a shot at a post hits the post face', () => {
    expect(wreckRayHit(parts, R, POST_X, -500, 0, 1, 1000, 0, 0, 0)).toBeCloseTo(500 - HH);
    expect(wreckSweepHit(parts, R, POST_X, -100, 0, 200, 5, 0, 0, 0, true)!.entry).toBeCloseTo(100 - HH - 5);
  });

  it('turned a quarter, the post sits on the other axis', () => {
    // At 90° local +x maps to world +y: the post at local x = POST_X is at world y = POST_X.
    expect(wreckRayHit(parts, R, 500, POST_X, -1, 0, 1000, 0, 0, Math.PI / 2)).toBeCloseTo(500 - HH);
    expect(wreckRayHit(parts, R, 500, 0, -1, 0, 1000, 0, 0, Math.PI / 2)).toBeNull();
  });
});
