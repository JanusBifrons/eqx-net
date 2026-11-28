/**
 * Structure shapes S1a: gates, pads, door leaves and plain structures moved
 * from axis boxes to kind-frame polygons hit on the one turned-polygon path
 * (`wreckRayHit` / `wreckSweepHit`, as wreck pieces). Every part is still a
 * rectangle, so every shot must land exactly as before: the same rays hit and
 * miss, at the same distances, for a thin beam, a wide beam and a projectile
 * sweep. `structureHitParity.golden.ts` holds what the old box path answered
 * for these rays (`structureHitParity.cases.ts`).
 */
import { describe, expect, it } from 'vitest';
import { wreckRayHit, wreckSweepHit } from '../destruction/wreckHits.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { doorRestPos, writeDoorLeafParts } from './doorLeafBoxes.js';
import { structureHitBound, structureHitParts } from './structureHitParts.js';
import {
  PARITY_BEAM_HW,
  PARITY_CX,
  PARITY_CY,
  PARITY_PROJ_R,
  PARITY_TARGETS,
  parityRays,
} from './structureHitParity.cases.js';
import { STRUCTURE_HIT_GOLDEN as GOLDEN } from './structureHitParity.golden.js';


/** Same hit/miss; the same distance to within `tol`. */
function expectSame(
  got: number | null,
  want: number | null | undefined,
  tol: number,
  what: string,
): void {
  if (want === null || want === undefined) expect(got, what).toBeNull();
  else {
    expect(got, what).not.toBeNull();
    expect(Math.abs(got! - want), `${what}: ${got} vs ${want}`).toBeLessThan(tol);
  }
}

/** The exact turn matches the box path to 1e-3 u (sin/cos round-off at a 30° turn,
 *  stretched along a grazing ray). The
 *  body's angle as stored (a float32 on the SAB) puts a quarter-turned edge
 *  ~1e-5 u off exact, which a grazing ray stretches to ~1e-3 u along its
 *  length: same hits and misses, distance to 1e-2 u. */
const ANGLES: ReadonlyArray<{ label: string; of: (deg: number) => number; tol: number }> = [
  { label: 'exact', of: (deg) => (deg * Math.PI) / 180, tol: 1e-3 },
  { label: 'float32', of: (deg) => Math.fround((deg * Math.PI) / 180), tol: 1e-2 },
];

describe('structure hits: polygon path = the old box path (S1a)', () => {
  for (const t of PARITY_TARGETS) {
    it(t.name, () => {
      const want = GOLDEN[t.name]!;
      expect(want, 'golden row').toBeDefined();
      const { w, h } = getStructureKind(t.kind).footprint;
      // As SwarmSpawner + GateController: kind-frame parts, leaves posed.
      const parts = structureHitParts(t.kind, t.mirror);
      const rest = doorRestPos(t.kind);
      writeDoorLeafParts(t.kind, t.posA ?? rest, t.posB ?? rest, parts);
      const bound = structureHitBound(t.kind);
      const rays = parityRays(w, h, t.deg);
      expect(rays.length).toBe(want.length);
      let hits = 0;
      for (const { label, of, tol } of ANGLES) {
        const angle = of(t.deg);
        rays.forEach((r, i) => {
          const [thin, wide, sweep] = want[i]!;
          const a = wreckRayHit(
            parts,
            bound,
            r.fx,
            r.fy,
            r.dx,
            r.dy,
            r.max,
            PARITY_CX,
            PARITY_CY,
            angle,
          );
          const b = wreckRayHit(
            parts,
            bound,
            r.fx,
            r.fy,
            r.dx,
            r.dy,
            r.max,
            PARITY_CX,
            PARITY_CY,
            angle,
            PARITY_BEAM_HW,
          );
          const s = wreckSweepHit(
            parts,
            bound,
            r.fx,
            r.fy,
            r.dx * r.max,
            r.dy * r.max,
            PARITY_PROJ_R,
            PARITY_CX,
            PARITY_CY,
            angle,
            true,
          );
          expectSame(a, thin, tol, `${label} ray ${i} thin`);
          expectSame(b, wide, tol, `${label} ray ${i} wide`);
          expectSame(s ? s.entry : null, sweep, tol, `${label} ray ${i} sweep`);
          if (a !== null) hits++;
        });
      }
      // Both hits and misses are exercised.
      expect(hits).toBeGreaterThan(0);
      expect(hits).toBeLessThan(rays.length * ANGLES.length);
    });
  }
});
