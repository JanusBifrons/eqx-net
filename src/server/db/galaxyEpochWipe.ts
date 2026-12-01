/**
 * Galaxy epoch wipe — a one-time, versioned reset of the per-sector world
 * save when the galaxy map changes (sector keys stop meaning the same place).
 *
 * The DB worker runs `applyGalaxyEpochWipe` at boot, after `SCHEMA_SQL` and
 * the column migrations and BEFORE it posts READY, so it lands before any
 * store hydrates or any room restores from the DB. One transaction: the
 * sector tables are cleared, every kept player ship is moved to the start
 * sector, and the new epoch is written to `server_meta`. A DB already at the
 * epoch is untouched (idempotent second boot). Guide:
 * docs/architecture/persistence-and-migrations.md "Galaxy epoch wipe".
 */
import { isSealedSectorKey } from '../rooms/sealedSectors.js';

/** `server_meta` key holding the epoch the saved world was written under. */
export const GALAXY_EPOCH_META_KEY = 'galaxy_epoch';

/** Epoch of a DB that predates `server_meta` (the hand-made 21-sector map). */
export const LEGACY_GALAXY_EPOCH = 1;

/**
 * Flip to `true` to also wipe each player's ships, cargo, wallet and economy
 * standing on the next epoch bump (accounts and identity always stay).
 */
export const WIPE_PLAYER_STATE_ON_GALAXY_EPOCH = false;

/** World state keyed by sector (or galaxy-wide state built on it): cleared on
 *  every epoch bump. `holds` is handled separately (ship cargo is per player). */
export const GALAXY_WIPE_SECTOR_TABLES = [
  'game_snapshots',
  'terrain_records',
  'limbo',
  'director_state',
  'allegiance_director_state',
  'economy_state',
  'trade_deals',
] as const;

/** Per-player state, cleared only when `WIPE_PLAYER_STATE_ON_GALAXY_EPOCH`.
 *  (`holds` rows of holder_type 'ship' go with them.) */
export const GALAXY_WIPE_PLAYER_TABLES = [
  'player_ships',
  'player_wallets',
  'player_economy',
] as const;

interface WipeStmt {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}
/** The slice of `node:sqlite`'s DatabaseSync the wipe uses. */
export interface WipeDb {
  exec(sql: string): void;
  prepare(sql: string): WipeStmt;
}

export interface GalaxyWipeOptions {
  /** The epoch this build runs (`GALAXY_EPOCH`). */
  epoch: number;
  /** Where kept player ships are moved (`DEFAULT_SECTOR_KEY`). */
  startSectorKey: string;
  /** Override of `WIPE_PLAYER_STATE_ON_GALAXY_EPOCH` (tests). */
  wipePlayerState?: boolean;
  now?: number;
}

export interface GalaxyWipeResult {
  fromEpoch: number;
  toEpoch: number;
  /** Rows deleted per table (holds included). */
  cleared: Record<string, number>;
  /** Player ships moved to the start sector. */
  shipsReset: number;
}

/** The epoch stored in `server_meta`, or `LEGACY_GALAXY_EPOCH` when none is. */
export function readGalaxyEpoch(db: WipeDb): number {
  const row = db.prepare('SELECT value FROM server_meta WHERE key = ?').get(GALAXY_EPOCH_META_KEY) as
    | { value: string }
    | undefined;
  if (row === undefined) return LEGACY_GALAXY_EPOCH;
  const n = Number(row.value);
  return Number.isFinite(n) ? n : LEGACY_GALAXY_EPOCH;
}

/**
 * Wipe the per-sector save once if the stored epoch is older than
 * `opts.epoch`. Returns null when nothing ran (already at the epoch). A fresh
 * DB (no rows) gets a zero-count result: it just records the epoch.
 */
export function applyGalaxyEpochWipe(db: WipeDb, opts: GalaxyWipeOptions): GalaxyWipeResult | null {
  const fromEpoch = readGalaxyEpoch(db);
  if (fromEpoch >= opts.epoch) return null;
  const wipePlayers = opts.wipePlayerState ?? WIPE_PLAYER_STATE_ON_GALAXY_EPOCH;
  // Real time: a save-file stamp, written before any game clock exists.
  const now = opts.now ?? Date.now();
  const cleared: Record<string, number> = {};
  let shipsReset = 0;
  db.exec('BEGIN');
  try {
    for (const t of GALAXY_WIPE_SECTOR_TABLES) {
      cleared[t] = Number(db.prepare(`DELETE FROM ${t}`).run().changes);
    }
    cleared['holds'] = wipePlayers
      ? Number(db.prepare('DELETE FROM holds').run().changes)
      : Number(db.prepare("DELETE FROM holds WHERE holder_type <> 'ship'").run().changes);
    if (wipePlayers) {
      for (const t of GALAXY_WIPE_PLAYER_TABLES) {
        cleared[t] = Number(db.prepare(`DELETE FROM ${t}`).run().changes);
      }
    } else {
      // Every kept ship parks at the start sector's origin, stopped and
      // inactive; the join path's clear-point nudge moves it off any structure.
      // Sealed-sector rows (sandbox, battles) stay put: the boot purge drops them.
      const rows = db.prepare('SELECT ship_id, last_sector_key FROM player_ships').all() as
        { ship_id: string; last_sector_key: string }[];
      const reset = db.prepare(
        'UPDATE player_ships SET last_sector_key = ?, last_x = 0, last_y = 0, last_vx = 0, last_vy = 0, ' +
        'last_angle = 0, last_angvel = 0, is_active = 0, active_room_id = NULL, updated_at = ? WHERE ship_id = ?',
      );
      for (const r of rows) {
        if (isSealedSectorKey(r.last_sector_key)) continue;
        shipsReset += Number(reset.run(opts.startSectorKey, now, r.ship_id).changes);
      }
    }
    db.prepare(
      'INSERT INTO server_meta (key, value, updated_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    ).run(GALAXY_EPOCH_META_KEY, String(opts.epoch), now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { fromEpoch, toEpoch: opts.epoch, cleared, shipsReset };
}
