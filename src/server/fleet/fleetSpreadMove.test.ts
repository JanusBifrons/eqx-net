/**
 * Lock for the group-move formation generator (`fleetSpreadMove.ts`,
 * formations F2): per shape, slots are at least `spacing` apart, laid out in
 * the travel frame (forward = group centre -> goal) with the goal as the lead
 * slot, and no two ships' straight paths cross; n = 1..10.
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_GROUP_MOVE_SHAPE,
  makeFleetSpreadScratch,
  spreadMoveSlots,
  type FleetFormationShape,
} from './fleetSpreadMove.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import { getShipKind } from '../../shared-types/shipKinds.js';

const SPACING = shipTuning(getShipKind('fighter')).flockSeparation;
const EPS = 1e-6;

/** Deterministic LCG in [0, 1). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}

interface Run { sx: number[]; sy: number[]; ex: number[]; ey: number[]; fx: number; fy: number }

/** n ships scattered round (gx, gy), sent to (tx, ty) in `shape`. */
function run(shape: FleetFormationShape, n: number, seed: number, gx: number, gy: number, tx: number, ty: number): Run {
  const s = makeFleetSpreadScratch(64);
  const r = rng(seed);
  const sx: number[] = [], sy: number[] = [];
  for (let i = 0; i < n; i++) {
    sx.push(gx + (r() - 0.5) * SPACING * 6);
    sy.push(gy + (r() - 0.5) * SPACING * 6);
    s.offX[i] = sx[i]!; s.offY[i] = sy[i]!; s.size[i] = SPACING;
  }
  const cx = sx.reduce((a, b) => a + b, 0) / n, cy = sy.reduce((a, b) => a + b, 0) / n;
  const len = Math.hypot(tx - cx, ty - cy);
  spreadMoveSlots(n, tx, ty, s, shape);
  const ex: number[] = [], ey: number[] = [];
  for (let i = 0; i < n; i++) { ex.push(s.outX[i]!); ey.push(s.outY[i]!); }
  return { sx, sy, ex, ey, fx: (tx - cx) / len, fy: (ty - cy) / len };
}

/** Do segments a->b and c->d properly cross (collinear followers don't)? */
function crosses(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = o(cx, cy, dx, dy, ax, ay), d2 = o(cx, cy, dx, dy, bx, by);
  const d3 = o(ax, ay, bx, by, cx, cy), d4 = o(ax, ay, bx, by, dx, dy);
  return ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS));
}

/** Common checks: distinct slots `spacing` apart, one on the goal, no crossings. */
function expectSpacedUncrossed(q: Run, tx: number, ty: number, label: string): void {
  const n = q.ex.length;
  let onGoal = 0;
  for (let i = 0; i < n; i++) {
    if (Math.hypot(q.ex[i]! - tx, q.ey[i]! - ty) < EPS) onGoal++;
    for (let j = i + 1; j < n; j++) {
      expect(Math.hypot(q.ex[i]! - q.ex[j]!, q.ey[i]! - q.ey[j]!), `${label}: slots ${i},${j} a spacing apart`)
        .toBeGreaterThanOrEqual(SPACING - EPS);
      expect(crosses(q.sx[i]!, q.sy[i]!, q.ex[i]!, q.ey[i]!, q.sx[j]!, q.sy[j]!, q.ex[j]!, q.ey[j]!),
        `${label}: paths ${i},${j} cross`).toBe(false);
    }
  }
  expect(onGoal, `${label}: the lead slot is the goal`).toBe(1);
}

/** (along, across) of each slot from the goal in the travel frame. */
function frame(q: Run, tx: number, ty: number): { along: number[]; across: number[] } {
  const along: number[] = [], across: number[] = [];
  for (let i = 0; i < q.ex.length; i++) {
    const dx = q.ex[i]! - tx, dy = q.ey[i]! - ty;
    along.push(dx * q.fx + dy * q.fy);
    across.push(-dx * q.fy + dy * q.fx);
  }
  return { along, across };
}

// Travel east and travel diagonally (the frame turns with the travel).
const CASES = [
  { gx: 0, gy: 0, tx: 5000, ty: 0 },
  { gx: 300, gy: -200, tx: -3000, ty: 4000 },
];

describe('spreadMoveSlots: formation shapes', () => {
  it('a group Move defaults to a wedge', () => {
    expect(DEFAULT_GROUP_MOVE_SHAPE).toBe('wedge');
  });

  for (const c of CASES) {
    for (let n = 1; n <= 10; n++) {
      for (let seed = 1; seed <= 3; seed++) {
        const tag = `n=${n} seed=${seed} to ${c.tx},${c.ty}`;

        it(`wedge ${tag}: tip on the goal, arms trail back, both sides`, () => {
          const q = run('wedge', n, seed, c.gx, c.gy, c.tx, c.ty);
          expectSpacedUncrossed(q, c.tx, c.ty, 'wedge');
          const { along, across } = frame(q, c.tx, c.ty);
          for (let i = 0; i < n; i++) {
            if (Math.abs(along[i]!) < EPS && Math.abs(across[i]!) < EPS) continue; // the tip
            expect(along[i]!, 'behind the tip').toBeLessThan(-EPS);
            // 45° arms: as far back as out to the side.
            expect(Math.abs(Math.abs(across[i]!) + along[i]!)).toBeLessThan(EPS);
          }
          if (n >= 3) {
            expect(across.some((a) => a > EPS) && across.some((a) => a < -EPS), 'both arms').toBe(true);
          }
        });

        it(`lineAbreast ${tag}: across travel, centred on the goal`, () => {
          const q = run('lineAbreast', n, seed, c.gx, c.gy, c.tx, c.ty);
          expectSpacedUncrossed(q, c.tx, c.ty, 'lineAbreast');
          const { along, across } = frame(q, c.tx, c.ty);
          for (let i = 0; i < n; i++) expect(Math.abs(along[i]!), 'on the line').toBeLessThan(EPS);
          const sum = across.reduce((a, b) => a + b, 0);
          expect(Math.abs(sum), 'centred (an even count leans one spacing left)')
            .toBeLessThanOrEqual((n % 2 === 0 ? (n / 2) * SPACING : 0) + EPS);
        });

        it(`column ${tag}: single file along travel, head on the goal`, () => {
          const q = run('column', n, seed, c.gx, c.gy, c.tx, c.ty);
          expectSpacedUncrossed(q, c.tx, c.ty, 'column');
          const { along, across } = frame(q, c.tx, c.ty);
          for (let i = 0; i < n; i++) {
            expect(Math.abs(across[i]!), 'in file').toBeLessThan(EPS);
            expect(along[i]!, 'behind the head').toBeLessThanOrEqual(EPS);
          }
        });

        it(`keepShape ${tag}: the layout translated, largest hull on the goal`, () => {
          const s = makeFleetSpreadScratch(64);
          const r = rng(seed);
          const sx: number[] = [], sy: number[] = [];
          for (let i = 0; i < n; i++) {
            sx.push(c.gx + (r() - 0.5) * SPACING * 6); sy.push(c.gy + (r() - 0.5) * SPACING * 6);
            s.offX[i] = sx[i]!; s.offY[i] = sy[i]!; s.size[i] = SPACING * (i === n - 1 ? 2 : 1);
          }
          spreadMoveSlots(n, c.tx, c.ty, s, 'keepShape');
          const lead = n - 1;
          expect(s.outX[lead]).toBeCloseTo(c.tx, 6);
          expect(s.outY[lead]).toBeCloseTo(c.ty, 6);
          for (let i = 0; i < n; i++) {
            expect(s.outX[i]! - c.tx).toBeCloseTo(sx[i]! - sx[lead]!, 6);
            expect(s.outY[i]! - c.ty).toBeCloseTo(sy[i]! - sy[lead]!, 6);
          }
        });
      }
    }
  }

  it('the uncross pass keeps a swapped-start pair from crossing (column)', () => {
    // Two ships side by side, going straight ahead into a column: whichever
    // takes the head, their paths may not cross.
    const s = makeFleetSpreadScratch(8);
    s.offX[0] = 0; s.offY[0] = SPACING; s.offX[1] = 0; s.offY[1] = -SPACING; s.size[0] = SPACING; s.size[1] = SPACING;
    spreadMoveSlots(2, 5000, 0, s, 'column');
    expect(crosses(0, SPACING, s.outX[0]!, s.outY[0]!, 0, -SPACING, s.outX[1]!, s.outY[1]!)).toBe(false);
  });

  it('a group already on the goal still forms up (forward falls back to +x)', () => {
    const s = makeFleetSpreadScratch(8);
    for (let i = 0; i < 3; i++) { s.offX[i] = 100; s.offY[i] = 100; s.size[i] = SPACING; }
    spreadMoveSlots(3, 100, 100, s, 'column');
    const xs = [s.outX[0]!, s.outX[1]!, s.outX[2]!].sort((a, b) => a - b);
    expect(xs).toEqual([100 - 2 * SPACING, 100 - SPACING, 100]);
  });
});

// From the steering PR (#1399): the default-shape spread keeps paths uncrossed.
function spread(pos: ReadonlyArray<[number, number]>, tx: number, ty: number, spacing: number): Array<[number, number]> {
  const s = makeFleetSpreadScratch(pos.length);
  pos.forEach(([x, y], i) => { s.offX[i] = x; s.offY[i] = y; s.size[i] = spacing; });
  spreadMoveSlots(pos.length, tx, ty, s);
  return pos.map((_, i) => [s.outX[i]!, s.outY[i]!]);
}

describe('spreadMoveSlots: own spots, uncrossed', () => {
  it('gives every mover its own spot', () => {
    const out = spread([[0, 0], [10, 0], [20, 0], [30, 0]], 1000, 0, 100);
    expect(new Set(out.map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`)).size).toBe(4);
  });

  // Group Move 2026-11-28 (ownedShipsGroupMove): six destroyers in a line
  // 3 R apart sent 8 R ahead. Farthest-first greedy gave the ship right of
  // centre the slot left of centre; it flew across its neighbour's path and
  // knocked it off its slot.
  it('no two paths cross: a line of six sent ahead', () => {
    const R = 1220;
    const pos: Array<[number, number]> = [];
    for (let i = 0; i < 6; i++) pos.push([(i - 2.5) * 3 * R, 0]);
    const out = spread(pos, 0, 8 * R, 2.2 * R);
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        expect(crosses(pos[i]![0], pos[i]![1], out[i]![0], out[i]![1], pos[j]![0], pos[j]![1], out[j]![0], out[j]![1]), `${i}×${j}`).toBe(false);
      }
    }
  });

  it('no two paths cross: scattered groups (seeded)', () => {
    let seed = 7;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let run = 0; run < 50; run++) {
      const n = 2 + Math.floor(rnd() * 14);
      const pos: Array<[number, number]> = [];
      for (let i = 0; i < n; i++) pos.push([(rnd() - 0.5) * 8000, (rnd() - 0.5) * 8000]);
      const tx = (rnd() - 0.5) * 40000, ty = (rnd() - 0.5) * 40000;
      const out = spread(pos, tx, ty, 300);
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          expect(crosses(pos[i]![0], pos[i]![1], out[i]![0], out[i]![1], pos[j]![0], pos[j]![1], out[j]![0], out[j]![1]), `run ${run} ${i}×${j}`).toBe(false);
        }
      }
    }
  });
});
