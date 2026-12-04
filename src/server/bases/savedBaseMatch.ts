/**
 * Cold sectors C5a — line an NPC base's saved pieces up with its regrown
 * layout. The base grows from its seed exactly as before (same placements,
 * same graph); its saved rows say WHERE it stood and which pieces survive.
 * Each saved row is matched to one placement by kind and position, so the
 * seeder re-places only the survivors, on the grown graph's explicit edges.
 */
import type { GrownPlacement } from '../../core/bases/growBuilder.js';
import { isGarrisonYard, isRaidYard } from '../../core/bases/growBase.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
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

/**
 * F3 S3 — a military base saved before garrison Shipyards (the save has no
 * `garrisonYards` stamp) has no row for its yard: the placements to put up
 * fresh, in place, so the base gains its yard without anything else moving
 * (the yard is laid last, `growBase`). On a newer save a missing yard was
 * destroyed and stays gone: pass `preYardSave` false. F6 R3: the same for a
 * raider hideout's raid Shipyard and a save before it (`preRaidYardSave`). Pure.
 */
export function adoptBaseYards(placements: readonly GrownPlacement[], match: SavedBaseMatch, preYardSave: boolean, preRaidYardSave = false): Set<number> {
  const out = new Set<number>();
  placements.forEach((p, i) => {
    if (match.rows.has(i)) return;
    if ((preYardSave && isGarrisonYard(p)) || (preRaidYardSave && isRaidYard(p))) out.add(i);
  });
  return out;
}

/** F3 S3 name, kept for its callers and tests. */
export function adoptGarrisonYards(placements: readonly GrownPlacement[], match: SavedBaseMatch, preYardSave: boolean): Set<number> {
  return adoptBaseYards(placements, match, preYardSave);
}

/** The kind a transit link's pad was grown as before teleporter roles R4. */
const PRE_R4_LINK_PAD = 'teleporter';

/**
 * Teleporter roles R4 — a base saved before link pads became Large
 * Teleporters still has its SMALL link pad, which matches no placement (and
 * the new large pad no saved row, so it would count as destroyed). Each
 * link placement left without a row adopts one unmatched saved small pad:
 * the large pad is placed where the plan puts it, with the old pad's saved
 * state (rules, charge, toll, pad hold) and the same share of its health.
 * A link pad destroyed before the save left no row, so it stays gone.
 * Mutates `match` (its rows and unmatched count); returns how many adopted.
 */
export function adoptPreR4LinkPads(placements: readonly GrownPlacement[], saved: readonly SectorSnapshotStructure[], match: SavedBaseMatch): number {
  const used = new Set<SectorSnapshotStructure>(match.rows.values());
  const old = saved.filter((r) => r.kind === PRE_R4_LINK_PAD && !used.has(r));
  let n = 0;
  placements.forEach((p, i) => {
    if (p.link === undefined || p.kind === PRE_R4_LINK_PAD || match.rows.has(i)) return;
    const r = old[n];
    if (r === undefined) return;
    const share = r.health / getStructureKind(PRE_R4_LINK_PAD).maxHealth;
    match.rows.set(i, { ...r, kind: p.kind, health: Math.max(1, Math.round(share * getStructureKind(p.kind).maxHealth)) });
    n++;
  });
  match.unmatched -= n;
  return n;
}
