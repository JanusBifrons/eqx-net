/**
 * Persistence surface (Phase 7). The core zone declares this contract; the
 * server zone supplies the concretion. Two priority lanes:
 *   - CRITICAL: durable, ordered, drained on graceful shutdown.
 *   - VOLATILE: telemetry, may be dropped under memory pressure.
 *
 * `enqueueCriticalAwaitable` exists for the rare caller that must observe the
 * row landing before responding (auth `register` returning a userId). It
 * lands after every op enqueued before it (a sector's dispose save waits on
 * this: cold sectors C6).
 *
 * Pure types only — no runtime imports — so `src/core` keeps the boundary
 * invariant against `node:sqlite` and any persistence concretion.
 */
export type PersistOp =
  | { type: 'KILL'; killerUserId: string | null; victimUserId: string | null; weapon: string; sectorId: string; ts: number }
  | { type: 'GAME_JOIN'; userId: string | null; playId: string; sectorId: string; ts: number }
  | { type: 'GAME_LEAVE'; playId: string; ts: number }
  | { type: 'LOGIN_EVENT'; email: string; userId: string | null; success: boolean; provider: 'local' | 'google'; ip: string | null; ts: number }
  | { type: 'SNAPSHOT'; sectorId: string; payloadJson: string; ts: number }
  | { type: 'USER_REGISTER'; userId: string; email: string; passwordHash: string | null; displayName: string | null; ts: number }
  | { type: 'USER_PROVIDER'; providerRowId: string; userId: string; provider: 'local' | 'google' | 'e2e'; providerId: string; ignoreConflict?: boolean }
  | { type: 'USER_UPDATE_DISPLAY_NAME'; userId: string; displayName: string; ts: number }
  | { type: 'TELEMETRY_SHED'; entityId: string; sectorId: string; ts: number }
  | { type: 'TELEMETRY_SLEEP'; entityId: string; sleeping: boolean; sectorId: string; ts: number }
  // Phase 2 multi-ship roster. Hot path is the in-memory `PlayerShipStore`;
  // every mutation also enqueues here so a server crash doesn't lose the
  // roster. `PLAYER_SHIP_PUT` is an UPSERT keyed on `shipId` — fields cover
  // the full `player_ships` row so the worker doesn't need to read-modify.
  | {
      type: 'PLAYER_SHIP_PUT';
      shipId: string;
      playerId: string;
      userId: string | null;
      kind: string;
      kindVersion: number;
      health: number;
      lastSectorKey: string;
      lastX: number;
      lastY: number;
      lastVx: number;
      lastVy: number;
      lastAngle: number;
      lastAngvel: number;
      lastFireClientTick: number;
      isActive: boolean;
      activeRoomId: string | null;
      expiresAt: number;
      // Phase 4 (Leveling & XP, WS-0). Per-ship-instance progression — a
      // veteran hull is genuinely stronger; switching ships switches your
      // progression. Defaults (level 1 / xp 0 / `{}` / `[]`) make existing
      // rows hydrate cleanly. `statAllocJson` is the spent stat-point map
      // (e.g. `{ "hull": 2, "damage": 1 }`); `mountsJson` is the activated
      // latent-slot loadout (`[{ slotId, weaponId }]`). Both are stored as
      // JSON text — the worker writes the strings verbatim.
      level: number;
      xp: number;
      statAllocJson: string;
      mountsJson: string;
      /** Economy v2 — an unpacked hull's quality (absent ⇒ 0). */
      hullQuality?: number;
      /** Cargo pods 14c — auto-unload at the owner's storage (absent ⇒ on). */
      autoUnload?: boolean;
      ts: number;
    }
  | { type: 'PLAYER_SHIP_DELETE'; shipId: string; ts: number }
  // Director-state persistence (Phase 5). The process-global LivingWorldDirector
  // shadows its abstract squad continuity (per-squad {sectorKey,target,state} +
  // wave bookkeeping) here so a server restart resumes the living world where it
  // left off instead of re-seeding from scratch. Single UPSERT row (id=1).
  // `payloadJson` is JSON.stringify'd DirectorStatePayload. Boot hydration reads
  // via the read-only main-thread connection, never through the worker.
  | { type: 'DIRECTOR_STATE_PUT'; payloadJson: string; ts: number }
  // Living World P1b — a non-drone allegiance director's state (robots).
  | { type: 'ALLEGIANCE_DIRECTOR_STATE_PUT'; allegiance: string; payloadJson: string; ts: number }
  // Living World P2 — economy (absolute upserts; memory is the authority).
  | { type: 'ECON_PLAYER_PUT'; playerId: string; payloadJson: string; ts: number }
  | { type: 'TRADE_DEAL_PUT'; dealId: string; ownerId: string; payloadJson: string; ts: number }
  | { type: 'TRADE_DEAL_DELETE'; dealId: string; ts: number }
  | { type: 'ECON_STATE_PUT'; key: string; payloadJson: string; ts: number }
  // Economy v2 W1 — a player's virtual wallet (absolute balance; memory is the authority).
  | { type: 'WALLET_PUT'; playerId: string; balance: number; ts: number }
  // PR 3a — account-bound player identity. One canonical playerId per account
  // (`account_players`, UPSERT on user_id) + historical per-browser ids folded
  // into it (`player_aliases`, keyed on the alias id). Boot hydration reads via
  // the read-only main-thread connection, never through the worker.
  | { type: 'ACCOUNT_PLAYER_PUT'; userId: string; playerId: string; ts: number }
  | { type: 'PLAYER_ALIAS_PUT'; aliasPlayerId: string; canonicalPlayerId: string; userId: string; ts: number }
  // Web Push subscriptions (PWA notifications). `PUT` is an UPSERT keyed on the
  // unique `endpoint`; `DELETE` prunes an endpoint the push service reported as
  // gone (HTTP 404/410). The hot path is a per-user read via the read-only
  // main-thread connection; only mutations go through the worker writer.
  | { type: 'PUSH_SUBSCRIPTION_PUT'; subscriptionId: string; userId: string; endpoint: string; p256dh: string; auth: string; ts: number }
  | { type: 'PUSH_SUBSCRIPTION_DELETE'; endpoint: string; ts: number }
  // Living World P1a (plan peppy-jumping-pinwheel) — the unified hold table.
  // ABSOLUTE-state upsert (never a delta) so replays are idempotent.
  | {
      type: 'HOLD_PUT';
      holderUid: string;
      holderType: 'ship' | 'pod' | 'derelict' | 'structure' | 'hauler' | 'bounty' | 'fitted';
      ownerId: string | null;
      sectorKey: string | null;
      x: number | null;
      y: number | null;
      payloadJson: string;
      expiresAt: number | null;
      /** A pod's look (size class + glow tier); null for other holders. */
      look?: number | null;
      ts: number;
    }
  | { type: 'HOLD_DELETE'; holderUid: string; ts: number }
  // Macro terrain C4 — a cut field's change record, one row per touched rock
  // (`terrain_records`, UPSERT on (sectorKey, rockKey)). `pool`: ore left in a
  // mined rock (null when none recorded); `consumed`: broken up, never cut whole
  // again; `pose`: where a moved rock was left (C2 deep sleep; null: its cut
  // pose). `layoutVersion` is the FIELD_LAYOUT_VERSION the rock key was cut under.
  // `lineage`: a battle wreck's lineage record (JSON text) on a lineage row
  // (rockKey = -serial); absent/null on rock rows and on the reserved serial
  // row (rockKey 0, next serial in `pool`). See server/db/terrainSql.ts.
  | { type: 'TERRAIN_RECORD_PUT'; sectorKey: string; rockKey: number; layoutVersion: number; pool: number | null; consumed: boolean; pose: { x: number; y: number; angle: number } | null; lineage?: string | null; ts: number }
  // Wreck fields — removes one `terrain_records` row (a cleared battle wreck's
  // lineage row). Idempotent: deleting a missing row is a no-op.
  | { type: 'TERRAIN_RECORD_DELETE'; sectorKey: string; rockKey: number; ts: number }
  // Hostile-review A5 — an ATOMIC group. Enqueued as ONE op so the write-ahead
  // buffer can never split it across two flushes; applied inside a SAVEPOINT so
  // a failing group rolls back alone (other ops in the batch still commit).
  // Every value transfer (pickup, deposit, spill, escrow) is one GROUP.
  | { type: 'GROUP'; ops: PersistOp[] };

export type PersistOpType = PersistOp['type'];

export interface IPersistenceSink {
  enqueueCritical(op: PersistOp): void;
  enqueueVolatile(op: PersistOp): void;
  enqueueCriticalAwaitable(op: PersistOp): Promise<{ rowId?: number }>;
  shutdown(opts: { timeoutMs: number }): Promise<{ drained: number }>;
}
