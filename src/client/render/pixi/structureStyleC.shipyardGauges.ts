/**
 * The Shipyard control room's bay bars, live (structure shapes A-shipyard):
 * the bake draws each bar's glass cells dark (`structureStyleC.shipyardWedges.ts`);
 * the `shipyard-frame` rig's `bay-gauge` part lights them from the row:
 *  - the bay building now (`prodBay`): one green cell per third of its build
 *    (all three once the hull is done and waiting for room);
 *  - each bay a queued build will use (`prodQueued`, the next bays round
 *    from the current one): its bottom cell amber;
 *  - every other bay: dark (free).
 * One shared context per (bay, lit cells, queued); built once, nothing per
 * frame (#14). Drawn in the rig's frame (Pixi, y down), on the same bars the
 * bake places (`shipyardBayBars`).
 */
import { GraphicsContext } from 'pixi.js';
import { SHIPYARD_BAY_COUNT } from '../../../core/articulation/rigs/heavyIndustry.js';
import { SHIPYARD_BAR_CELLS, shipyardBayBars, shipyardWedges } from './structureStyleC.shipyardWedges.js';

/** A lit cell: the build's green; a queued bay's cell: amber. */
export const SHIPYARD_GAUGE_LIVE = 0x5fe07a;
export const SHIPYARD_GAUGE_QUEUED = 0xffa030;

const _fill = { color: 0, alpha: 1 };
const cache = new Map<number, GraphicsContext>();

/** A bar's cell `j` (0 = bottom, the one that fills first): `[x, y, w, h]` in
 *  the rig frame, the same box the bake's dark cell sits in. */
function cellBox(bar: readonly [number, number, number, number], j: number): readonly [number, number, number, number] {
  const [x, y, bw, bh] = bar;
  const gw = bw * 0.5, gx = x + (bw - gw) / 2, gh = (bh - 16) / SHIPYARD_BAR_CELLS;
  // Cells are listed top to bottom in the bake; the gauge fills from the bottom.
  const k = SHIPYARD_BAR_CELLS - 1 - j;
  return [gx, y + 8 + k * gh + 2, gw, gh - 4];
}

/** The bay bars' art: `bay` building with `lit` cells (0..3) and `queued`
 *  builds behind it. Shared and cached per state. */
export function shipyardGaugeContext(bay: number, lit: number, queued: number): GraphicsContext {
  const b = ((bay % SHIPYARD_BAY_COUNT) + SHIPYARD_BAY_COUNT) % SHIPYARD_BAY_COUNT;
  const l = lit < 0 ? 0 : lit > SHIPYARD_BAR_CELLS ? SHIPYARD_BAR_CELLS : lit;
  const q = queued < 0 ? 0 : queued > SHIPYARD_BAY_COUNT - 1 ? SHIPYARD_BAY_COUNT - 1 : queued;
  const key = (b * 8 + l) * 8 + q;
  let g = cache.get(key);
  if (g !== undefined) return g;
  g = new GraphicsContext();
  const room = shipyardWedges().find((w) => w.side > 0);
  if (room !== undefined) {
    const bars = shipyardBayBars(room);
    const paint = (bar: readonly [number, number, number, number], j: number, color: number, halo: boolean): void => {
      const [x, y, w, h] = cellBox(bar, j);
      if (halo) { g!.rect(x - 3, y - 3, w + 6, h + 6); _fill.color = color; _fill.alpha = 0.22; g!.fill(_fill); }
      g!.rect(x, y, w, h); _fill.color = color; _fill.alpha = 1; g!.fill(_fill);
    };
    for (let j = 0; j < l; j++) paint(bars[b]!, j, SHIPYARD_GAUGE_LIVE, true);
    for (let n = 1; n <= q; n++) paint(bars[(b + n) % SHIPYARD_BAY_COUNT]!, 0, SHIPYARD_GAUGE_QUEUED, false);
  }
  cache.set(key, g);
  return g;
}

/** Cells lit for a build `progress` of the way done (0..1): the first as
 *  soon as it starts, all of them when done. */
export function shipyardGaugeCells(progress: number): number {
  if (!(progress > 0)) return 1;
  const n = Math.ceil(progress * SHIPYARD_BAR_CELLS);
  return n < 1 ? 1 : n > SHIPYARD_BAR_CELLS ? SHIPYARD_BAR_CELLS : n;
}
