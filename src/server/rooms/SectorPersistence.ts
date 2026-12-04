/**
 * Persist + hydrate the sector's volatile state across server restarts.
 *
 * Phase 5 (2026-06-14) — the persistence model is moving toward a BLACKLIST:
 * the world persists by default, only genuinely transient things are excluded.
 * Today this carries swarm health (asteroids) AND fully-reconstructable
 * STRUCTURES (owner / subtype / pose / construction / minerals / power) — the
 * latter fixing "structures are lost after server reset". Still excluded:
 * roaming drones (kind 1, re-seeded at entry sectors by the warp-in director)
 * and scrap (kind 3, transient debris); projectiles/missiles were never swarm
 * entities and are never persisted.
 *
 * Galaxy rooms snapshot once every 60 s during play (and on `onDispose`);
 * hydrate is called once on `onCreate`. Engineering rooms (sectorKey null) skip
 * both — their state is ephemeral by design.
 *
 * The DB read/write is INJECTED (`saveRow` / `loadRow`) so the persist↔hydrate
 * round-trip is unit-testable without the real sqlite worker.
 */

import type { Logger } from 'pino';
import {
  SLOT_X_OFF,
  SLOT_Y_OFF,
  slotBase,
} from '../../shared-types/sabLayout.js';
import { SWARM_KIND_SCRAP } from '../../shared-types/swarmWireFormat.js';
import { STRUCTURE_KIND_CATALOGUE_VERSION } from '../../shared-types/structureKinds.js';
import {
  CURRENT_SCHEMA_VERSION,
  parseSnapshot,
  type SectorSnapshotPayload,
  type SectorSnapshotStructure,
  type SectorSnapshotScrap,
  type SectorSnapshotLingeringHull,
} from './SectorSnapshot.js';
import type { FleetSavedSquad } from '../fleet/fleetPersistence.js';
import type { PackedItem } from '../../shared-types/items.js';
import type { SavedDoor } from '../../core/structures/gateLogic.js';
import { keepWholeNpcBases, migrateStructureRows, wipeRefund, type StructureKindWipes } from './structureKindWipes.js';
import type { Wallet } from '../economy/Wallet.js';
import type { ColdTradeRecord } from '../cargo/tradeNetwork.js';
import { coldNoteOf } from './sectorColdNote.js';
import { walletOwnerOf } from '../../shared-types/relations.js';

/** The minimal structure shape `persist()` reads (a subset of `StructureRecord`). */
export interface PersistableStructure {
  id: string;
  owner: string;
  kind: string;
  x: number;
  y: number;
  /** Phase V — rotation in degrees (absent ⇒ 0). */
  rot?: number;
  /** Build mirror (absent ⇒ not mirrored). */
  mirror?: boolean;
  /** Gates: access setting index (absent ⇒ default). */
  gateAccess?: number;
  /** F3 S1: Shipyard set to Pack (absent ⇒ Launch). */
  packOutput?: boolean;
  /** The owner switched it Off (absent ⇒ On). */
  switchedOff?: boolean;
  /** The owner's power throttle in tenths (absent ⇒ 100%). */
  throttle?: number;
  /** Production (P2b): the owner's recipe and a cycle in progress. */
  recipe?: string;
  prodLoaded?: boolean;
  prodProgress?: number;
  prodChunk?: PackedItem;
  /** F3 S2: packed hulls waiting at a Shipyard to unpack, and the progress. */
  unpacking?: PackedItem[];
  unpackProgress?: number;
  /** Build count (job 2E): outputs left (absent ⇒ repeat forever). */
  prodCount?: number;
  /** Building panels B4 — the recipe queue after the head, and its repeat flag. */
  prodQueue?: readonly string[];
  prodQueueRepeat?: boolean;
  /** Economy v2 W4b — placed from a packed item (build costs only time). */
  prepaid?: boolean;
  /** T4b — a Freight Dock's standing orders. */
  freightOrders?: Array<{ good: string; mode: 'import' | 'export'; level: number }>;
  /** Cargo pods 14c — a storage that refuses auto-unload. */
  acceptAutoUnload?: boolean;
  /** v4 T1 — a teleporter's partner, rules and capacitor charge. */
  tpPartner?: { sectorKey: string; uid: string };
  tpRules?: unknown;
  tpCharge?: number;
  tpToll?: unknown;
  packedQuality?: number;
  /** Capture plan 4E (S6) — the NPC base it was grown in (fallen or captured). */
  originBase?: string;
  isConstructed: boolean;
  constructionProgress: number;
  minerals: number;
  storedPower: number;
  /** Phase 4 (Leveling & XP, WS-0) — structure level (≥ 1). Optional here while
   *  the `StructureRecord` field is owned by WS-B4; `persist()` defaults to 1. */
  level?: number;
}

export interface SectorPersistenceDeps {
  sectorKey: () => string | null;
  sabF32: Float32Array;
  swarmRegistry: {
    all(): Iterable<{ id: string; slot: number; kind: number; fieldRock?: boolean; resources?: number; resourcesMax?: number }>;
    has(entityId: string): boolean;
    /** A roster rock's ore pool to restore (cold sectors C5b). Optional: absent ⇒ not restored. */
    get?(entityId: string): { resources?: number } | null;
  };
  /** Cold sectors C5b — drop a roster rock the save does not list (it broke
   *  before the save: its pieces restore as a wreck lineage). Quiet: no
   *  broadcast, no destroyed event. Optional: absent ⇒ broken rocks respawn. */
  evictRock?: (entityId: string) => void;
  /** Per-entity hull pool — drones/structures are killable; asteroids absent. */
  swarmHealth: Map<string, number>;
  /** Placed structures to persist (the server `StructureRegistry`). */
  structures: () => Iterable<PersistableStructure>;
  /** Gates: a door's current position to save (the GateController; door-power
   *  slice 12). Optional: absent or undefined ⇒ shut, nothing written. */
  gateDoorOf?: (id: string) => SavedDoor | undefined;
  /** Reconstruct the placed structures on hydrate (re-place + restore state +
   *  rebuild the grid). Owned by `SectorRoom` (it holds the spawn machinery). */
  restoreStructures: (rows: readonly SectorSnapshotStructure[]) => void;
  /** Capture 4E (S6) — the NPC bases that fell here (`StructureRegistry.fallenBases`).
   *  Optional: absent ⇒ none written. */
  fallenBases?: () => Iterable<string>;
  /** Capture 4E (S6) — restore the saved falls on hydrate, before the seeders
   *  run. Rows are unvalidated JSON. Optional: absent ⇒ not restored. */
  restoreFallenBases?: (origins: readonly unknown[]) => void;
  /** F3 S3 — the save predates garrison Shipyards (`garrisonYards` absent). */
  notePreGarrisonYardSave?: () => void;
  /** F6 R3 — the save predates hideout raid Shipyards (`raidYards` absent). */
  notePreRaidYardSave?: () => void;
  /** Free-floating scrap pieces to persist (pose from SAB + parent kind +
   *  componentIndex + health). Owned by `SectorRoom` (it reads the SAB). */
  scrapEntities: () => Iterable<SectorSnapshotScrap>;
  /** Reconstruct the scrap pieces on hydrate (re-derive collider + spawn +
   *  seed health). Owned by `SectorRoom`. */
  restoreScrap: (rows: readonly SectorSnapshotScrap[]) => void;
  /** Lingering hulls to persist (the in-world disconnected/displaced ships).
   *  Owned by `SectorRoom` (it reads `lingeringSlots` + the schema + pose cache). */
  lingeringHulls: () => Iterable<SectorSnapshotLingeringHull>;
  /** Reconstruct the lingering hulls on hydrate (re-spawn the in-world hull).
   *  Owned by `SectorRoom`. Runs during hydrate (before any onJoin). */
  restoreLingeringHulls: (rows: readonly SectorSnapshotLingeringHull[]) => void;
  /** RTS slice 9 — the wingman squads to persist (`FleetCommandSubsystem.exportSquads`).
   *  Optional: absent ⇒ no squads are written. */
  fleetSquads?: () => readonly FleetSavedSquad[];
  /** RTS slice 9 — re-form the saved squads on hydrate, AFTER the lingering
   *  hulls (and their wingman brains) are restored. Rows are unvalidated JSON:
   *  the subsystem validates each. Optional: absent ⇒ squads are not restored. */
  restoreFleetSquads?: (rows: readonly unknown[]) => void;
  /** Write a snapshot row for this sector (production: `saveSnapshot`). */
  saveRow: (sectorKey: string, payload: SectorSnapshotPayload) => void;
  /** Cold sectors C6 — write the row and resolve once it is on disk, after
   *  every write queued before it (production: `saveSnapshotLanded`). Used by
   *  `persistFinal`. Optional: absent ⇒ `saveRow`, resolved at once. */
  saveRowLanded?: (sectorKey: string, payload: SectorSnapshotPayload) => Promise<unknown>;
  /** Load the most-recent snapshot row for this sector (production: a sqlite
   *  SELECT). Returns undefined when there is none. */
  loadRow: (sectorKey: string) => { snapshot: string; created_at: number } | undefined;
  logger: Logger;
  /** Lazy sectors S2 — the trade record each save's unloaded note carries
   *  (`StorageService.coldTrade`). Optional: absent ⇒ a note without trade. */
  coldTrade?: () => ColdTradeRecord;
  /** Job 4H — per-kind wipe table (tests inject one). Absent ⇒ `STRUCTURE_KIND_WIPES`. */
  structureKindWipes?: StructureKindWipes;
  /** Deck only P — the wallet a wiped structure's cost goes back to
   *  (`wipeRefund`). Absent or null (a sealed sandbox) ⇒ no refund. */
  refundWallet?: () => Pick<Wallet, 'credit'> | null;
}

/** Campaign 6.3 — coalesce window for event-driven persists (`persistSoon`).
 *  A burst of placements rides ONE snapshot write, and the structure-loss
 *  crash window shrinks from the 60 s cadence to ~this value. */
export const STRUCTURE_PERSIST_COALESCE_MS = 2_000;

export class SectorPersistence {
  /** Pending schedule-once coalesce timer (campaign 6.3). */
  private persistSoonTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: SectorPersistenceDeps) {}

  /**
   * Campaign 6.3 (anti-patterns review Part D #14) — event-driven persist.
   * Called on discrete durable-state changes (structure place / remove /
   * construction complete) so a crash no longer erases up to 60 s of placed
   * structures (the cadence timer + onDispose were the only writers, and a
   * crash runs neither). Schedule-once coalesce: the write fires
   * `STRUCTURE_PERSIST_COALESCE_MS` after the FIRST event of a burst; later
   * events inside the window ride the same write (`persist()` reads live
   * registries at fire time). NOT for per-tick state — discrete events only
   * (the Event Bus rule's persistence cousin).
   */
  persistSoon(): void {
    if (this.deps.sectorKey() === null) return;
    if (this.persistSoonTimer !== null) return;
    this.persistSoonTimer = setTimeout(() => {
      this.persistSoonTimer = null;
      this.persist();
    }, STRUCTURE_PERSIST_COALESCE_MS);
    this.persistSoonTimer.unref?.();
  }

  /** Cancel any pending scheduled persist (room teardown owns the final
   *  onDispose write; a fire-after-teardown would read torn-down registries). */
  dispose(): void {
    if (this.persistSoonTimer !== null) {
      clearTimeout(this.persistSoonTimer);
      this.persistSoonTimer = null;
    }
  }

  /** Galaxy-only — engineering rooms have no persistent identity. */
  persist(): void {
    void this.write(false);
  }

  /** Cold sectors C6 — the dispose save: resolves once it (and every write
   *  queued before it) has landed, so a rebuild of this sector reads it.
   *  Never rejects (a failed write is logged; the rebuild reads what landed). */
  persistFinal(): Promise<void> {
    return this.write(true);
  }

  private write(landed: boolean): Promise<void> {
    const d = this.deps;
    const sectorKey = d.sectorKey();
    if (sectorKey === null) return Promise.resolve();
    const swarm: SectorSnapshotPayload['swarm'] = [];
    for (const rec of d.swarmRegistry.all()) {
      // The persistence BLACKLIST (opt-out model). Drones (kind 1) are NOT
      // persisted via the sector snapshot — they are owned by the
      // LivingWorldDirector, which persists + re-dispatches its squad pool
      // itself (NOT here). Structures (kind 2) and scrap (kind 3) DO persist,
      // but via their richer dedicated arrays below (the bare swarm row lacks
      // owner/construction for a structure, parent-kind/componentIndex for
      // scrap). So the generic swarm[] row carries only asteroids (kind 0).
      if (rec.kind === 1) continue;
      if (rec.kind === SWARM_KIND_SCRAP) continue;
      if (rec.kind === 2) continue;
      // Wreck pieces: saved per lineage (wreckLineageSaves.ts), never here.
      if (rec.kind === 4) continue;
      // Cut-field rocks are cut from the field seed; untouched ones need no save.
      if (rec.fieldRock === true) continue;
      // Asteroids (kind 0): pose + health. Position isn't restored (deterministic
      // from the seed) but is recorded for diagnostics.
      const health = d.swarmHealth.get(rec.id) ?? 0;
      const b = slotBase(rec.slot);
      swarm.push({
        entityId: rec.id,
        kind: rec.kind,
        x: d.sabF32[b + SLOT_X_OFF]!,
        y: d.sabF32[b + SLOT_Y_OFF]!,
        health,
        // C5b — a mined rock's ore left (an untouched one is the seed's).
        ...(rec.resources !== undefined && rec.resources !== rec.resourcesMax ? { resources: rec.resources } : {}),
      });
    }
    const structures: SectorSnapshotStructure[] = [];
    for (const s of d.structures()) {
      structures.push({
        entityId: s.id,
        owner: s.owner,
        kind: s.kind,
        x: s.x,
        ...(s.rot ? { rot: s.rot } : {}),
        ...(s.mirror === true ? { mirror: true } : {}),
        ...(s.gateAccess ? { gateAccess: s.gateAccess } : {}),
        ...doorFields(d.gateDoorOf?.(s.id)),
        ...(s.switchedOff === true ? { switchedOff: true } : {}),
        ...(s.packOutput === true ? { packOutput: true } : {}),
        ...(s.throttle !== undefined ? { throttle: s.throttle } : {}),
        ...(s.recipe ? { recipe: s.recipe } : {}),
        ...(s.prodLoaded ? { prodLoaded: true, prodProgress: s.prodProgress ?? 0 } : {}),
        ...(s.prodCount !== undefined ? { prodCount: s.prodCount } : {}),
        ...(s.prodQueue !== undefined ? { prodQueue: [...s.prodQueue] } : {}),
        ...(s.prodQueueRepeat === true ? { prodQueueRepeat: true } : {}),
        ...(s.prodLoaded && s.prodChunk ? { prodChunk: { ...s.prodChunk, ore: { ...s.prodChunk.ore } } } : {}),
        ...(s.unpacking !== undefined && s.unpacking.length > 0 ? { unpacking: s.unpacking.map((p) => ({ ...p })), ...(s.unpackProgress ? { unpackProgress: s.unpackProgress } : {}) } : {}),
        ...(s.prepaid ? { prepaid: true } : {}),
        ...(s.freightOrders && s.freightOrders.length > 0 ? { freightOrders: s.freightOrders.map((o) => ({ ...o })) } : {}),
        ...(s.acceptAutoUnload === false ? { acceptAutoUnload: false } : {}),
        ...(s.tpPartner !== undefined || s.tpRules !== undefined || (s.tpCharge ?? 0) > 0 || s.tpToll !== undefined
          ? { teleport: {
            ...(s.tpToll !== undefined ? { toll: s.tpToll } : {}),
            ...(s.tpPartner ? { partner: { ...s.tpPartner } } : {}),
            ...(s.tpRules !== undefined ? { rules: s.tpRules } : {}),
            ...((s.tpCharge ?? 0) > 0 ? { charge: s.tpCharge } : {}),
          } }
          : {}),
        ...(s.packedQuality !== undefined ? { packedQuality: s.packedQuality } : {}),
        ...(s.originBase !== undefined ? { originBase: s.originBase } : {}),
        y: s.y,
        health: d.swarmHealth.get(s.id) ?? 0,
        isConstructed: s.isConstructed,
        constructionProgress: s.constructionProgress,
        minerals: s.minerals,
        storedPower: s.storedPower,
        // Phase 4 (Leveling & XP, WS-0) — default 1 until WS-B4 wires the live
        // structure level onto `StructureRecord`. Always written so a hydrated
        // v6 row carries it.
        level: s.level ?? 1,
      });
    }
    const scrap: SectorSnapshotScrap[] = [];
    for (const s of d.scrapEntities()) scrap.push(s);
    const lingeringHulls: SectorSnapshotLingeringHull[] = [];
    for (const h of d.lingeringHulls()) lingeringHulls.push(h);
    const squads: FleetSavedSquad[] = d.fleetSquads !== undefined ? [...d.fleetSquads()] : [];
    const fallenBases: string[] = d.fallenBases !== undefined ? [...d.fallenBases()] : [];
    const payload: SectorSnapshotPayload = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      // Campaign 6.2 — stamp the live structure catalogue so hydrate can
      // detect a catalogue bump between save and restart (C-core 4).
      structureCatalogueVersion: STRUCTURE_KIND_CATALOGUE_VERSION,
      sectorKey,
      savedAtMs: Date.now(),
      swarm,
      rosterRocksComplete: true,
      garrisonYards: true,
      raidYards: true,
      ...(structures.length > 0 ? { structures } : {}),
      ...(scrap.length > 0 ? { scrap } : {}),
      ...(lingeringHulls.length > 0 ? { lingeringHulls } : {}),
      ...(squads.length > 0 ? { squads } : {}),
      ...(fallenBases.length > 0 ? { fallenBases } : {}),
      // Lazy sectors S2 — the save is also the sector's unloaded note.
      coldNote: coldNoteOf(d.structures(), d.coldTrade?.()),
    };
    try {
      if (landed && d.saveRowLanded !== undefined) {
        return d.saveRowLanded(sectorKey, payload).then(
          () => undefined,
          (err: unknown) => { d.logger.warn({ err, sectorKey }, 'final sector snapshot did not land'); },
        );
      }
      d.saveRow(sectorKey, payload);
    } catch (err) {
      d.logger.warn({ err, sectorKey }, 'sector snapshot enqueue failed');
    }
    return Promise.resolve();
  }

  /** C5b — the save lists every roster rock alive at save time, so a seeded
   *  one it lacks broke (or was cleared) before the save; it leaves quietly,
   *  or its ore would come back twice (the rock and its saved pieces). */
  private evictBrokenRocks(saved: readonly { entityId: string; kind: number }[]): number {
    const evict = this.deps.evictRock;
    if (evict === undefined) return 0;
    const keep = new Set<string>();
    for (const e of saved) if (e.kind === 0) keep.add(e.entityId);
    const gone: string[] = [];
    for (const rec of this.deps.swarmRegistry.all()) {
      if (rec.kind === 0 && rec.fieldRock !== true && !keep.has(rec.id)) gone.push(rec.id);
    }
    for (const id of gone) evict(id);
    return gone.length;
  }

  /**
   * Look up the most recent on-disk snapshot for this sector and restore swarm
   * health + reconstruct placed structures. Discards rows that mismatch
   * CURRENT_SCHEMA_VERSION (a save never expires: cold sectors C6); the caller
   * falls through to fresh-spawn.
   */
  hydrate(): void {
    const d = this.deps;
    const sectorKey = d.sectorKey();
    if (sectorKey === null) return;
    let row: { snapshot: string; created_at: number } | undefined;
    try {
      row = d.loadRow(sectorKey);
    } catch (err) {
      d.logger.warn({ err, sectorKey }, 'snapshot hydrate query failed — fresh spawn');
      return;
    }
    if (!row) {
      d.logger.info({ sectorKey }, 'no prior snapshot — fresh sector spawn');
      return;
    }
    // Cold sectors C6: a save never expires (a sector left alone keeps its
    // player structures however long it was cold or the server was down).
    const ageMs = Date.now() - row.created_at; // logged only
    let payload: SectorSnapshotPayload;
    try {
      payload = parseSnapshot(JSON.parse(row.snapshot));
    } catch (err) {
      d.logger.warn({ err, sectorKey }, 'snapshot parse/version mismatch — fresh sector spawn');
      return;
    }
    let restored = 0;
    for (const e of payload.swarm) {
      // Asteroids aren't health-tracked; drones aren't persisted. Only
      // health-bearing already-spawned entities get their HP restored here.
      if (e.kind !== 0) continue;
      if (d.swarmRegistry.has(e.entityId)) {
        d.swarmHealth.set(e.entityId, e.health);
        const rec = e.resources !== undefined ? d.swarmRegistry.get?.(e.entityId) : null;
        if (rec) rec.resources = e.resources;
        restored += 1;
      }
    }
    const rocksGone = payload.rosterRocksComplete === true ? this.evictBrokenRocks(payload.swarm) : 0;
    // Campaign 6.2 (C-core 4): the catalogue-version gate. Structure rows
    // couple to catalogue stats (maxHealth, constructionCost) beyond the
    // append-only `kind` id, so rows minted under a different catalogue are
    // discarded — structures fresh-spawn while the rest of the snapshot
    // (asteroid health / scrap / lingering hulls) restores normally. Job 4H:
    // a bump that flags its changed kinds (`STRUCTURE_KIND_WIPES`) discards
    // only rows of those kinds.
    const migration = migrateStructureRows(
      payload.structures ?? [],
      payload.structureCatalogueVersion,
      STRUCTURE_KIND_CATALOGUE_VERSION,
      d.structureKindWipes,
    );
    // Cold sectors C5a — a base that lost rows to a kind wipe reseeds whole
    // (its seeder restores saved holds over fresh stock), never with holes.
    const structures = migration.wiped > 0 ? keepWholeNpcBases(migration.kept, payload.structures ?? []) : migration.kept;
    if (migration.wiped > 0) {
      d.logger.warn(
        {
          sectorKey,
          stored: payload.structureCatalogueVersion,
          live: STRUCTURE_KIND_CATALOGUE_VERSION,
          discarded: migration.wiped,
          wholeSet: migration.wholeSet,
        },
        migration.wholeSet
          ? 'structure catalogue version mismatch — structures fresh-spawn'
          : 'structure catalogue version bump — flagged kinds wiped',
      );
    }
    // Deck only P ("refund and clear"): each wiped building's cost goes back
    // to its owner's wallet — paid at the end of the hydrate, AFTER the
    // live-stamped snapshot is written (see below), so a restart never pays twice.
    const wallet = d.refundWallet?.() ?? null;
    const refunds: Array<{ to: string; n: number }> = [];
    if (wallet !== null) {
      for (const r of migration.dropped) {
        const to = walletOwnerOf(r.owner);
        const n = wipeRefund(r);
        if (to !== null && n > 0) refunds.push({ to, n });
      }
    }
    if (structures.length > 0) {
      try {
        d.restoreStructures(structures);
      } catch (err) {
        d.logger.warn({ err, sectorKey }, 'structure restore failed — partial hydrate');
      }
    }
    // Capture 4E (S6) — the sector's fallen NPC bases (the seeders run after
    // hydrate and skip them). Older snapshots have none; a non-array is ignored.
    if (Array.isArray(payload.fallenBases)) d.restoreFallenBases?.(payload.fallenBases);
    if (payload.garrisonYards !== true) d.notePreGarrisonYardSave?.(); // F3 S3
    if (payload.raidYards !== true) d.notePreRaidYardSave?.(); // F6 R3
    const scrap = payload.scrap ?? [];
    if (scrap.length > 0) {
      try {
        d.restoreScrap(scrap);
      } catch (err) {
        d.logger.warn({ err, sectorKey }, 'scrap restore failed — partial hydrate');
      }
    }
    const lingeringHulls = payload.lingeringHulls ?? [];
    if (lingeringHulls.length > 0) {
      try {
        d.restoreLingeringHulls(lingeringHulls);
      } catch (err) {
        d.logger.warn({ err, sectorKey }, 'lingering-hull restore failed — partial hydrate');
      }
    }
    // RTS slice 9 — squads after the hulls (members must be attached first).
    // Older snapshots have none; a non-array is ignored.
    const squads: readonly unknown[] = Array.isArray(payload.squads) ? payload.squads : [];
    if (squads.length > 0 && d.restoreFleetSquads !== undefined) {
      try {
        d.restoreFleetSquads(squads);
      } catch (err) {
        d.logger.warn({ err, sectorKey }, 'wingman squad restore failed — partial hydrate');
      }
    }
    if (refunds.length > 0) {
      // Once only: the save that stamps the live version goes first (queued
      // ahead of the wallet ops on the one DB writer), then the credits. A crash
      // between them loses the refund; it never mints a second one.
      this.persist();
      let refunded = 0;
      for (const r of refunds) { wallet!.credit(r.to, r.n, 'structure_wipe_refund'); refunded += r.n; }
      d.logger.info({ sectorKey, refunded }, 'wiped structures refunded to their owners');
    }
    d.logger.info(
      {
        sectorKey,
        ageMs,
        restored,
        rocksGone,
        structures: structures.length,
        scrap: scrap.length,
        lingeringHulls: lingeringHulls.length,
        squads: squads.length,
      },
      'sector hydrated from snapshot',
    );
  }
}

/** A saved door as record fields (absent ⇒ shut). */
function doorFields(door: SavedDoor | undefined): { doorPos?: number; doorClip?: string } {
  return door ? { doorPos: door.pos, doorClip: door.clip } : {};
}
