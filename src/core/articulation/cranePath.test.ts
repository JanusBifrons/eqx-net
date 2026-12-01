/**
 * structure-restyle 2g, structure shapes S8b: the dock crane's clamp never
 * swings off its apron, and its moves are smooth.
 *
 * S8b: the bay is the option-B apron, a pointy-top hex round the whole dock,
 * served by one arm on the island's centre (freight dock D1). The arm is
 * lifted over every hull ('over' layer) and stow lying back over the
 * island, so the old "never through the building" zone is gone: the island
 * is under the crane by design. What stays: for every arm and every target
 * on the apron, a reach, hold, retract and an aborted reach (retract from
 * the reach played backwards from where it got to, `craneAbortRetract`) keep the clamp tip on the apron, reach the
 * target, run straight at it, never pop and never whip a
 * joint. (The elbow may swing out past the apron edge: it is over the hulls.)
 *
 * The checks are per arm (`describeCranePath`); since structure-shapes S9 the
 * freight dock's is the only bay (the Capital takes the hover drop).
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { rigPartIndex, type Rig } from './rig.js';
import { createRigPose, evaluateRig, type PlayingClip, type RigPose } from './evaluate.js';
import { twoBoneIkSolve } from './ikAdapter.js';
import { structureBApron } from '../../shared-types/structureKinds/outline.js';
import {
  DOCK_CRANE_BOOM, DOCK_CRANE_JIB, DOCK_CRANE_REACH_TICKS, DOCK_BAY_INSET, FREIGHT_DOCK_BAY, craneAbortRetract, craneArmNearest, onCraneBayArea, rigById, type CraneArm, type CraneBay,
} from './rigCatalogue.js';

/**
 * Joint speed caps (rad/tick), from the clip length. Each half of a reach or
 * retract is DOCK_CRANE_REACH_TICKS / 2 = 30 ticks on smoothstep, whose peak
 * speed is 1.5x its mean. The stow <-> READY half swings the boom a quarter
 * turn: 1.5 * (π/2) / 30 ≈ 0.0785, the arm's design speed (STOW_SPEED). The
 * straight half moves the joints by a travel that depends on the target (up
 * to ~2.4 rad of jib unfold to the dock pad's far corners), so no joint may
 * outrun that travel evenly eased: 1.5 * travel / 30, +10 % for sampling
 * (and never under STOW_SPEED). The whip broke both: 0.144 at the dock pad's
 * centre, 0.090 at the Capital bay's.
 */
/** Freight dock D1: points this close to the centre arm's pivot are on the
 *  solid island (half height 100) under the tower, where no ship can park,
 *  and the two-bone IK has no unique answer at the pivot itself. */
const ISLAND_CLEAR = 100;
const STOW_SPEED = 0.08;
// S8b: the left arm's half-turn from READY (+y) to the mirror park point
// (0, -460) runs 0.4 % over the old 1.1 (0.1703 vs 0.1696 rad/tick).
const PACE_SLACK = 1.12;

function describeCranePath(bay: CraneBay, arm: CraneArm, extra: readonly { x: number; y: number }[]): void {
  const rig: Rig = rigById(bay.rigId)!;
  const pose: RigPose = createRigPose(rig);
  const sfx = arm.suffix;
  const BOOM = rigPartIndex(rig, `boom${sfx}`);
  const JIB = rigPartIndex(rig, `jib${sfx}`);
  const CLAMP = rigPartIndex(rig, `clamp${sfx}`);
  const REACH = arm.reachClip, HOLD = arm.holdClip, RETRACT = arm.retractClip;

  const EPS = 1e-6;
  /** The clamp tip stays on the apron hex (its stow over the island is inside it). */
  const tipOk = (x: number, y: number): boolean => onCraneBayArea(bay, x, y, -EPS);

  /** First violation along a clip, or null. Samples every half tick. */
  function firstViolation(playing: PlayingClip, from = 0): string | null {
    for (let t = from; t <= DOCK_CRANE_REACH_TICKS + 1; t += 0.5) {
      evaluateRig(rig, playing, playing.startTick + t, pose, twoBoneIkSolve);
      const bx = pose.x[BOOM]!, by = pose.y[BOOM]!;
      const ex = pose.x[JIB]!, ey = pose.y[JIB]!;
      const cx = pose.x[CLAMP]!, cy = pose.y[CLAMP]!;
      const samples: readonly (readonly [string, number, number])[] = [
        ['boom mid', bx + (DOCK_CRANE_BOOM / 2) * pose.cos[BOOM]!, by + (DOCK_CRANE_BOOM / 2) * pose.sin[BOOM]!],
        ['elbow', ex, ey],
        ['jib mid', ex + (DOCK_CRANE_JIB / 2) * pose.cos[JIB]!, ey + (DOCK_CRANE_JIB / 2) * pose.sin[JIB]!],
        ['clamp', cx, cy],
      ];
      for (const [name, x, y] of samples) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return `${playing.clipId} t=${t}: ${name} not finite`;
      }
      if (!tipOk(cx, cy)) return `${playing.clipId} t=${t}: clamp off the apron at (${cx.toFixed(1)}, ${cy.toFixed(1)})`;
    }
    return null;
  }

  /** The clamp tip at `tick` of `playing` (what `rigClipTip` reports), float32 like the wire. */
  function tipAt(playing: PlayingClip, tick: number): { x: number; y: number; boom: number; jib: number } {
    evaluateRig(rig, playing, tick, pose, twoBoneIkSolve);
    return { x: Math.fround(pose.x[CLAMP]!), y: Math.fround(pose.y[CLAMP]!), boom: pose.angle[BOOM]!, jib: pose.angle[JIB]! };
  }
  const angleGap = (a: number, b: number): number => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

  /** Abort a reach to `target` at `abortTick` and retract from the tip it got to
   *  (as `rigClipTip` does): the first violation, or a pose jump at the start, or null. */
  function abortViolation(target: { x: number; y: number }, abortTick: number): string | null {
    const tip = tipAt({ clipId: REACH, startTick: 0, target }, abortTick);
    // The server's abort rule: the reach played backwards from where it got to.
    const r = craneAbortRetract(arm, REACH, 0, target, abortTick)!;
    const retract: PlayingClip = { clipId: r.clipId, startTick: r.startTick, target: r.target };
    const v = firstViolation(retract, abortTick - r.startTick);
    if (v !== null) return v;
    const start = tipAt(retract, abortTick);
    // Same pose, not just the same tip: no flip of the boom or the jib.
    const inPlace = Math.hypot(start.x - tip.x, start.y - tip.y) < 0.5
      && angleGap(start.boom, tip.boom) < 0.01 && angleGap(start.jib, tip.jib) < 0.01;
    return inPlace ? null : `retract starts off the aborted pose`;
  }

  const X1 = bay.padHalfW, Y1 = bay.padHalfH;
  const padPoint = fc.record({
    x: fc.double({ min: -X1, max: X1, noNaN: true }).map(Math.fround),
    y: fc.double({ min: -Y1, max: Y1, noNaN: true }).map(Math.fround),
  }).filter((p) => onCraneBayArea(bay, p.x, p.y, 0) && Math.hypot(p.x - arm.pivotX, p.y - arm.pivotY) >= ISLAND_CLEAR);
  /** The apron's vertices (just inside), its flat sides, the park point and its mirror. */
  const NAMED: readonly { x: number; y: number }[] = [
    ...structureBApron(bay.kindId)!.map((p) => ({ x: Math.fround(p.x * 0.999), y: Math.fround(p.y * 0.999) })),
    { x: X1 - 1, y: 0 }, { x: -(X1 - 1), y: 0 },
    { x: bay.cx, y: bay.cy }, { x: bay.cx, y: -bay.cy }, ...extra,
  ];
  /** The arm's own jobs: the server serves a ship with the nearer arm
   *  (`craneArmNearest`, a tie to the first) and only a ship whose centre is
   *  parked in the inset apron (`inCraneBay`), gripping the hull edge facing
   *  the crane. The motion checks run on those: the inset apron's vertices and
   *  sides, the park point and its mirror, on this arm's side. */
  const k = (bay.apronInradius - DOCK_BAY_INSET) / bay.apronInradius;
  const JOBS: readonly { x: number; y: number }[] = [
    ...structureBApron(bay.kindId)!.map((p) => ({ x: Math.fround(p.x * k), y: Math.fround(p.y * k) })),
    { x: X1 - DOCK_BAY_INSET, y: 0 }, { x: -(X1 - DOCK_BAY_INSET), y: 0 },
    { x: bay.cx, y: bay.cy }, { x: bay.cx, y: -bay.cy }, ...extra,
  ].filter((p) => craneArmNearest(bay, p.x, p.y) === arm);

  describe(`${bay.rigId} arm${sfx} path (structure-restyle 2g, 3i; S8b): the clamp stays on the apron`, () => {
    it('the stowed arm sits on the apron (over the island)', () => {
      expect(firstViolation({ clipId: RETRACT, startTick: -1000 })).toBeNull(); // rest
    });

    it('reach, hold and retract keep the tip on the apron (named points)', () => {
      for (const target of NAMED) {
        for (const clipId of [REACH, HOLD, RETRACT]) {
          expect(firstViolation({ clipId, startTick: 100, target }), `${clipId} → (${target.x}, ${target.y})`).toBeNull();
        }
        evaluateRig(rig, { clipId: REACH, startTick: 0, target }, DOCK_CRANE_REACH_TICKS, pose, twoBoneIkSolve);
        expect(Math.hypot(pose.x[CLAMP]! - target.x, pose.y[CLAMP]! - target.y), 'reaches').toBeLessThan(1e-3);
      }
    });

    it('property: reach and retract to any apron point keep the tip on the apron', () => {
      fc.assert(fc.property(padPoint, (target) => {
        const reach = firstViolation({ clipId: REACH, startTick: 0, target });
        const retract = firstViolation({ clipId: RETRACT, startTick: 0, target });
        return reach === null && retract === null;
      }), { numRuns: 400 });
    });

    it('property: an aborted reach (retract from the current tip) stays on the apron, starting in place', () => {
      fc.assert(fc.property(
        padPoint, fc.integer({ min: 1, max: DOCK_CRANE_REACH_TICKS - 1 }),
        (target, abortTick) => abortViolation(target, abortTick) === null,
      ), { numRuns: 400 });
    });

    it('motion (its own jobs): from READY the clamp runs straight at the target and stops on it, one fold, no pop into hold', () => {
      // Bug (Capital bay take): the jib unfolded first (linear) while the boom
      // leant last (cubic 'in'), so the clamp swung out sideways and down
      // away from the ship, then the boom whipped it across at full speed and
      // the arm stopped dead in the hold pose (a one-frame snap). The retract
      // did the same in reverse.
      const READY_T = DOCK_CRANE_REACH_TICKS / 2;
      const fold = (v: number): number => (Math.sin(v) >= 0 ? 1 : -1);
      for (const target of JOBS) {
        const label = `(${target.x}, ${target.y})`;
        const reach: PlayingClip = { clipId: REACH, startTick: 0, target };
        const at = (p: PlayingClip, t: number) => {
          evaluateRig(rig, p, p.startTick + t, pose, twoBoneIkSolve);
          return { boom: pose.value[BOOM]!, jib: pose.value[JIB]!, x: pose.x[CLAMP]!, y: pose.y[CLAMP]! };
        };
        const start = at(reach, READY_T);
        const len = Math.hypot(target.x - start.x, target.y - start.y);
        const ux = (target.x - start.x) / len, uy = (target.y - start.y) / len;
        const f0 = fold(start.jib);
        let prev = start;
        for (let t = READY_T + 0.5; t <= DOCK_CRANE_REACH_TICKS; t += 0.5) {
          const p = at(reach, t);
          const dx = p.x - start.x, dy = p.y - start.y;
          // On the line from the READY tip to the target, never off to the side.
          expect(Math.abs(dx * uy - dy * ux), `${label} reach t=${t} off the line`).toBeLessThan(1);
          // Never moving away from the target.
          const d = Math.hypot(target.x - p.x, target.y - p.y);
          expect(d, `${label} reach t=${t} backs off`).toBeLessThanOrEqual(Math.hypot(target.x - prev.x, target.y - prev.y) + 1e-6);
          expect(fold(p.jib), `${label} reach t=${t} fold flipped`).toBe(f0);
          prev = p;
        }
        // Comes to rest on the target: the last half tick barely moves.
        const end = at(reach, DOCK_CRANE_REACH_TICKS);
        const late = at(reach, DOCK_CRANE_REACH_TICKS - 0.5);
        expect(Math.abs(end.boom - late.boom) + Math.abs(end.jib - late.jib), `${label} reach ends at speed`).toBeLessThan(1e-2);
        // Reach end == hold == retract start (no pop), same fold.
        const hold = at({ clipId: HOLD, startTick: 100, target }, 0);
        const ret = at({ clipId: RETRACT, startTick: 200, target }, 0);
        for (const q of [hold, ret]) {
          expect(Math.abs(q.boom - end.boom) + Math.abs(q.jib - end.jib), `${label} pose pops`).toBeLessThan(1e-9);
        }
        // Retract back to READY: straight away from the target, same fold, leaving at rest.
        const retract: PlayingClip = { clipId: RETRACT, startTick: 0, target };
        const r1 = at(retract, 0.5);
        expect(Math.abs(r1.boom - end.boom) + Math.abs(r1.jib - end.jib), `${label} retract leaves at speed`).toBeLessThan(1e-2);
        let prevD = 0;
        for (let t = 0.5; t <= READY_T; t += 0.5) {
          const p = at(retract, t);
          const d = Math.hypot(target.x - p.x, target.y - p.y);
          expect(d, `${label} retract t=${t} swings back`).toBeGreaterThanOrEqual(prevD - 1e-6);
          expect(fold(p.jib), `${label} retract t=${t} fold flipped`).toBe(f0);
          prevD = d;
        }
      }
    });

    it('motion (its own jobs): no joint whips: boom and jib never outrun the stow swing or their straight-line travel, evenly eased', () => {
      // Bug (boom-ease): the straight tip line starts by the boom pivot (the
      // READY tip, jib folded), where the IK angles turn fastest per unit of
      // tip travel, so an evenly eased tip whipped the boom at the start of
      // the line (and at the end of the retract): 0.144 rad/tick at the dock
      // pad's centre, 0.090 at the Capital bay's.
      const HALF = DOCK_CRANE_REACH_TICKS / 2;
      for (const target of JOBS) {
        // The straight half's joint travel: the largest joint change per
        // fine step, summed (the same whatever the timing along the line).
        const reach: PlayingClip = { clipId: REACH, startTick: 0, target };
        let travel = 0;
        evaluateRig(rig, reach, HALF, pose, twoBoneIkSolve);
        let qb = pose.value[BOOM]!, qj = pose.value[JIB]!;
        for (let t = HALF + 0.05; t <= DOCK_CRANE_REACH_TICKS + 1e-9; t += 0.05) {
          evaluateRig(rig, reach, t, pose, twoBoneIkSolve);
          const b = pose.value[BOOM]!, j = pose.value[JIB]!;
          travel += Math.max(Math.abs(b - qb), Math.abs(j - qj));
          qb = b; qj = j;
        }
        const cap = Math.max(STOW_SPEED, (1.5 * travel / HALF) * PACE_SLACK);
        for (const clipId of [REACH, RETRACT]) {
          const playing: PlayingClip = { clipId, startTick: 0, target };
          let pb = NaN, pj = NaN, mb = 0, mj = 0;
          for (let t = 0; t <= DOCK_CRANE_REACH_TICKS; t += 0.5) {
            evaluateRig(rig, playing, t, pose, twoBoneIkSolve);
            const b = pose.value[BOOM]!, j = pose.value[JIB]!;
            if (t > 0) {
              mb = Math.max(mb, Math.abs(b - pb) / 0.5);
              mj = Math.max(mj, Math.abs(j - pj) / 0.5);
            }
            pb = b; pj = j;
          }
          const label = `${clipId} → (${target.x}, ${target.y})`;
          expect(mb, `${label} boom (travel ${travel.toFixed(2)})`).toBeLessThan(cap);
          expect(mj, `${label} jib (travel ${travel.toFixed(2)})`).toBeLessThan(cap);
        }
      }
    });

    it('every named point, aborted at every tick, retracts on the apron from where it got to', () => {
      for (const t of NAMED) {
        for (let abortTick = 1; abortTick < DOCK_CRANE_REACH_TICKS; abortTick++) {
          expect(abortViolation(t, abortTick), `(${t.x}, ${t.y}) aborted at ${abortTick}`).toBeNull();
        }
      }
    });
  });
}

for (const arm of FREIGHT_DOCK_BAY.arms) describeCranePath(FREIGHT_DOCK_BAY, arm, [{ x: 200, y: 400 }, { x: -200, y: -400 }, { x: 120, y: 460 }]);
