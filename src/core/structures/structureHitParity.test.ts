/**
 * Structure shapes S1a: gates, pads, door leaves and plain structures moved
 * from axis boxes to kind-frame polygons hit on the one turned-polygon path
 * (`wreckRayHit` / `wreckSweepHit`, as wreck pieces). Every part is still a
 * rectangle, so every shot must land exactly as before: the same rays hit and
 * miss, at the same distances, for a thin beam, a wide beam and a projectile
 * sweep. `structureHitParity.golden.ts` holds what the old box path answered
 * for these rays (`structureHitParity.cases.ts`).
 *
 * S2b: a plain kind is now hit as its true outline (`structureParts`), which
 * sits inside or on its old footprint box. Its rows are checked two ways: the
 * box golden bounds it (a box miss stays a miss; a hit lands no nearer than
 * the box hit), and `STRUCTURE_HIT_GOLDEN_OUTLINE` pins the outline answers.
 * S5: the Shipyard is hit as its option-B parts (`STRUCTURE_HIT_GOLDEN_B`):
 * its frame is unchanged, so every old box hit still hits, no farther.
 * S6: the turrets + defence kinds are hit as their option-B parts; they have
 * no box row (their parts reach far past the old box), so their B rows alone
 * pin them, on rays sized to the parts' box (`fp`).
 * A-solar: the Solar is hit as its option-B parts too; its core shrank, so it
 * has no box row and its B rows alone pin it.
 */
import { describe, expect, it } from 'vitest';
import { wreckRayHit, wreckSweepHit } from '../destruction/wreckHits.js';
import { STRUCTURE_B_SHAPES_LIVE as B_LIVE } from '../../shared-types/structureKinds/outline.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { doorRestPos, writeDoorLeafParts } from './doorLeafBoxes.js';
import { structureHitBound, structureHitParts } from './structureHitParts.js';
import {
  PLAIN_KIND,
  PARITY_BEAM_HW,
  PARITY_CX,
  PARITY_CY,
  PARITY_PROJ_R,
  PARITY_TARGETS,
  parityRays,
} from './structureHitParity.cases.js';
import { isHexPadKind } from '../../shared-types/teleport.js';
import {
  STRUCTURE_HIT_GOLDEN as GOLDEN,
  STRUCTURE_HIT_GOLDEN_B as B_ROWS,
  STRUCTURE_HIT_GOLDEN_OUTLINE as OUTLINE,
} from './structureHitParity.golden.js';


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

/** Targets every ray hits: square on, the Solar's spine and arms join its
 *  parts into one building, so no case ray passes through it (its rows still
 *  pin each distance; `solar 30` pins its misses). */
const ALL_HIT: ReadonlySet<string> = new Set(['solar 0', 'solar 90']);

/** A plain kind's outline answer against the box's: a box miss must stay a
 *  miss (an outline hit outside the box is a bug); a hit is no nearer. */
function expectInsideBox(got: number | null, box: number | null | undefined, tol: number, what: string): void {
  if (box === null || box === undefined) expect(got, `${what}: hit outside the box`).toBeNull();
  else if (got !== null) expect(got, what).toBeGreaterThan(box - tol);
}

/** A B-shape kind that kept its old parts and gained more (the Shipyard's
 *  wedges): every old hit still hits, no farther. */
function expectCoversBox(got: number | null, box: number | null | undefined, tol: number, what: string): void {
  if (box !== null && box !== undefined) {
    expect(got, `${what}: an old hit missed`).not.toBeNull();
    expect(got!, what).toBeLessThan(box + tol);
  }
}

describe('structure hits: polygon path = the old box path (S1a); plain kinds on the outline (S2b)', () => {
  for (const t of PARITY_TARGETS) {
    // The hex chamber (S7) has no box path left to match: its walls and towers
    // are polygons (`HEX_CHAMBER_PARTS`), pinned in gateLogic.test.ts.
    if (isHexPadKind(t.kind)) continue;
    it(t.name, () => {
      // No box row for a kind whose parts reach past its old box (S6) or that
      // went live with a smaller core (the Solar): its B rows are its only pin.
      const box = GOLDEN[t.name];
      const outline = t.kind === PLAIN_KIND ? OUTLINE[t.name] : undefined;
      if (t.kind === PLAIN_KIND) expect(outline, 'outline golden row').toBeDefined();
      const bRow = B_ROWS[t.name];
      if ((B_LIVE as ReadonlySet<string>).has(t.kind)) expect(bRow, 'B golden row').toBeDefined();
      const want = outline ?? bRow ?? box;
      expect(want, 'golden row').toBeDefined();
      if (want === undefined) return;
      const [w, h] = t.fp ?? [getStructureKind(t.kind).footprint.w, getStructureKind(t.kind).footprint.h];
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
          if (outline !== undefined) {
            const [bt, bw, bs] = box![i]!;
            expectInsideBox(a, bt, tol, `${label} ray ${i} thin vs box`);
            expectInsideBox(b, bw, tol, `${label} ray ${i} wide vs box`);
            expectInsideBox(s ? s.entry : null, bs, tol, `${label} ray ${i} sweep vs box`);
          }
          if (bRow !== undefined && box !== undefined) {
            const [bt, bw, bs] = box[i]!;
            expectCoversBox(a, bt, tol, `${label} ray ${i} thin covers box`);
            expectCoversBox(b, bw, tol, `${label} ray ${i} wide covers box`);
            expectCoversBox(s ? s.entry : null, bs, tol, `${label} ray ${i} sweep covers box`);
          }
          if (a !== null) hits++;
        });
      }
      // Both hits and misses are exercised, except where the parts leave no
      // gap a ray can pass (ALL_HIT).
      expect(hits).toBeGreaterThan(0);
      if (!ALL_HIT.has(t.name)) expect(hits).toBeLessThan(rays.length * ANGLES.length);
    });
  }
});
