/**
 * Which sectors need full attention right now (empty-sectors plan, S2).
 *
 * Built ONLY from trackers the game already has; this module adds no signal
 * of its own:
 * - presence: `room.playerCount()` (the `sectorLiveCounts` "who counts as
 *   present" filter: active, alive, non-lingering);
 * - recent presence: the `playerStickyMs` occupancy hysteresis, moved here
 *   from the retired `HunterBotDistribution` (same window, no new knob), so a
 *   mobile reconnect flap never puts a sector to sleep;
 * - arrivals: the player transits in every director's `IncomingRegistry`
 *   (registered until the arrival's join handshake, so the seat-reservation
 *   window is covered).
 *
 * Only a player keeps a sector awake (owner, 2026-11-29; cold sectors C10d):
 * an AI hop lands on the cold stand-in as a parked ship (C10c), and an AI
 * fight with no player present goes to the dice (`settleColdFights`).
 *
 * Named "attention", not "idle": `rooms/sectorIdleEvaluator` already owns
 * "idle" (snapshot suppression). S2 only LOGS the answer; S3 acts on it
 * behind a flag. Runs on the director's ~1.5 s control tick, never the 60 Hz
 * loop; allocation-free after the first tick per sector.
 */
import type { LivingWorldRoom } from './LivingWorldRoom.js';

/** Why a sector is awake, strongest first; null = nothing needs it. */
export type AttentionReason = 'players' | 'recent-players' | 'inbound';

export interface SectorAttentionDeps {
  rooms: ReadonlyMap<string, Pick<LivingWorldRoom, 'playerCount'>>;
  /** Visit the destination of every inbound player transit, for each director. */
  forEachInboundSector: (visit: (destSectorKey: string) => void) => void;
  /** The occupancy hysteresis window (`LivingWorldOptions.playerStickyMs`). */
  playerStickyMs: number;
  /** A sector changed state (discrete; full-fidelity log). */
  onChange?: (change: AttentionChange) => void;
}

export interface AttentionChange {
  sectorKey: string;
  awake: boolean;
  reason: AttentionReason | null;
  awakeCount: number;
  total: number;
}

export class SectorAttention {
  /** sectorKey → the last time a present player was seen there (the
   *  `playerStickyMs` map, formerly `HunterBotDistribution.sectorPlayerSeenAtMs`).
   *  Bounded by the fixed sector set. */
  private readonly playerSeenAtMs = new Map<string, number>();
  private readonly reasons = new Map<string, AttentionReason | null>();
  /** Each sector's answer at the previous tick (for change reports). */
  private readonly prev = new Map<string, AttentionReason | null>();
  /** Scratch: sectors with an inbound entry this tick (cleared each tick). */
  private readonly inbound = new Set<string>();
  private readonly markInbound = (k: string): void => { this.inbound.add(k); };

  constructor(private readonly deps: SectorAttentionDeps) {}

  /** Recompute every sector; report the ones that changed. */
  tick(nowMs: number): void {
    this.inbound.clear();
    this.deps.forEachInboundSector(this.markInbound);
    let awakeCount = 0;
    for (const [key, room] of this.deps.rooms) {
      const r = this.reasonFor(key, room, nowMs);
      if (r !== null) awakeCount++;
      this.reasons.set(key, r);
    }
    // Second pass so each change carries the tick's final awake count.
    const onChange = this.deps.onChange;
    if (!onChange) { this.commit(); return; }
    for (const [key, r] of this.reasons) {
      const prev = this.prev.get(key);
      if (prev !== undefined && (prev === null) === (r === null)) continue;
      if (prev === undefined && r !== null) continue; // boot: awake is the default, only report sleepers
      onChange({ sectorKey: key, awake: r !== null, reason: r, awakeCount, total: this.reasons.size });
    }
    this.commit();
  }

  /** Why `sectorKey` is awake as of the last tick; null = it could sleep. */
  reasonOf(sectorKey: string): AttentionReason | null {
    const r = this.reasons.get(sectorKey);
    return r === undefined ? 'players' : r; // unknown ⇒ never sleep
  }

  isAwake(sectorKey: string): boolean {
    return this.reasonOf(sectorKey) !== null;
  }

  private commit(): void {
    for (const [k, r] of this.reasons) this.prev.set(k, r);
  }

  private reasonFor(
    key: string,
    room: Pick<LivingWorldRoom, 'playerCount'>,
    nowMs: number,
  ): AttentionReason | null {
    if (room.playerCount() > 0) {
      this.playerSeenAtMs.set(key, nowMs);
      return 'players';
    }
    const seen = this.playerSeenAtMs.get(key);
    if (seen !== undefined && nowMs - seen < this.deps.playerStickyMs) return 'recent-players';
    return this.inbound.has(key) ? 'inbound' : null;
  }
}
