/**
 * Galaxy epoch wipe: an old-epoch DB loses its world and every player's
 * ships, cargo, credits and economy once, keeps accounts and identity, and a
 * second run is a no-op; a fresh DB just records the epoch.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import { SCHEMA_SQL } from './schema.js';
import {
  applyGalaxyEpochWipe,
  readGalaxyEpoch,
  GALAXY_WIPE_TABLES,
  LEGACY_GALAXY_EPOCH,
  type WipeDb,
} from './galaxyEpochWipe.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (f: string) => WipeDb };

const EPOCH = 2;
const KEPT_TABLES = ['users', 'auth_providers', 'account_players', 'player_aliases', 'push_subscriptions', 'login_events', 'game_sessions', 'player_kills'];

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
  db.prepare("INSERT INTO auth_providers (id, user_id, provider, provider_id) VALUES ('ap1', 'u1', 'google', 'g1')").run();
  db.prepare("INSERT INTO account_players (user_id, player_id, created_at, updated_at) VALUES ('u1', 'p1', 1, 1)").run();
  db.prepare("INSERT INTO player_aliases (alias_player_id, canonical_player_id, user_id, created_at) VALUES ('old-p', 'p1', 'u1', 1)").run();
  db.prepare("INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at, updated_at) VALUES ('ps1', 'u1', 'https://e', 'k', 'a', 1, 1)").run();
  db.prepare("INSERT INTO login_events (email, user_id, success, provider, ip, created_at) VALUES ('a@b.c', 'u1', 1, 'google', '::1', 1)").run();
  db.prepare("INSERT INTO game_sessions (user_id, play_id, sector_id, joined_at) VALUES ('u1', 'play1', 'vega-reach', 1)").run();
  db.prepare("INSERT INTO player_kills (killer_user_id, victim_user_id, weapon, sector_id, created_at) VALUES ('u1', NULL, 'laser', 'vega-reach', 1)").run();
  db.prepare("INSERT INTO game_snapshots (sector_id, snapshot, created_at) VALUES ('vega-reach', '{}', 1)").run();
  db.prepare("INSERT INTO terrain_records (sector_key, rock_key, layout_version, pool, consumed, updated_at) VALUES ('vega-reach', 5, 1, 10, 0, 1)").run();
  db.prepare("INSERT INTO limbo (player_id, user_id, sector_key, payload_json, expires_at, created_at, updated_at) VALUES ('p1', 'u1', 'vega-reach', '{}', 9, 1, 1)").run();
  db.prepare("INSERT INTO director_state (id, payload_json, created_at, updated_at) VALUES (1, '{}', 1, 1)").run();
  db.prepare("INSERT INTO allegiance_director_state (allegiance, payload_json, created_at, updated_at) VALUES ('robot', '{}', 1, 1)").run();
  db.prepare("INSERT INTO economy_state (key, payload_json, updated_at) VALUES ('market', '{}', 1)").run();
  db.prepare("INSERT INTO trade_deals (deal_id, owner_id, payload_json, updated_at) VALUES ('d1', 'p1', '{}', 1)").run();
  db.prepare("INSERT INTO player_wallets (player_id, balance, updated_at) VALUES ('p1', 500, 1)").run();
  db.prepare("INSERT INTO player_economy (player_id, payload_json, updated_at) VALUES ('p1', '{}', 1)").run();
  db.prepare("INSERT INTO holds (holder_uid, holder_type, owner_id, sector_key, payload_json, updated_at) VALUES ('ship-1', 'ship', 'p1', 'vega-reach', '{}', 1)").run();
  shipRow(db, 'ship-1', 'vega-reach');
}

describe('galaxy epoch wipe', () => {
  let db: WipeDb;
  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(SCHEMA_SQL);
  });

  it('clears the world and player progress (ships, cargo, credits) but keeps accounts and identity on an old-epoch DB', () => {
    seedOldWorld(db);
    const res = applyGalaxyEpochWipe(db, { epoch: EPOCH, now: 42 });
    expect(res).not.toBeNull();
    expect(res!.fromEpoch).toBe(LEGACY_GALAXY_EPOCH);
    expect(res!.toEpoch).toBe(EPOCH);
    for (const t of GALAXY_WIPE_TABLES) {
      expect(count(db, t)).toBe(0);
      expect(res!.cleared[t]).toBe(1);
    }
    for (const t of KEPT_TABLES) expect(count(db, t)).toBe(1);
    expect(readGalaxyEpoch(db)).toBe(EPOCH);
  });

  it('a second run at the same epoch is a no-op', () => {
    seedOldWorld(db);
    applyGalaxyEpochWipe(db, { epoch: EPOCH });
    db.prepare("INSERT INTO game_snapshots (sector_id, snapshot, created_at) VALUES ('sol-prime', '{}', 2)").run();
    shipRow(db, 'ship-2', 'sol-prime');
    expect(applyGalaxyEpochWipe(db, { epoch: EPOCH })).toBeNull();
    expect(count(db, 'game_snapshots')).toBe(1);
    expect(count(db, 'player_ships')).toBe(1);
  });

  it('a fresh DB just records the epoch', () => {
    const res = applyGalaxyEpochWipe(db, { epoch: EPOCH });
    expect(Object.values(res!.cleared).every((n) => n === 0)).toBe(true);
    expect(readGalaxyEpoch(db)).toBe(EPOCH);
  });
});
