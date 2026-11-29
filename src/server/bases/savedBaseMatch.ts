/**
 * Cold sectors C5a — line an NPC base's saved pieces up with its regrown
 * layout. The base grows from its seed exactly as before (same placements,
 * same graph); its saved rows say WHERE it stood and which pieces survive.
 * Each saved row is matched to one placement by kind and position, so the
 * seeder re-places only the survivors, on the grown graph's explicit edges.
 */
import type { GrownPlacement } from '../../core/bases/growBuilder.js';
import type { SectorSnapshotStructure } from '../rooms/SectorSnapshot.js';

export interface SavedBaseMatch {
  /** World position of the base origin (its Capital, or origin plate). */
  at: { x: number; y: number };
  /** Placement index → the saved row for that piece. */
  rows: Map<number, SectorSnapshotStructure>;
  /** Saved rows that fit no placement (left out, warned about). */
  unmatched: number;
}

const key = (kind: string, x: number, y: number): string => `${kind}:${Math.round(x)}:${Math.round(y)}`;

/** The origin that lines the most saved rows up with `placements`, or null
 *  when no row matches any placement (the layout changed: seed fresh). Pure. */
export function matchSavedBase(placements: readonly GrownPlacement[], saved: readonly SectorSnapshotStructure[]): SavedBaseMatch | null {
  const first = saved[0];
  if (first === undefined) return null;
  const byKey = new Map<string, SectorSnapshotStructure>();
  for (const r of saved) byKey.set(key(r.kind, r.x, r.y), r);
  let best: SavedBaseMatch | null = null;
  for (const anchor of placements) {
    if (anchor.kind !== first.kind) continue;
    const at = { x: first.x - anchor.x, y: first.y - anchor.y };
    const rows = new Map<number, SectorSnapshotStructure>();
    placements.forEach((p, i) => {
      const r = byKey.get(key(p.kind, at.x + p.x, at.y + p.y));
      if (r !== undefined) rows.set(i, r);
    });
    if (best === null || rows.size > best.rows.size) best = { at, rows, unmatched: saved.length - rows.size };
  }
  return best !== null && best.rows.size > 0 ? best : null;
}
