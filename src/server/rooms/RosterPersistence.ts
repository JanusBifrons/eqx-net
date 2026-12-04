/**
 * Persistence-side roster bridge for `SectorRoom`.
 *
 * Wraps the four `getPlayerShipStore()` calls the room makes — bind on
 * spawn, mark-linger on disconnect, mark-stored on eviction, delete on
 * destruction. Each method is sectorKey-gated (engineering rooms have
 * `sectorKey === null` and no roster).
 *
 * Extracted from SectorRoom (commit 21 partial). Pure adapter over
 * PlayerShipStore, plus the structure owner-name lookup (playerId→userId→
 * display name) and its per-owner cache (god-file split slice 36).
 */

import type { Logger } from 'pino';
import { getPlayerShipStore } from '../db/PersistenceWorker.js';
import { RosterFullError, PLAYER_SHIP_ACTIVE_LINGER_MS } from '../playerShips/PlayerShipStore.js';
import { getUser } from '../auth/AuthService.js';
import { serverLogEvent } from '../debug/ServerEventLog.js';
import { parseOwner } from '../../shared-types/relations.js';
import { factionDisplayName } from '../../shared-types/factions.js';
import { ALIEN_GATE_OWNER } from '../../core/galaxy/alienGates.js';
import { pickResumableRow, rosterRowFitsRoom } from './rosterSealing.js';

export interface RosterPose {
  x: number; y: number; vx: number; vy: number; angle: number; angvel: number;
  health: number; lastFireClientTick: number;
}

export interface RosterPersistenceDeps {
  /** Galaxy sector key (null → engineering room, all roster ops are no-ops). */
  sectorKey: () => string | null;
  /** Colyseus roomId — recorded on roster rows so the persistence
   *  worker can correlate to the room that owns the ship. */
  roomId: () => string;
  logger: Logger;
  /** Online playerId → userId (the room's live map; read-only here). */
  playerToUser: ReadonlyMap<string, string | null>;
}

export class RosterPersistence {
  constructor(private readonly deps: RosterPersistenceDeps) {}

  /**
   * Pick or create the player's roster row for spawn. Returns the
   * bound shipInstanceId, or '' when:
   *  - engineering room (sectorKey null),
   *  - roster-full on fresh-create attempt (logged warn).
   */
  bind(
    playerId: string,
    userId: string | null,
    kind: string,
    pose: RosterPose,
    /** When set, bind this specific roster row rather than picking the
     *  most-recent. Caller is responsible for verifying ownership; here
     *  we only mark-active. Falls back to the most-recent path on miss. */
    preferredShipId: string = '',
    /** Phase 3 — when true, skip the most-recent-row fallback and
     *  always create a fresh roster entry. Used by the galaxy-map
     *  sector-click → kind-picker flow so clicking a sector spawns a
     *  *new* ship rather than silently resuming the player's last
     *  ride. Subject to ROSTER_SOFT_GUARD; on RosterFullError the ship still
     *  spawns but without a roster row (logged warning). */
    forceFreshCreate: boolean = false,
  ): string {
    const d = this.deps;
    const sectorKey = d.sectorKey();
    if (sectorKey === null) return '';
    const store = getPlayerShipStore();
    const roomId = d.roomId();
    // Sandbox sealing (rosterSealing.ts): a sealed room binds only its own
    // rows, a real room never a sealed one, by id or by reuse-recent.
    const preferred = preferredShipId !== '' ? store.get(preferredShipId) : null;
    if (preferred !== null && rosterRowFitsRoom(preferred.lastSectorKey, sectorKey)) {
      const next = store.markActive(preferredShipId, roomId, pose);
      if (next !== null) {
        d.logger.info({ playerId, shipId: next.shipId, path: 'preferred' }, 'roster bind');
        return next.shipId;
      }
      // Fell through — caller's preferred id didn't exist. Continue
      // with the legacy most-recent path so the player still spawns
      // into something rather than getting a roster-less ship.
    }
    const chosen = forceFreshCreate ? null : pickResumableRow(store.listByPlayer(playerId), sectorKey);
    if (chosen !== null) {
      const next = store.markActive(chosen.shipId, roomId, pose);
      d.logger.info({ playerId, shipId: next?.shipId, path: 'reuse-recent' }, 'roster bind');
      return next?.shipId ?? '';
    }
    try {
      const rec = store.create({
        playerId,
        userId,
        kind,
        sectorKey,
        x: pose.x,
        y: pose.y,
        health: pose.health,
      });
      store.markActive(rec.shipId, roomId, pose);
      d.logger.info({ playerId, shipId: rec.shipId, path: 'fresh-create', forceFresh: forceFreshCreate }, 'roster bind');
      return rec.shipId;
    } catch (err) {
      if (err instanceof RosterFullError) {
        d.logger.warn({ playerId }, 'Roster full — ship spawned without a roster row');
      } else {
        d.logger.warn({ err, playerId }, 'Failed to create roster row');
      }
      return '';
    }
  }

  /** Linger: pose freeze at disconnect, expiresAt = now + 15 min. The roster
   *  `expiresAt` is unenforced (no prune sweep), so post-WS-B this is the only
   *  "linger window" — effectively forever (R2.26), until combat / respawn-evict
   *  / abandon → scrap. The value is kept for symmetry / a future prune. */
  markLinger(shipInstanceId: string, pose: RosterPose): void {
    const d = this.deps;
    if (d.sectorKey() === null || shipInstanceId === '') return;
    const store = getPlayerShipStore();
    if (store.get(shipInstanceId) === null) return;
    store.markActive(shipInstanceId, d.roomId(), pose, Date.now() + PLAYER_SHIP_ACTIVE_LINGER_MS);
  }

  /** Mirror an eviction — `is_active=true` → `is_active=false` with
   *  frozen pose. The row stays in the table (forever, modulo the
   *  ROSTER_SOFT_GUARD) so the player can pick it on a future visit. */
  markStored(shipInstanceId: string, pose: RosterPose): void {
    const d = this.deps;
    const sectorKey = d.sectorKey();
    if (sectorKey === null || shipInstanceId === '') return;
    const store = getPlayerShipStore();
    if (store.get(shipInstanceId) === null) return;
    store.markStored(shipInstanceId, { ...pose, sectorKey });
  }

  /** Destruction — drop the row. The abandon→scrap flow handles the
   *  "shatter the hull into scrap" semantics separately. */
  delete(shipInstanceId: string): void {
    const d = this.deps;
    if (d.sectorKey() === null || shipInstanceId === '') return;
    getPlayerShipStore().delete(shipInstanceId);
  }

  /** playerId → resolved owner display name (or null = orphan). Cached: structure
   *  owners are static, so we resolve + log-orphan-once per owner, not every pulse. */
  private readonly _ownerNameCache = new Map<string, string | null>();

  /** Resolve a structure owner's DISPLAY NAME (DB-backed). Online via
   *  `playerToUser`, offline via the persistent roster (playerId→userId→user).
   *  Every owner SHOULD map to a DB user; a null result is an ORPHANED structure
   *  (owner gone / never a real user) — logged ONCE per owner as an issue. */
  resolveOwnerName(owner: string): string | null {
    const cached = this._ownerNameCache.get(owner);
    if (cached !== undefined) return cached;
    const name = ownerDisplayName(owner, this.deps.playerToUser.get(owner) ?? undefined);
    this._ownerNameCache.set(owner, name);
    if (name === null) {
      serverLogEvent('structure_owner_unresolved', { owner, sectorKey: this.deps.sectorKey() ?? '' });
      this.deps.logger.warn(
        { owner, sectorKey: this.deps.sectorKey() },
        'structure owner does not map to a DB user — orphaned structure',
      );
    }
    return name;
  }
}

/**
 * A structure owner's DISPLAY NAME, uncached and silent (`RosterPersistence.resolveOwnerName`
 * caches it and logs an orphan once; the galaxy feed's broadcasting-base marker,
 * sensors S9b, reads it through the director's `ownerName` hook). An NPC base
 * is named for its side, an ownerless one "Unowned base", a player through
 * `liveUserId` (online) or the persistent roster; null when none resolves.
 */
export function ownerDisplayName(owner: string, liveUserId?: string): string | null {
  // B2 — an NPC base is named for its side (never a raw id; client rule).
  const party = parseOwner(owner);
  // Capture plan 4E — a base that lost its Capital has no owner to name
  // (not an orphaned structure: no warning).
  if (party.kind === 'none') return 'Unowned base';
  if (party.kind === 'npc') {
    // v4 A — the alien gates belong to the Ancients, not a base.
    return owner === ALIEN_GATE_OWNER
      ? (factionDisplayName(party.faction) ?? 'The Ancients')
      : `${factionDisplayName(party.faction) ?? 'NPC'} base`;
  }
  const userId = liveUserId ?? getPlayerShipStore().listByPlayer(owner)[0]?.userId ?? null;
  const user = userId ? getUser(userId) : null;
  return user ? (user.displayName ?? user.email ?? null) : null;
}
