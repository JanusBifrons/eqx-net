/**
 * Per-sector snapshot payload (Phase 8) — the volatile state we persist
 * across server restarts. Position is NOT included (deterministic from the
 * config seed); only swarm health, which is the only state that meaningfully
 * changes over time without ship interaction.
 *
 * Bumping `CURRENT_SCHEMA_VERSION` is the canonical "tear down all sectors
 * and reseed" knob. Any persisted snapshot whose version doesn't match the
 * current value is silently discarded at hydrate time and the sector
 * fresh-spawns from config. See docs/architecture/persistence-and-migrations.md.
 */

import type { FleetSavedModeData, FleetSavedShip, FleetSavedSquad } from '../fleet/fleetPersistence.js';
import type { StructureKindId } from '../../shared-types/structureKinds.js';

// v3 (Phase 5 2026-06-14): structures FULLY persisted + reconstructed.
// v4 (Phase 5 2026-06-14): SCRAP persists too.
// v5 (Phase 5 2026-06-14): LINGERING HULLS persist too — a disconnected /
// displaced ship reappears in its sector "where you left it" after a restart
// (visible to others, reclaimable by the owner). Rosters are unlimited (200 anti-abuse guard);
// ships persist once spawned until abandoned (→ scrap). Bumping discards every
// older snapshot and reseeds all sectors.
// v6 (Phase 4 leveling/XP, WS-0): structures[] gain a `level` (default 1) — the
// per-structure progression an Upgrade build phase increments (WS-B4). Tear-down
// on the bump: every v5 snapshot is discarded and all sectors fresh-spawn.
// v7 (campaign 6.2, anti-patterns review C-core 4): the payload gains a REQUIRED
// `structureCatalogueVersion` stamp (the STRUCTURE_KIND_CATALOGUE_VERSION live
// at persist time). Hydrate validates it — a mismatch discards ONLY the
// structures[] portion (asteroid health / scrap / lingering hulls are not
// structure-catalogue-coupled and still restore). Tear-down on the bump itself:
// every v6 snapshot is discarded and all sectors fresh-spawn.
// RTS slice 9 (2026-11-14): lingeringHulls[] gain OPTIONAL wingman fields
// (mode / modeData / stance / squadId) and the payload an optional squads[].
// Additive + optional like structures[].rot / recipe / teleport before them, so
// NO bump (a bump would discard every saved sector, players' structures too):
// a v7 snapshot without them hydrates with default brains, and the new fields
// are validated where they are read.
export const CURRENT_SCHEMA_VERSION = 7;

export interface SectorSnapshotEntity {
  entityId: string;
  /** 0 = asteroid, 1 = drone, 2 = structure — matches `SwarmKind`. */
  kind: number;
  /** Last-known position. Recorded for diagnostics; NOT restored on hydrate
   *  (positions are deterministic from config; restoring would create entity-id
   *  stability problems on shape changes). */
  x: number;
  y: number;
  /** The actually-persisted state: how much HP this entity has left. */
  health: number;
  /** A mined roster rock's ore left (cold sectors C5b). Absent ⇒ the seed's. */
  resources?: number;
}

/**
 * A placed structure, with the FULL state needed to reconstruct it on hydrate
 * (the swarm record only carries pose + health — owner / subtype / construction
 * / minerals / power live in the server `StructureRegistry`). Position IS
 * restored (structures are player-placed, NOT deterministic from the config
 * seed). Connections are NOT persisted — they re-derive from the auto-connect
 * sweep once the structures are re-placed.
 */
export interface SectorSnapshotStructure {
  /** Swarm entity id (also the binary-wire id) at save time. */
  entityId: string;
  /** Owning playerId. */
  owner: string;
  /** Structure subtype id (`StructureKindId`). */
  kind: string;
  x: number;
  y: number;
  /** Phase V — rotation in degrees (0/90/180/270). Absent ⇒ 0. */
  rot?: number;
  /** Build mirror: placed left-right flipped. Absent ⇒ not. Additive +
   *  optional (no schema bump), like `rot`. */
  mirror?: boolean;
  /** Gates: who the gate opens for (GATE_ACCESS_IDS index). Absent ⇒ default. */
  gateAccess?: number;
  /** Gates (door-power slice 12): a door's position P (1..DOOR_POS_MAX) at
   *  save time and the clip it belongs to ('door', or the airlock end
   *  'door-a' / 'door-b'). Absent ⇒ every door shut. */
  doorPos?: number;
  doorClip?: string;
  /** The owner switched it Off. Absent ⇒ On. */
  switchedOff?: boolean;
  /** F3 S1: Shipyard set to Pack. */
  packOutput?: boolean;
  /** The owner's power throttle in tenths. Absent ⇒ 100%. */
  throttle?: number;
  /** Production (P2b): the owner's recipe (a RecipeId) and a cycle in progress
   *  (its inputs are already taken). Absent ⇒ default recipe, idle. */
  recipe?: string;
  prodLoaded?: boolean;
  /** A chunk recipe's loaded rock chunk (its ore still to pay out). */
  prodChunk?: { product: string; quality: number; uid?: string; weight?: number; ore?: Record<string, number> };
  /** F3 S2: packed hulls waiting at a Shipyard to unpack, and the progress. */
  unpacking?: Array<{ product: string; quality: number; uid?: string; weight?: number }>;
  unpackProgress?: number;
  /** Economy v2 W4b — placed from a packed item. Absent ⇒ built from minerals. */
  prepaid?: boolean;
  /** T4b — a Freight Dock's standing orders. Absent ⇒ none. */
  freightOrders?: Array<{ good: string; mode: 'import' | 'export'; level: number }>;
  /** Cargo pods 14c — false: refuses auto-unload. Absent ⇒ accepts. */
  acceptAutoUnload?: boolean;
  /** v4 T1 — a teleporter's partner, rules (validated on restore) and charge. */
  teleport?: { partner?: { sectorKey: string; uid: string }; rules?: unknown; charge?: number; toll?: unknown };
  /** The packed item's quality (a deconstruct repacks it). */
  packedQuality?: number;
  /** Capture plan 4E (S6) — the NPC base a fallen or captured piece was grown
   *  in (`npc:<faction>:<baseId>`): that base never regrows. Absent ⇒ not from
   *  a fallen base. Additive + optional (no schema bump). */
  originBase?: string;
  prodProgress?: number;
  /** Build count (job 2E): outputs left. Absent ⇒ repeat forever. */
  prodCount?: number;
  /** Building panels B4 — the recipe queue after the head (RecipeIds,
   *  validated on restore) and its repeat flag. Absent ⇒ no queue / off. */
  prodQueue?: unknown[];
  prodQueueRepeat?: boolean;
  /** Hull HP at save time. */
  health: number;
  /** Built vs blueprint. */
  isConstructed: boolean;
  /** Minerals delivered toward construction (0..constructionCost). */
  constructionProgress: number;
  /** Minerals stored here (the Capital bank / a Miner buffer). */
  minerals: number;
  /** Stored power (batteries). */
  storedPower: number;
  /** Phase 4 (Leveling & XP, WS-0) — structure level (≥ 1). A fresh structure
   *  is level 1; the Upgrade build phase (WS-B4) increments it. Optional on the
   *  TYPE for back-compat with older in-process callers, but always written by
   *  `SectorPersistence.persist()` (defaulting to 1). The schema bump to v6
   *  discards every persisted v5 row, so a hydrated row always carries it. */
  level?: number;
}

/**
 * A free-floating scrap piece (kind 3, scrap-on-death). Persisted with its
 * drifted pose + parent ship-kind + scrap-group component index; the convex-hull
 * collider is RE-DERIVED on hydrate from `(parentShipKind, componentIndex)` (the
 * same `scrapColliderFor` mapping the death path uses), so it is never on the
 * wire NOR in the snapshot — only the small identifying fields are.
 */
export interface SectorSnapshotScrap {
  entityId: string;
  /** Parent ship-kind id the piece broke off of (rides the shared shipKind byte). */
  parentShipKind: string;
  /** Index into `shipScrapGroups(parentShipKind)`. */
  componentIndex: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** World math-up angle. */
  angle: number;
  health: number;
}

/**
 * A lingering hull (a disconnected / fresh-spawn-displaced ship, `isActive=false`,
 * still drifting in the sector). Persisted so it reappears in-world after a
 * server restart (Phase 5 v5). The `shipInstanceId` is the roster shipId — the
 * stable hull identity across disconnect↔reconnect↔abandon — so reconnect rebinds
 * to the reconstructed hull and abandon→scrap still keys correctly.
 */
export interface SectorSnapshotLingeringHull {
  shipInstanceId: string;
  playerId: string;
  kind: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angvel: number;
  health: number;
  /** True if the shield was down at persist time (hull exposed). */
  shieldDown: boolean;
  /** RTS slice 9 — the wingman's standing job (optional, additive: absent on
   *  snapshots written before it ⇒ the default Defend-here / Defensive brain).
   *  Validated on hydrate (`fleet/fleetPersistence.ts`); an invalid part is
   *  dropped. Direct orders are never persisted. */
  mode?: FleetSavedShip['mode'];
  modeData?: FleetSavedModeData;
  stance?: FleetSavedShip['stance'];
  /** The squad it was in (informational; `SectorSnapshotPayload.squads` is
   *  the authority). */
  squadId?: string;
}

/** A teleporter in a cold sector: what pairing and listings need. */
export interface ColdTeleporter {
  uid: string;
  kind: StructureKindId;
  owner: string;
  isConstructed: boolean;
}

/** Lazy sectors S2 — a sector's unloaded note (`sectorColdNote.ts`). */
export interface SectorColdNote {
  /** Structures per owner, `[owner, count]` (the counts sum to the total). */
  owners: Array<[string, number]>;
  teleporters: ColdTeleporter[];
  /** Factions F2c — station taxes the sector's NPC bases pay per game
   *  second, `[owner, credits/s]` (built modules only); absent when none. */
  taxes?: Array<[string, number]>;
  /** The trade record (`StorageService.coldTrade`), holds left out; absent
   *  on a room with none. */
  trade?: {
    /** `StructureRecord` copies (typed loosely here: no import cycle). */
    structures: object[];
    nets: Array<[string, string[]]>;
  };
}

export interface SectorSnapshotPayload {
  schemaVersion: number;
  /** Campaign 6.2 (v7) — the `STRUCTURE_KIND_CATALOGUE_VERSION` live when this
   *  snapshot was written. Hydrate compares it against the running catalogue:
   *  a mismatch means the structures[] rows were minted under different kind
   *  stats (health vs maxHealth, constructionProgress vs constructionCost), so
   *  ONLY that portion is discarded (structures fresh-spawn) while the rest of
   *  the snapshot restores. The sibling of the roster's
   *  `SHIP_KIND_CATALOGUE_VERSION` drift handling — but tear-down rather than
   *  clamp, because structure rows couple to more catalogue fields than HP. */
  structureCatalogueVersion: number;
  sectorKey: string;
  savedAtMs: number;
  swarm: SectorSnapshotEntity[];
  /** Placed structures, fully reconstructable (Phase 5 — was previously lost on
   *  restart). Absent on a sector that has none. */
  structures?: SectorSnapshotStructure[];
  /** Free-floating scrap pieces (Phase 5 v4). Absent when none. */
  scrap?: SectorSnapshotScrap[];
  /** Lingering hulls (Phase 5 v5 — "lingers forever where you left it"). Absent
   *  when none. */
  lingeringHulls?: SectorSnapshotLingeringHull[];
  /** RTS slice 9 — wingman squads (members are lingering hulls' ids).
   *  Optional, additive (no version bump); re-validated on hydrate (schema,
   *  owner, membership, escort target). Absent when none. */
  squads?: FleetSavedSquad[];
  /** Capture 4E (S6) — the NPC bases (`npc:<faction>:<baseId>`) that fell in
   *  this sector (`StructureRegistry.fallenBases`); the seeders never regrow
   *  them. Optional, additive (no version bump); re-validated on hydrate.
   *  Absent when none (and on an old save). */
  fallenBases?: string[];
  /** Cold sectors C5b — `swarm` lists EVERY roster rock alive at save time,
   *  so hydrate evicts a seeded one it lacks (it broke). Absent on an old
   *  save: missing rocks respawn as before. */
  rosterRocksComplete?: true;
  /** F3 S3 — written by every save since military bases grew a garrison
   *  Shipyard. Absent on an older save: a saved military base that lacks its
   *  yard gains it in place (`adoptGarrisonYards`); present, a missing yard
   *  was destroyed and stays gone. */
  garrisonYards?: true;
  /** F6 R3 — written by every save since raider hideouts grew a raid
   *  Shipyard. Absent on an older save: a saved hideout without one gains it
   *  in place; present, a missing raid yard was destroyed and stays gone. */
  raidYards?: true;
  /** Lazy sectors S2 — what the galaxy knows of this sector while it is
   *  unloaded, as of this save (`readColdNote`). Optional, additive (no
   *  version bump); only read when the save's versions match the live ones. */
  coldNote?: SectorColdNote;
}

/**
 * Future migration entrypoint. Phase 8 strategy: tear-down-on-change.
 * When a future phase needs to preserve data across a schema bump, register
 * a migration here. Until then, throwing forces a clean fresh-spawn — which
 * is also what `hydrateFromSnapshot` does on schema mismatch (it catches the
 * throw and falls through to fresh-spawn).
 */
export function migrateSnapshot(_snap: unknown, fromV: number, toV: number): SectorSnapshotPayload {
  // v5 → v6 (Phase 4 leveling/XP, WS-0): structures[] gained a `level` field.
  // The added field defaults to 1 and there is no player-facing value in
  // preserving a v5 galaxy across the bump, so this stays a tear-down arm
  // (Phase-8 strategy) — throw, and the hydrate caller fresh-spawns. Kept as an
  // explicit arm so a future preserving migration slots in by replacing the
  // throw with a mechanical v5→v6 transform.
  if (fromV === 5 && toV === 6) {
    throw new Error(
      `No migration from sector-snapshot schema v5 to v6 (structures[].level added). ` +
      `Tear-down-on-change: every v5 snapshot is discarded and all sectors fresh-spawn.`,
    );
  }
  // v6 → v7 (campaign 6.2): the payload gained the required
  // `structureCatalogueVersion` stamp. A v6 row has no stamp to validate, so
  // this stays a tear-down arm — throw, and the hydrate caller fresh-spawns.
  if (fromV === 6 && toV === 7) {
    throw new Error(
      `No migration from sector-snapshot schema v6 to v7 (structureCatalogueVersion added). ` +
      `Tear-down-on-change: every v6 snapshot is discarded and all sectors fresh-spawn.`,
    );
  }
  throw new Error(
    `No migration from sector-snapshot schema v${fromV} to v${toV}. ` +
    `Bump CURRENT_SCHEMA_VERSION to discard old snapshots and reseed all sectors, ` +
    `or register a migration here.`,
  );
}

/**
 * Validates a parsed JSON object as a current-version snapshot. Returns the
 * payload if valid; throws otherwise. Caller is responsible for catching and
 * falling through to fresh-spawn.
 */
export function parseSnapshot(raw: unknown): SectorSnapshotPayload {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('parseSnapshot: not an object');
  }
  const obj = raw as Record<string, unknown>;
  const v = obj['schemaVersion'];
  if (typeof v !== 'number') {
    throw new Error('parseSnapshot: missing schemaVersion');
  }
  if (v !== CURRENT_SCHEMA_VERSION) {
    return migrateSnapshot(obj, v, CURRENT_SCHEMA_VERSION);
  }
  // Trust the shape past this point — sole writer is this codebase.
  return obj as unknown as SectorSnapshotPayload;
}
