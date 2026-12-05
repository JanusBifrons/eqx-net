/** Stat-allocation helpers for the snapshot wire, split out of SnapshotBroadcaster.ts (god-file cap). */

/** Shared empty stat-allocation reference (Phase 4 WS-B2). A frozen singleton so
 *  the per-broadcast scratch initializer + every un-upgraded ship reuse ONE
 *  object (invariant #14 — no per-tick alloc); the real per-instance alloc is a
 *  reference to `ShipState.statAlloc`, replaced only on a discrete upgrade. */
export const EMPTY_STAT_ALLOC: Readonly<Record<string, number>> = Object.freeze({});

/** The stat-pool ids (mirrors `STAT_IDS` in core/leveling/shipStats.ts; kept as a
 *  local literal so the broadcaster stays self-contained). Used to test
 *  emptiness WITHOUT `Object.keys` (which would allocate per snapshot — #14). */
const STAT_ALLOC_KEYS = ['hull', 'energy', 'damage', 'topSpeed', 'turnRate', 'shield'] as const;

/** True iff the allocation has at least one positive entry. Alloc-free
 *  (iterates the fixed-length key list, no `Object.keys` array). */
export function hasAnyStatAlloc(alloc: Record<string, number>): boolean {
  for (let i = 0; i < STAT_ALLOC_KEYS.length; i++) {
    const v = alloc[STAT_ALLOC_KEYS[i]!];
    if (typeof v === 'number' && v > 0) return true;
  }
  return false;
}
