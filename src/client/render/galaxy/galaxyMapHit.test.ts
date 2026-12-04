import { describe, it, expect } from 'vitest';
import { GalaxyHexIndex, MIN_TAP_PX, SNAP_PX } from './galaxyMapHit.js';
import { HEX_DIRS, axialToPixel, type AxialHex } from '../../../core/hex/hex.js';

const R = 64;
const APOTHEM = (R * Math.sqrt(3)) / 2;
/** Scale at which a hex is exactly `px` across (flat to flat) on screen. */
const scaleFor = (px: number): number => px / (Math.sqrt(3) * R);
const ZOOMED_IN = scaleFor(MIN_TAP_PX * 2);
const ZOOMED_OUT = scaleFor(MIN_TAP_PX / 4); // 11 px hexes

/** Centre (0,0) at index 0, its six neighbours at 1..6 in edge order. */
const RING: AxialHex[] = [{ q: 0, r: 0 }, ...HEX_DIRS.map((d) => ({ q: d.q, r: d.r }))];

/** World point at `frac` of the apothem from (0,0) toward edge `i`'s midpoint. */
function towardEdge(i: number, frac: number): { x: number; y: number } {
  const a = ((60 + 60 * i) * Math.PI) / 180;
  return { x: Math.cos(a) * APOTHEM * frac, y: Math.sin(a) * APOTHEM * frac };
}

describe('GalaxyHexIndex', () => {
  const index = new GalaxyHexIndex(RING, R);

  it.each([0, 1, 2, 3, 4, 5])('a point just inside edge %i picks the centre hex, just across it the neighbour', (edge) => {
    const inside = towardEdge(edge, 0.98);
    expect(index.pick(inside.x, inside.y, ZOOMED_IN)).toBe(0);
    const across = towardEdge(edge, 1.02);
    expect(index.pick(across.x, across.y, ZOOMED_IN)).toBe(1 + edge);
  });

  it('a tap on an empty hex picks nothing when zoomed in', () => {
    const empty = axialToPixel({ q: 2, r: 0 }, R); // two steps east: no sector
    expect(index.pick(empty.x, empty.y, ZOOMED_IN)).toBe(-1);
  });

  it('an exact hit on a rejected hex is a miss (no fall-through to a neighbour)', () => {
    const p = towardEdge(0, 0.98);
    expect(index.pick(p.x, p.y, ZOOMED_IN, (i) => i !== 0)).toBe(-1);
  });

  it('zoomed out, a tap snaps to the nearest sector centre within the snap reach', () => {
    const east = axialToPixel({ q: 1, r: 0 }, R);
    const reach = SNAP_PX / ZOOMED_OUT; // world units
    // Off the map, east of the eastern neighbour, inside the 22 px reach.
    expect(index.pick(east.x + reach * 0.9, east.y, ZOOMED_OUT)).toBe(6);
    // The snap skips rejected sectors and takes the next nearest in reach.
    expect(index.pick(east.x * 0.6, 0, ZOOMED_OUT, (i) => i !== 6)).toBe(0);
  });

  it('zoomed out, a tap farther than the snap reach from every centre picks nothing', () => {
    const east = axialToPixel({ q: 1, r: 0 }, R);
    const reach = SNAP_PX / ZOOMED_OUT;
    expect(index.pick(east.x + reach * 1.1, east.y, ZOOMED_OUT)).toBe(-1);
  });

  it('a far-away tap misses at any zoom, and a zero scale picks nothing', () => {
    expect(index.pick(1e6, -1e6, ZOOMED_IN)).toBe(-1);
    expect(index.pick(1e6, -1e6, ZOOMED_OUT)).toBe(-1);
    expect(index.pick(0, 0, 0)).toBe(-1);
  });

  it('the zoomed-out snap walks nearby cells on a large map and agrees with a full scan', () => {
    const big: AxialHex[] = [];
    for (let q = -12; q <= 12; q++) for (let r = -12; r <= 12; r++) if ((q * 7 + r * 3) % 5 !== 0) big.push({ q, r });
    const bigIndex = new GalaxyHexIndex(big, R);
    const scale = scaleFor(20);
    const reach = SNAP_PX / scale;
    for (let k = 0; k < 200; k++) {
      const x = Math.sin(k * 12.9898) * 1500;
      const y = Math.cos(k * 78.233) * 1500;
      let want = -1;
      let best = reach * reach;
      big.forEach((h, i) => {
        const c = axialToPixel(h, R);
        const d2 = (c.x - x) ** 2 + (c.y - y) ** 2;
        if (d2 <= best) { best = d2; want = i; }
      });
      expect(bigIndex.pick(x, y, scale)).toBe(want);
    }
  });
});
