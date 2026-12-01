/**
 * Galaxy epoch wipe: an old-epoch DB loses its per-sector save once, keeps
 * accounts and player ships (moved to the start sector), and a second run is a
 * no-op; a fresh DB just records the epoch.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import { SCHEMA_SQL } from './schema.js';
import {
  applyGalaxyEpochWipe,
  readGalaxyEpoch,
  GALAXY_WIPE_SECTOR_TABLES,
  LEGACY_GALAXY_EPOCH,
  type WipeDb,
} from './galaxyEpochWipe.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (f: string) => WipeDb };

const EPOCH = 2;
const START = 'sol-prime';

function count(db: WipeDb, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function shipRow(db: WipeDb, shipId: string, sector: string): void {
  db.prepare(
    'INSERT INTO player_ships (ship_id, player_id, user_id, kind, health, last_sector_key, last_x, last_y, ' +
    'last_vx, last_vy, last_angle, last_angvel, is_active, active_room_id, expires_at, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(shipId, 'p1', 'u1', 'fighter', 80, sector, 1234, -567, 3, 4, 1.2, 0.1, 1, 'room-x', 0, 1, 1);
}

function seedOldWorld(db: WipeDb): void {
  db.prepare("INSERT INTO users (id, email, password_hash, display_name, created_at, updated_at) VALUES ('u1', 'a@b.c', 'h', 'Al', 1, 1)").run();
  db.prepare("INSERT INTO account_players (user_id, player_id, created_at, updated_at) VALUES ('u1', 'p1', 1, 1)").run();
  db.prepare("INSERT INTO game_snapshots (sector_id, snapshot, created_at) VALUES ('vega-reach', '{}', 1)").run();
  db.prepare("INSERT INTO terrain_records (sector_key, rock_key, layout_version, pool, consumed, updated_at) VALUES ('vega-reach', 5, 1, 10, 0, 1)").run();
  db.prepare("INSERT INTO limbo (player_id, user_id, sector_key, payload_json, expires_at, created_at, updated_at) VALUES ('p1', 'u1', 'vega-reach', '{}', 9, 1, 1)").run();
  db.prepare("INSERT INTO director_state (id, payload_json, created_at, updated_at) VALUES (1, '{}', 1, 1)").run();
  db.prepare("INSERT INTO allegiance_director_state (allegiance, payload_json, created_at, updated_at) VALUES ('robot', '{}', 1, 1)").run();
  db.prepare("INSERT INTO economy_state (key, payload_json, updated_at) VALUES ('market', '{}', 1)").run();
  db.prepare("INSERT INTO trade_deals (deal_id, owner_id, payload_json, updated_at) VALUES ('d1', 'p1', '{}', 1)").run();
  db.prepare("INSERT INTO player_wallets (player_id, balance, updated_at) VALUES ('p1', 500, 1)").run();
  db.prepare("INSERT INTO player_economy (player_id, payload_json, updated_at) VALUES ('p1', '{}', 1)").run();
  for (const [uid, type] of [['ship-1', 'ship'], ['pod-1', 'pod'], ['st-1', 'structure'], ['h-1', 'hauler'], ['bp-1', 'fitted']] as const) {
    db.prepare("INSERT INTO holds (holder_uid, holder_type, owner_id, sector_key, payload_json, updated_at) VALUES (?, ?, 'p1', 'vega-reach', '{}', 1)").run(uid, type);
  }
  shipRow(db, 'ship-1', 'vega-reach');
  shipRow(db, 'ship-sand', 'sandbox');
}

describe('galaxy epoch wipe', () => {
  let db: WipeDb;
  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(SCHEMA_SQL);
  });

  it('clears the sector tables, resets ships to the start sector and keeps accounts on an old-epoch DB', () => {
    seedOldWorld(db);
    const res = applyGalaxyEpochWipe(db, { epoch: EPOCH, startSectorKey: START, now: 42 });
    expect(res).not.toBeNull();
    expect(res!.fromEpoch).toBe(LEGACY_GALAXY_EPOCH);
    expect(res!.toEpoch).toBe(EPOCH);
    for (const t of GALAXY_WIPE_SECTOR_TABLES) {
      expect(count(db, t)).toBe(0);
      expect(res!.cleared[t]).toBe(1);
    }
    // Only the ship's own cargo hold survives.
    expect(res!.cleared['holds']).toBe(4);
    expect(db.prepare('SELECT holder_uid FROM holds').all()).toEqual([{ holder_uid: 'ship-1' }]);
    // Ships kept and parked at the start sector's origin, stopped and inactive.
    expect(res!.shipsReset).toBe(1);
    expect(db.prepare("SELECT last_sector_key, last_x, last_y, last_vx, last_vy, last_angle, is_active, active_room_id, health FROM player_ships WHERE ship_id = 'ship-1'").get())
      .toEqual({ last_sector_key: START, last_x: 0, last_y: 0, last_vx: 0, last_vy: 0, last_angle: 0, is_active: 0, active_room_id: null, health: 80 });
    // A sealed-sector ship stays sealed (the boot purge removes it).
    expect((db.prepare("SELECT last_sector_key FROM player_ships WHERE ship_id = 'ship-sand'").get() as { last_sector_key: string }).last_sector_key).toBe('sandbox');
    // Accounts, identity, wallets and player economy kept.
    for (const t of ['users', 'account_players', 'player_wallets', 'player_economy']) expect(count(db, t)).toBe(1);
    expect(readGalaxyEpoch(db)).toBe(EPOCH);
  });

  it('a second run at the same epoch is a no-op', () => {
    seedOldWorld(db);
    applyGalaxyEpochWipe(db, { epoch: EPOCH, startSectorKey: START });
    db.prepare("INSERT INTO game_snapshots (sector_id, snapshot, created_at) VALUES ('sol-prime', '{}', 2)").run();
    shipRow(db, 'ship-2', 'vega-reach');
    expect(applyGalaxyEpochWipe(db, { epoch: EPOCH, startSectorKey: START })).toBeNull();
    expect(count(db, 'game_snapshots')).toBe(1);
    expect((db.prepare("SELECT last_sector_key FROM player_ships WHERE ship_id = 'ship-2'").get() as { last_sector_key: string }).last_sector_key).toBe('vega-reach');
  });

  it('a fresh DB just records the epoch', () => {
    const res = applyGalaxyEpochWipe(db, { epoch: EPOCH, startSectorKey: START });
    expect(res!.shipsReset).toBe(0);
    expect(Object.values(res!.cleared).every((n) => n === 0)).toBe(true);
    expect(readGalaxyEpoch(db)).toBe(EPOCH);
  });

  it('the per-player flag also wipes ships, all holds, wallets and player economy', () => {
    seedOldWorld(db);
    const res = applyGalaxyEpochWipe(db, { epoch: EPOCH, startSectorKey: START, wipePlayerState: true });
    for (const t of ['player_ships', 'player_wallets', 'player_economy', 'holds']) expect(count(db, t)).toBe(0);
    expect(res!.shipsReset).toBe(0);
    expect(count(db, 'users')).toBe(1);
    expect(count(db, 'account_players')).toBe(1);
  });
});
