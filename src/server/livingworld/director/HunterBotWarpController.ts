/**
 * Inter-sector hop = depart-then-(travel)-then-arrive + transit-outcome routing.
 *
 * The cross-room hop is SPLIT into two halves so a bot spends a real
 * `hopTravelMs` flight time "between sectors" (the drone-warp-in design's
 * emergent travel: farther = longer, hop-by-hop):
 *
 *   - `depart(rec, from, to)` — runs at spool-end (the controller's `commit`).
 *     Pre-checks the destination free slot, despawns the bot from the SOURCE
 *     (stashing its carry: kind/health), then starts a per-bot arrival timer of
 *     `hopTravelMs`. Returns `true` iff the bot actually left the source.
 *   - `arrive(rec, from, to, carry)` — runs when that timer fires. Re-checks
 *     the destination slot (it can be lost during flight) and spawns the bot at
 *     the dest edge; self-heals via `scheduleRespawn` on a slot race, else
 *     `markActive`.
 *
 * Between depart and arrive the bot is in NO room — fully despawned — so the
 * flight window is invulnerable BY CONSTRUCTION (no live entity to shoot, no
 * `ENTITY_DESTROYED` to race). `markActive` fires ONLY at arrive, so the record
 * stays `in-transit` across the whole flight. `onTransitOutcome` routes the
 * controller's spool result: `'arrived'` means "departed OK" (the arrival timer
 * owns the rest), `'failed'` means the bot never left (stay put), `'destroyed'`
 * means it was killed during the vulnerable spool (respawn).
 */

import { serverLogEvent } from '../../debug/ServerEventLog.js';
import { auditEvent } from '../../audit/GameplayAuditLog.js';
import { isNeighbour } from '../../../core/galaxy/galaxy.js';
import { sectorEdgePose, squadEdgePose, type Rng } from '../population.js';
import type { LivingWorldRoom } from '../LivingWorldRoom.js';
import type { BotCarry } from '../botTypes.js';
import type { HunterBotPool, BotRecord } from './HunterBotPool.js';
import { gameSetTimeout, gameClearTimer, type GameTimer } from '../../time/gameTime.js';

/** What a hop reads of each end. Cold sectors C10c: an unloaded sector's
 *  stand-in (`ColdSectorRoom`) answers these too, so a hop into one lands as a
 *  parked ship and a hop out of one leaves from the park; no rebuild. */
export type HopRoom = Pick<LivingWorldRoom, 'eventBus' | 'hasFreeSlot' | 'spawnLivingWorldBot' | 'despawnLivingWorldBot'>;

export interface HunterBotWarpControllerOptions {
  rooms: ReadonlyMap<string, HopRoom>;
  pool: HunterBotPool;
  rng: Rng;
  respawnDelayMs: number;
  /** Invulnerable inter-sector flight time (ms). 0 ⇒ effectively instant
   *  arrival (deferred one macrotask). */
  hopTravelMs: number;
  /** Resolve a bot's squad key so its whole squad ARRIVES clustered at one edge
   *  anchor (a herd that hops together), via `squadEdgePose`. Absent ⇒ fall back
   *  to the per-bot random `sectorEdgePose` (back-compat for tests). */
  squadKeyOf?: (botId: string) => string;
  /** WS-E #15 — resolve the optional inline-hostility spec for a bot ARRIVING in
   *  `sectorKey` (set when its squad is attacking the faction whose base lives
   *  there). Threaded into `spawnLivingWorldBot` so an arriving member is marked
   *  hostile in the same step as spawn. Absent ⇒ never marks inline (back-compat). */
  hostileSpecFor?: (
    botId: string,
    sectorKey: string,
  ) => { hostileToFaction?: { playerId: string; structureIds: readonly string[] } };
  /** WS-E #13/#19 — resolve the ARRIVAL pose for a hopping member. Returns the
   *  CARRY-derived (clamped) pose for a WAVE hop (so attackers arrive spread out
   *  near where they left, not stacked at one edge anchor) or `null` to fall back
   *  to the EDGE spawn (roam hops + back-compat — roamers must enter from the
   *  edge, never pop in on top of a player at the centre, the 2026-06-19 fix).
   *  Absent ⇒ always edge spawn (back-compat for tests). */
  arrivalPoseFor?: (
    botId: string,
    to: string,
    carry: BotCarry,
  ) => { x: number; y: number; vx: number; vy: number } | null;
}

export class HunterBotWarpController {
  private readonly rooms: ReadonlyMap<string, HopRoom>;
  private readonly pool: HunterBotPool;
  private readonly rng: Rng;
  private readonly respawnDelayMs: number;
  private readonly hopTravelMs: number;
  private readonly squadKeyOf?: (botId: string) => string;
  private readonly hostileSpecFor?: (
    botId: string,
    sectorKey: string,
  ) => { hostileToFaction?: { playerId: string; structureIds: readonly string[] } };
  private readonly arrivalPoseFor?: (
    botId: string,
    to: string,
    carry: BotCarry,
  ) => { x: number; y: number; vx: number; vy: number } | null;
  /** botId → pending arrival timer (the in-flight window). Cleared on
   *  `disposePending` (director stop) so no timer fires into a torn-down room. */
  private readonly pending = new Map<string, GameTimer>();

  constructor(opts: HunterBotWarpControllerOptions) {
    this.rooms = opts.rooms;
    this.pool = opts.pool;
    this.rng = opts.rng;
    this.respawnDelayMs = opts.respawnDelayMs;
    this.hopTravelMs = opts.hopTravelMs;
    this.squadKeyOf = opts.squadKeyOf;
    this.hostileSpecFor = opts.hostileSpecFor;
    this.arrivalPoseFor = opts.arrivalPoseFor;
  }

  /** Spool-end half of the hop: pre-check the dest slot, despawn the bot from
   *  the source, then arm the `hopTravelMs` arrival timer. Returns `true` iff
   *  the bot left the source (⇒ the controller reports `'arrived'`, i.e.
   *  "departed OK"); `false` ⇒ it stays put for the director to retry. */
  depart(rec: BotRecord, from: string, to: string): boolean {
    const src = this.rooms.get(from);
    const dest = this.rooms.get(to);
    if (!src || !dest) return false;
    if (!dest.hasFreeSlot()) return false; // bot stays put; director retries
    const carry = src.despawnLivingWorldBot(rec.botId);
    if (!carry) return false; // already gone (killed/shed mid-spool) — handler owns it
    serverLogEvent('bot_transit_depart', { botId: rec.botId, from, to });
    const timer = gameSetTimeout(() => {
      this.pending.delete(rec.botId);
      this.arrive(rec, from, to, carry);
    }, this.hopTravelMs);
    this.pending.set(rec.botId, timer);
    return true;
  }

  /** Arrival half of the hop (fires `hopTravelMs` after `depart`). The bot is
   *  currently in no room; spawn it at the destination edge. A lifecycle event
   *  could have taken ownership while in flight (guarded), and the dest slot can
   *  be lost during flight (self-heal). */
  private arrive(rec: BotRecord, from: string, to: string, carry: BotCarry): void {
    // A kill/shed signal can only land on a record that is in a room, and the
    // bot has been despawned for the whole flight — but guard defensively so a
    // late lifecycle transition is never clobbered back to active.
    if (rec.state !== 'in-transit') return;
    const dest = this.rooms.get(to);
    if (!dest || !dest.hasFreeSlot()) {
      // Dest gone / slot lost during flight — self-heal: re-enter from
      // no-origin so the population converges back to N.
      rec.kind = carry.kind;
      this.pool.scheduleRespawn(rec, this.respawnDelayMs);
      return;
    }
    // Arrival pose. WS-E #13/#19: a WAVE hop carries the bot's pre-despawn world
    // pose (clamped) so attackers arrive SPREAD near where they left, instead of
    // all stacking at one clustered edge anchor (the "all attacking drones appear
    // in exactly the same place" report). A ROAM hop (or no resolver) falls back
    // to the EDGE spawn — drones enter from outside the sector and fly in, never
    // popping in on top of a player at the centre (the 2026-06-19 invariant). The
    // edge fallback still clusters squadmates via the shared squad anchor.
    const carryPose = this.arrivalPoseFor?.(rec.botId, to, carry) ?? null;
    let px: number, py: number, pvx: number, pvy: number;
    if (carryPose) {
      px = carryPose.x;
      py = carryPose.y;
      pvx = carryPose.vx;
      pvy = carryPose.vy;
    } else {
      const squadKey = this.squadKeyOf?.(rec.botId);
      const pose = squadKey ? squadEdgePose(squadKey, to, rec.botId) : sectorEdgePose(this.rng, to);
      px = pose.x;
      py = pose.y;
      pvx = pose.vx;
      pvy = pose.vy;
    }
    const ok = dest.spawnLivingWorldBot({
      botId: rec.botId,
      kind: carry.kind,
      x: px,
      y: py,
      vx: pvx,
      vy: pvy,
      health: carry.health,
      // WS-E #15 — if this arrival lands in the squad's TARGET (base) sector,
      // mark hostility INLINE so the just-spawned record is hostile in the same
      // step, instead of neutral until the next ~1.5 s control-tick pulse.
      ...(this.hostileSpecFor?.(rec.botId, to) ?? {}),
    });
    if (!ok) {
      rec.kind = carry.kind;
      this.pool.scheduleRespawn(rec, this.respawnDelayMs);
      return;
    }
    rec.kind = carry.kind;
    this.pool.markActive(rec, to);
    serverLogEvent('bot_transit_commit', { botId: rec.botId, from, to });
    // #18 — DURABLE sector-change record (the RAM-ring `bot_transit_commit`
    // above dies on restart). `adjacent` flags an illegal (non-neighbour) hop —
    // hunters traverse the graph hop-by-hop so this is always true in practice;
    // a false here is the watchdog for the "ship jumped between non-connecting
    // sectors" report.
    auditEvent({
      event: 'sector_change',
      entityKind: 'drone',
      id: rec.botId,
      sector: to,
      from,
      to,
      adjacent: isNeighbour(from, to),
    });
  }

  /** Route the controller's spool outcome. `'arrived'` ⇒ the bot departed OK
   *  and the arrival timer (started in `depart`) owns the spawn/self-heal — so
   *  this is a no-op for that case (the record stays `in-transit` until arrive).
   *  `'failed'`/`'destroyed'` are handled here as before. */
  onTransitOutcome(
    rec: BotRecord,
    from: string,
    _to: string,
    res: 'arrived' | 'failed' | 'destroyed',
  ): void {
    // A lifecycle event (kill / shed / emergency respawn) may have taken
    // ownership while the controller settled — guard so we never clobber a
    // 'respawning' record back to 'active'.
    if (rec.state !== 'in-transit') return;
    if (res === 'arrived') {
      // Departed; the in-flight arrival timer completes the hop. Nothing here.
      return;
    }
    if (res === 'failed') {
      // never left the source
      this.pool.markActive(rec, from);
      serverLogEvent('bot_transit_cancel', { botId: rec.botId, from, result: 'failed' });
    } else {
      // 'destroyed' but the ENTITY_DESTROYED handler hasn't run yet
      // (subscription-order race) — own the transition here; the handler
      // is idempotent when it follows.
      this.pool.scheduleRespawn(rec, this.respawnDelayMs);
    }
  }

  /** Clear all in-flight arrival timers (director stop / teardown). Idempotent.
   *  The bots stay despawned (mid-flight) — the director is tearing down. */
  disposePending(): void {
    for (const t of this.pending.values()) gameClearTimer(t);
    this.pending.clear();
  }
}
