import { describe, expect, it } from 'vitest';
import { makeFleetSpreadScratch, spreadMoveSlots } from './fleetSpreadMove.js';

/** Do segments a→b and c→d cross (proper intersection)? */
function crosses(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = o(cx, cy, dx, dy, ax, ay), d2 = o(cx, cy, dx, dy, bx, by);
  const d3 = o(ax, ay, bx, by, cx, cy), d4 = o(ax, ay, bx, by, dx, dy);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

function spread(pos: ReadonlyArray<[number, number]>, tx: number, ty: number, spacing: number): Array<[number, number]> {
  const s = makeFleetSpreadScratch(pos.length);
  pos.forEach(([x, y], i) => { s.offX[i] = x; s.offY[i] = y; });
  spreadMoveSlots(pos.length, tx, ty, spacing, s);
  return pos.map((_, i) => [s.outX[i]!, s.outY[i]!]);
}

describe('spreadMoveSlots', () => {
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
