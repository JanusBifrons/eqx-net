/**
 * Galaxy epoch wipe — a one-time, versioned reset of the saved world when the
 * galaxy map changes (sector keys stop meaning the same place).
 *
 * The DB worker runs `applyGalaxyEpochWipe` at boot, after `SCHEMA_SQL` and
 * the column migrations and BEFORE it posts READY, so it lands before any
 * store hydrates or any room restores from the DB. One transaction: every
 * world and player-progress table is cleared and the new epoch is written to
 * `server_meta`. Accounts and identity are never touched. A DB already at the
 * epoch is untouched (idempotent second boot). Guide:
 * docs/architecture/persistence-and-migrations.md "Galaxy epoch wipe".
 */

/** `server_meta` key holding the epoch the saved world was written under. */
export const GALAXY_EPOCH_META_KEY = 'galaxy_epoch';

/** Epoch of a DB that predates `server_meta` (the hand-made 21-sector map). */
export const LEGACY_GALAXY_EPOCH = 1;

/**
 * Cleared on every epoch bump: the per-sector world (snapshots, terrain,
 * directors, economy, deals, every hold) and each player's ships, credits and
 * economy standing. Accounts and identity tables are NOT in this list.
 */
export const GALAXY_WIPE_TABLES = [
  'game_snapshots',
  'terrain_records',
  'limbo',
  'director_state',
  'allegiance_director_state',
  'economy_state',
  'trade_deals',
  'holds',
  'player_ships',
  'player_wallets',
  'player_economy',
] as const;

interface WipeStmt {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): unknown;
}
/** The slice of `node:sqlite`'s DatabaseSync the wipe uses. */
export interface WipeDb {
  exec(sql: string): void;
  prepare(sql: string): WipeStmt;
}

export interface GalaxyWipeOptions {
  /** The epoch this build runs (`GALAXY_EPOCH`). */
  epoch: number;
  now?: number;
}

export interface GalaxyWipeResult {
  fromEpoch: number;
  toEpoch: number;
  /** Rows deleted per table. */
  cleared: Record<string, number>;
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
 * Wipe the saved world once if the stored epoch is older than `opts.epoch`.
 * Returns null when nothing ran (already at the epoch). A fresh DB (no rows)
 * gets a zero-count result: it just records the epoch.
 */
export function applyGalaxyEpochWipe(db: WipeDb, opts: GalaxyWipeOptions): GalaxyWipeResult | null {
  const fromEpoch = readGalaxyEpoch(db);
  if (fromEpoch >= opts.epoch) return null;
  // Real time: a save-file stamp, written before any game clock exists.
  const now = opts.now ?? Date.now();
  const cleared: Record<string, number> = {};
  db.exec('BEGIN');
  try {
    for (const t of GALAXY_WIPE_TABLES) {
      cleared[t] = Number(db.prepare(`DELETE FROM ${t}`).run().changes);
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
  return { fromEpoch, toEpoch: opts.epoch, cleared };
}
