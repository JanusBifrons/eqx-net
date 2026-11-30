/**
 * Per-kind wipe flag for the structure-catalogue version gate (plan wave 4,
 * job 4H). Extends `SectorPersistence.hydrate`'s `STRUCTURE_KIND_CATALOGUE_VERSION`
 * gate: a bump used to discard EVERY saved structure; a bump that lists the
 * kinds it changed here discards only rows of those kinds.
 *
 * How to flag: when you bump `STRUCTURE_KIND_CATALOGUE_VERSION` to N, add
 * `N: ['kind-id', ...]` below naming every kind whose record changed. A bump
 * with no entry keeps the old behaviour (every saved structure is discarded),
 * so forgetting the flag fails safe. Entries are permanent history: never
 * edit or remove one, or a sector still saved at an older version would
 * migrate wrongly.
 *
 * Deck only P (owner: "refund and clear"): every dropped row is refunded to
 * its owner's wallet (`wipeRefund`; an NPC owner has none). The hydrate
 * persists soon after a wipe, so the next snapshot stamps the live version and
 * a wipe (and its refund) happens once.
 */
import { getStructureKind, isStructureKindId } from '../../shared-types/structureKinds.js';

import { isNpcOwner } from '../../shared-types/relations.js';

/** Catalogue version → the structure kind ids whose record changed at it. */
export type StructureKindWipes = Readonly<Record<number, readonly string[]>>;

export const STRUCTURE_KIND_WIPES: StructureKindWipes = Object.freeze({
  // 16→17 (base platforms): every kind gained `deckSlot`; no size or stat changed.
  17: [],
  // 17→18 (structure-shapes S9): the Capital lost its crane bay pad; a smaller
  // keep-clear area cannot overlap anything, so nothing is wiped.
  18: [],
  // 18→19: number skipped (no catalogue change shipped at 19); kept so an
  // 18 or older save migrates per kind instead of losing every building.
  19: [],
  // 19→20 (structure shapes S4): the heavy industry + mining footprints follow their option-B parts.
  20: ['miner', 'reclaimer', 'assembly_plant', 'ore_processing_complex', 'deep_core_rig'],
  // 20→21 (structure shapes S5): the Shipyard's option-B parts grow its footprint.
  21: ['shipyard'],
  // 21→22: number skipped (S6 moved to 29 in the structure-shapes rechain);
  // empty so an older save still migrates per kind.
  22: [],
  // →23 (structure shapes S7): the one-hex chamber, 800×800 → 1199×1038.
  23: ['teleporter', 'pocket_pad'],
  // →24 (structure shapes SCAP + deck only P): the Capital is the ring
  // fortress and every base sits on the hex deck. A saved base was laid off
  // the deck, so every kind is wiped and refunded (owner: "refund and clear").
  24: [
    'capital', 'connector', 'solar', 'miner', 'turret', 'battery', 'shield_pylon', 'laser_bolt_turret',
    'missile_turret', 'cargo_bay', 'shield_gate', 'shield_airlock', 'gas_collector', 'reclaimer', 'smelter',
    'refinery', 'silicon_works', 'hydroponics', 'fabricator', 'munitions_works', 'freight_dock', 'deep_core_rig',
    'ore_processing_complex', 'assembly_plant', 'research_lab', 'autocannon_turret', 'reactor', 'battery_bank',
    'storage_vault', 'shipyard', 'habitat_module', 'tower_module', 'mine_layer', 'teleporter', 'teleporter_large',
    'alien_gate', 'pocket_pad', 'aa_quad_40mm', 'dp_mount_5in', 'coastal_casemate_8in', 'coastal_turret_11in',
    'coastal_barbette_16in', 'coastal_lindemann', 'siege_gun_80cm', 'territory_lock', 'road',
  ],
  // →25 (structure shapes A-solar): the Solar's option-B parts grow its footprint.
  25: ['solar'],
  // →26 (structure shapes A-shipyard): the Shipyard's corner wedges are pulled
  // in to the yard, so an old yard could overlap on restore.
  26: ['shipyard'],
  // →27 (structure shapes A-power): the power footprints follow their option-B
  // parts. Wiping the connector wipes every saved cable network (owner OK).
  27: ['reactor', 'battery_bank', 'battery', 'connector'],
  // →28 (structure shapes A-heavy): the miner and reclaimer shrink to 0.89
  // (deck margin), nothing wiped for that; the assembly plant and deep core
  // rig follow their fp11 designs at 0.96 and grow wider (450 -> 479, 472 ->
  // 499 half width), so their saved rows could overlap and are wiped. The ore
  // complex only shrinks.
  28: ['assembly_plant', 'deep_core_rig'],
  // →29 (structure shapes S6): the turrets + defence kinds take their option-B footprints.
  29: ['laser_bolt_turret', 'missile_turret', 'autocannon_turret', 'dp_mount_5in', 'mine_layer', 'coastal_barbette_16in', 'territory_lock'],
  // →30 (structure shapes A-freight): the freight dock goes option B (no pad; parts footprint).
  30: ['freight_dock'],
  // →31 (structure shapes S7b): the plate chamber, 2120×2120 → 3347×3638.
  31: ['teleporter_large'],
  // →32 (structure shapes S3): storage + light production take their option-B
  // footprints; every one grows on at least one axis (first keyed 19).
  32: ['storage_vault', 'cargo_bay', 'gas_collector', 'smelter', 'refinery', 'silicon_works', 'fabricator', 'research_lab', 'habitat_module', 'tower_module', 'hydroponics'],
});

export interface StructureMigration<T> {
  kept: T[];
  /** The dropped rows themselves (refunded by the hydrate). */
  dropped: T[];
  /** Rows dropped (flagged kinds, or the whole set). */
  wiped: number;
  /** True when no per-kind path existed and every row was discarded. */
  wholeSet: boolean;
}

/**
 * Migrate saved structure rows from `storedVersion` to `liveVersion`. Keeps
 * every row when the versions match; drops rows of the flagged kinds when
 * every bump in between is flagged; otherwise drops them all.
 */
export function migrateStructureRows<T extends { kind: string }>(
  rows: readonly T[],
  storedVersion: number | undefined,
  liveVersion: number,
  wipes: StructureKindWipes = STRUCTURE_KIND_WIPES,
): StructureMigration<T> {
  if (storedVersion === liveVersion) return { kept: [...rows], dropped: [], wiped: 0, wholeSet: false };
  const wiped = new Set<string>();
  let perKind = storedVersion !== undefined && storedVersion < liveVersion;
  if (perKind) {
    for (let v = storedVersion! + 1; v <= liveVersion; v++) {
      const kinds = wipes[v];
      if (kinds === undefined) { perKind = false; break; }
      for (const k of kinds) wiped.add(k);
    }
  }
  if (!perKind) return { kept: [], dropped: [...rows], wiped: rows.length, wholeSet: true };
  const kept = rows.filter((r) => !wiped.has(r.kind));
  const dropped = rows.filter((r) => wiped.has(r.kind));
  return { kept, dropped, wiped: dropped.length, wholeSet: false };
}

/**
 * Credits a dropped row refunds: its kind's `constructionCost` when it was
 * built or placed from a packed item, else the minerals delivered so far.
 * An unknown kind refunds nothing.
 */
export function wipeRefund(row: { kind: string; isConstructed: boolean; constructionProgress: number; prepaid?: boolean }): number {
  if (!isStructureKindId(row.kind)) return 0;
  const cost = getStructureKind(row.kind).constructionCost;
  const n = row.isConstructed || row.prepaid === true ? cost : Math.min(cost, row.constructionProgress);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Cold sectors C5a — after a per-kind wipe, drop every kept row of an NPC
 * base that lost any row: its seeder then grows it whole from the seed (and
 * restores its saved holds over fresh stock) instead of re-placing a base
 * with the wiped kinds missing for good. Player rows are untouched.
 */
export function keepWholeNpcBases<T extends { owner: string }>(kept: readonly T[], all: readonly T[]): T[] {
  const keptSet = new Set(kept);
  const holed = new Set<string>();
  for (const r of all) if (!keptSet.has(r) && isNpcOwner(r.owner)) holed.add(r.owner);
  return holed.size === 0 ? [...kept] : kept.filter((r) => !holed.has(r.owner));
}
