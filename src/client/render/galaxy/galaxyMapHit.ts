import { axialToPixelInto, pixelToAxialInto, type AxialHex, type HexPoint } from '@core/hex/hex';

/**
 * Galaxy map hit test (pure, no Pixi): which sector a screen tap lands on.
 *
 * Exact: world point → fractional axial → cube round → lookup in a key-by-axial
 * map built ONCE from the layout (no per-tap scan; hexes tile, so no overlap).
 *
 * Minimum tap size: when hexes are under {@link MIN_TAP_PX} across on screen
 * (zoomed out), a tap snaps to the nearest sector centre within
 * {@link SNAP_PX} screen px instead, and to nothing if none is that close.
 *
 * Indices are the order of the hexes passed in (the layer's entry order).
 * A tap allocates nothing.
 */

/** Smallest comfortable touch target (px across) before taps snap. */
export const MIN_TAP_PX = 44;
/** Zoomed-out snap reach: half the minimum target. */
export const SNAP_PX = MIN_TAP_PX / 2;

const SQRT3 = Math.sqrt(3);
/** Packs (q, r) into one number; collision-free for |q|, |r| < 2^15. */
const axialKey = (q: number, r: number): number => (q + 32768) * 65536 + (r + 32768);

export class GalaxyHexIndex {
  private readonly byAxial = new Map<number, number>();
  private readonly cx: Float64Array;
  private readonly cy: Float64Array;
  private readonly cell: AxialHex = { q: 0, r: 0 };
  private readonly pt: HexPoint = { x: 0, y: 0 };
  private best = -1;
  private bestD2 = 0;

  /** @param hexR hex circumradius in world units (the layout's `HEX_SIZE_BASE`). */
  constructor(hexes: ReadonlyArray<Readonly<AxialHex>>, private readonly hexR: number) {
    this.cx = new Float64Array(hexes.length);
    this.cy = new Float64Array(hexes.length);
    for (let i = 0; i < hexes.length; i++) {
      const h = hexes[i]!;
      this.byAxial.set(axialKey(h.q, h.r), i);
      axialToPixelInto(h.q, h.r, hexR, this.pt);
      this.cx[i] = this.pt.x;
      this.cy[i] = this.pt.y;
    }
  }

  /**
   * Index of the sector at world point (wx, wy) seen at `scale` (screen px per
   * world unit), or -1. `accept` filters candidates (e.g. selectable only): an
   * exact hit on a rejected hex is a miss; the snap skips rejected hexes.
   */
  pick(wx: number, wy: number, scale: number, accept?: (index: number) => boolean): number {
    if (!(scale > 0)) return -1;
    if (SQRT3 * this.hexR * scale >= MIN_TAP_PX) {
      pixelToAxialInto(wx, wy, this.hexR, this.cell);
      const i = this.byAxial.get(axialKey(this.cell.q, this.cell.r));
      return i !== undefined && (!accept || accept(i)) ? i : -1;
    }
    return this.nearest(wx, wy, SNAP_PX / scale, accept);
  }

  /** Nearest accepted centre within `reach` world units, or -1. Walks the
   *  axial cells around the point, or every sector when that is fewer. */
  private nearest(wx: number, wy: number, reach: number, accept?: (index: number) => boolean): number {
    const n = Math.ceil(reach / (SQRT3 * this.hexR)) + 1;
    this.best = -1;
    this.bestD2 = reach * reach;
    if (3 * n * n + 3 * n + 1 >= this.cx.length) {
      for (let i = 0; i < this.cx.length; i++) this.consider(i, wx, wy, accept);
      return this.best;
    }
    pixelToAxialInto(wx, wy, this.hexR, this.cell);
    const q0 = this.cell.q;
    const r0 = this.cell.r;
    for (let dq = -n; dq <= n; dq++) {
      for (let dr = Math.max(-n, -dq - n); dr <= Math.min(n, -dq + n); dr++) {
        const i = this.byAxial.get(axialKey(q0 + dq, r0 + dr));
        if (i !== undefined) this.consider(i, wx, wy, accept);
      }
    }
    return this.best;
  }

  private consider(i: number, wx: number, wy: number, accept?: (index: number) => boolean): void {
    const dx = this.cx[i]! - wx;
    const dy = this.cy[i]! - wy;
    const d2 = dx * dx + dy * dy;
    if (d2 <= this.bestD2 && (!accept || accept(i))) { this.best = i; this.bestD2 = d2; }
  }
}
