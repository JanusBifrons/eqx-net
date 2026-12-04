/**
 * The edge radar's candidate ranking and pooled candidate writes, moved out
 * of `HaloRadar.ts` verbatim (it sits at its size cap). Alloc-free (#14):
 * `writeCandidate` reuses the slot object once the pool has grown.
 * Guide: docs/architecture/off-screen-indicators.md.
 */
import type { RadarCategory } from '../../../shared-types/settings/radar.js';
import type { Candidate } from './wedgeGrouping.js';
import { LOCK_TINT_NONE } from './lockMarks.js';

/** Sort priority for the icon cap: lower = kept first. */
const CATEGORY_RANK: Record<RadarCategory, number> = {
  hostile: 0,
  player: 1,
  neutral: 2,
  structure: 3,
  scrap: 5,
  asteroid: 6,
  loot: 4,
  trader: 3,
};

export function compareCandidates(a: Candidate, b: Candidate): number {
  // Lock-marked contacts (locking you / your locked targets) are kept first.
  const ra = a.marked === true ? -1 : a.cat ? CATEGORY_RANK[a.cat] : 9;
  const rb = b.marked === true ? -1 : b.cat ? CATEGORY_RANK[b.cat] : 9;
  return ra !== rb ? ra - rb : a.dist - b.dist;
}

/** Write candidate `i` (reusing its slot). `scale`: sensors S10, the icon
 *  size factor (a base blip's size class); 1 for everything else. */
export function writeCandidate(
  arr: Candidate[], i: number, key: string, x: number, y: number,
  cat: RadarCategory, color: number, dist: number, radius: number, tint: number, dim: number, scale = 1,
): void {
  const slot = arr[i];
  const hostile = cat === 'hostile';
  const marked = tint !== LOCK_TINT_NONE;
  const c = marked ? tint : color;
  if (!slot) {
    arr[i] = { key, x, y, color: c, cat, dist, radius, hostile, grouped: false, marked, dim, scale };
    return;
  }
  slot.key = key; slot.x = x; slot.y = y; slot.color = c; slot.cat = cat;
  slot.dist = dist; slot.radius = radius; slot.hostile = hostile; slot.grouped = false;
  slot.marked = marked; slot.dim = dim; slot.scale = scale;
}
