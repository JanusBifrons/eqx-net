/**
 * One target lock's state machine (exp/fire-control P1). Pure, alloc-free —
 * the caller owns the `LockEntry` objects and reuses them. Shared by server
 * (authority) and client (prediction), #15.
 *
 *   failsafe ──finish──▶ (COMMIT: a hostile act) ──▶ acquiring ──▶ locked
 *       │                                               │            │
 *       └── cancel = harmless                           └── out of reach for
 *                                                           `lostGrace` ──▶ dropped
 *
 * `failsafe` only runs for targets that are NOT already hostile (neutral or
 * allied); a hostile target starts in `acquiring`. A NEUTRAL TERRAIN target
 * (asteroid, scrap / loot pod, wreck piece) also starts in `acquiring`:
 * locking terrain is never a hostile act, so it has no failsafe to commit.
 */

import { SWARM_KIND_ASTEROID, SWARM_KIND_DRONE, SWARM_KIND_SCRAP, SWARM_KIND_STRUCTURE, SWARM_KIND_WRECK } from '../../shared-types/swarmWireFormat.js';

/**
 * Lock eligibility of a swarm entity kind — the ONE predicate the server
 * (`FireControlLocks.resolveLockTarget`), the client lock line
 * (`ColyseusClient.updateLockGuide`) and missile seekers share (#15).
 * Contacts (NPC ships, structures) are what fire control is about; terrain
 * (asteroids, scrap / loot pods, wreck pieces) is lockable too, as a NEUTRAL
 * target at the lowest priority: no hostile act, no failsafe, never an AUTO
 * pick, never a missile seeker's lock.
 */
export function isContactLockKind(kind: number): boolean {
  return kind === SWARM_KIND_DRONE || kind === SWARM_KIND_STRUCTURE;
}

/** Neutral terrain lock (see `isContactLockKind`). */
export function isTerrainLockKind(kind: number): boolean {
  return kind === SWARM_KIND_ASTEROID || kind === SWARM_KIND_SCRAP || kind === SWARM_KIND_WRECK;
}

/**
 * Lock eligibility of a swarm kind for a resolved target (the server's
 * `resolveLockTarget`): fills `out.terrain`; neutral terrain is lockable for
 * mining lasers / tractors but never hostile and never a hostile act, so it
 * also clears `out.hostile`. A contact's hostility is left to the caller.
 * False = not lockable.
 */
export function swarmLockEligible(kind: number, out: { terrain: boolean; hostile: boolean }): boolean {
  out.terrain = isTerrainLockKind(kind);
  if (out.terrain) out.hostile = false;
  return out.terrain || isContactLockKind(kind);
}

export type LockStage = 'failsafe' | 'acquiring' | 'locked';

/** Wire byte for each stage (snapshot `states[].groups`). */
export const LOCK_STAGE_CODE: Record<LockStage, number> = { failsafe: 0, acquiring: 1, locked: 2 };
export const LOCK_STAGE_BY_CODE: readonly LockStage[] = ['failsafe', 'acquiring', 'locked'];

export interface LockEntry {
  /** Stable target key: 's:<entityId>' (swarm) | 'p:<playerId>' | 'h:<shipInstanceId>'. */
  target: string;
  stage: LockStage;
  /** 0..1 progress through the current ring (failsafe or acquiring). */
  progress: number;
  /** Seconds the target has been out of reach / unlockable. */
  lostFor: number;
  /**
   * How the lock is driven: COMMIT (0) runs to completion on its own (AUTO, or
   * the inspector's Lock button); HELD (1) builds only while the pilot keeps
   * the lock line on the target; RELEASED (2) was held and let go, so it drains
   * back to 0 and drops (the line coming back resumes it). Once LOCKED the
   * mode no longer matters.
   */
  track: LockTrack;
  /** AUTO picked this target itself; switching the group to MAN cancels it if not yet locked. */
  auto: boolean;
  /** Salvage bits of the target (`LOCK_SALVAGE` | tier | `LOCK_CONSUMABLE`, turretLockPick.ts),
   *  refreshed by the server's lock step; 0 for any other target. */
  flags: number;
  /** Wreck lineage (`LiveWreck.root`) the lock works: a locked rock or wreck
   *  piece's, kept through its cuts and pods, so the lock moves on to the
   *  next live piece of it instead of ending (server lockSplit.ts); -1 none. */
  root: number;
  /** Seconds to LOCKED at the last step's rate (`stepLock`): 0 once locked,
   *  Infinity while it can't lock or is draining. Read by the Command readout. */
  secsLeft: number;
}

export const LOCK_TRACK = { commit: 0, held: 1, released: 2 } as const;
export type LockTrack = 0 | 1 | 2;

export type LockEvent = 'none' | 'commit' | 'locked' | 'dropped';

export function newLock(target: string, hostile: boolean, track: LockTrack = LOCK_TRACK.commit): LockEntry {
  return { target, stage: hostile ? 'acquiring' : 'failsafe', progress: 0, lostFor: 0, track, auto: false, flags: 0, root: -1, secsLeft: Infinity };
}

/**
 * Sensors (#19): THE rule for a lock whose target the locker's side can't
 * track (GONE, `canLockState` false): an unfinished lock fails at once; a
 * completed one holds (it is itself a sensor). Shared by `stepLock` and the
 * AI pilots' lock machine (`NpcLockSubsystem`), so the rule lives once.
 */
export function unseenLockFails(locked: boolean, trackable: boolean): boolean {
  return !trackable && !locked;
}

/**
 * Advance one lock by `dt` seconds. `lockSecs` is the current lock time
 * (Infinity = can't lock right now), `failsafeSecs` the failsafe duration.
 * `trackable` (sensors S3a, #19): the locker's side SEES or sees FADING the
 * target (`canLockState`, shared-types/sensors/lockGate.ts); true when the
 * room's sensors switch is off. An unfinished lock on an untrackable (GONE)
 * target fails at once; a LOCKED one is itself a sensor (it keeps its target
 * on the side's picture) and breaks only on the rules above.
 * Returns what happened this step.
 */
export function stepLock(
  e: LockEntry,
  dt: number,
  lockSecs: number,
  failsafeSecs: number,
  lostGrace: number,
  decayMul = 1.5,
  trackable = true,
): LockEvent {
  // Released before it finished: drain back to 0 (`decayMul`× the build
  // rate), then drop. A failsafe drained to 0 did no harm.
  e.secsLeft = Infinity;
  if (unseenLockFails(e.stage === 'locked', trackable)) return 'dropped';
  if (e.track === LOCK_TRACK.released && e.stage !== 'locked') {
    const secs = e.stage === 'failsafe' ? failsafeSecs : lockSecs;
    const rate = Number.isFinite(secs) ? decayMul / Math.max(1e-6, secs) : 2;
    e.progress -= dt * rate;
    if (e.progress <= 0) return 'dropped';
    return 'none';
  }
  const unlockable = !Number.isFinite(lockSecs);
  if (unlockable) {
    e.lostFor += dt;
    if (e.lostFor >= lostGrace) return 'dropped';
    return 'none';
  }
  e.lostFor = 0;
  if (e.stage === 'failsafe') {
    e.progress += dt / Math.max(1e-6, failsafeSecs);
    if (e.progress >= 1) {
      e.stage = 'acquiring';
      e.progress = 0;
      e.secsLeft = lockSecs;
      return 'commit';
    }
    e.secsLeft = (1 - e.progress) * failsafeSecs + lockSecs;
    return 'none';
  }
  if (e.stage === 'acquiring') {
    e.progress += dt / Math.max(1e-6, lockSecs);
    if (e.progress >= 1) {
      e.stage = 'locked';
      e.progress = 1;
      e.secsLeft = 0;
      return 'locked';
    }
    e.secsLeft = (1 - e.progress) * lockSecs;
    return 'none';
  }
  e.secsLeft = 0; // locked
  return 'none';
}
