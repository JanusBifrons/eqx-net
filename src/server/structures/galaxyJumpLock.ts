/**
 * Teleporter roles R5 — a jump between sectors "locks on" to the far sector
 * before its doors close. The far sector must be loaded (its room listed, so
 * `TeleporterSubsystem.link` resolves) and awake. Arming starts the load
 * (`warmColdTwin`) and wakes a sleeping far room; the pad then charges
 * (ARMED) at least `TP_GALAXY_MIN_CHARGE_MS`, and on until the far pad has
 * joined the cycle in an awake room. Past `TP_GALAXY_LOCK_CAP_MS` the jump is
 * cancelled: both pads go idle, nothing moves, no charge or toll is settled,
 * and the owner and the pilots on the pad get a notice.
 *
 * Both rooms stay awake (and loaded) for the whole cycle through the sleep
 * checks (`TeleporterSubsystem.holdsSectorAwake`),
 * never the IncomingRegistry (that drives the incoming-warp banner).
 *
 * The phase times follow the room's test cycle speed-up (`cycleScale`), like
 * every other phase time. Runs per teleporter tick: allocates nothing while
 * it waits (the cancel notice is a one-off).
 */
import { TP_GALAXY_LOCK_CAP_MS, TP_PHASE } from '../../shared-types/teleport.js';
import { lockFailedText } from '../../shared-types/teleportLock.js';
import { getSector } from '../../core/galaxy/galaxy.js';
import { getTeleportBroker } from '../teleport/TeleportBroker.js';
import { warmColdTwin } from './teleportTwins.js';
import { serverLogEvent } from '../debug/ServerEventLog.js';
import type { StructureRecord } from './StructureRegistry.js';
import type { PartnerLink, TeleporterSubsystem } from './TeleporterSubsystem.js';

export type LockStep = 'go' | 'wait' | 'cancel';

/** The initiator `a` is ARMED for a jump to another sector (`far`): may the
 *  cycle run on (`go`), must it keep charging (`wait`), or give up? */
export function lockOnStep(sys: TeleporterSubsystem, a: StructureRecord, l: PartnerLink | null, far: string, nowMs: number, scale: number, aboard: number): LockStep {
  const broker = getTeleportBroker();
  let ready = false;
  if (l !== null && l.cold !== undefined) {
    // Cold sectors D4: an empty pad jumps to the unloaded far end's stand-in
    // at once; with riders aboard the far sector must load first.
    if (aboard === 0) ready = true;
    else warmColdTwin(a, sys.here(), aboard);
  } else if (l !== null) {
    broker.wake(far);
    // The far pad joins the cycle once its room is up (a cold far end armed
    // without it). A pad busy with a cycle of its own never joins.
    if (!l.sys.busy(l.rec)) {
      l.rec.tpInitiator = false;
      l.sys.setPhase(l.rec, TP_PHASE.ARMED, a.tpPhaseEndsAtMs ?? nowMs);
    }
    ready = broker.isAwake(far) && l.rec.tpPhase === TP_PHASE.ARMED && l.rec.tpInitiator !== true;
  }
  if (ready) {
    if (a.tpLockOn !== undefined) {
      delete a.tpLockOn;
      sys.changed();
    }
    return 'go';
  }
  if (nowMs - (a.tpArmedAtMs ?? nowMs) >= TP_GALAXY_LOCK_CAP_MS * scale) return 'cancel';
  if (nowMs >= (a.tpPhaseEndsAtMs ?? nowMs) && a.tpLockOn === undefined) {
    a.tpLockOn = far; // the panel now says "Locking on to <far>…"
    sys.changed();
  }
  return 'wait';
}

/** Give up a jump that could not lock on: both pads idle, nothing spent. */
export function cancelLockOn(sys: TeleporterSubsystem, a: StructureRecord, l: PartnerLink | null, far: string): void {
  a.tpInitiator = false;
  delete a.tpLockOn;
  delete a.tpArmedAtMs;
  sys.setPhase(a, TP_PHASE.IDLE, 0);
  if (l !== null && l.sys.busy(l.rec) && l.rec.tpInitiator !== true) l.sys.setPhase(l.rec, TP_PHASE.IDLE, 0);
  const text = lockFailedText(getSector(far)?.name ?? far);
  const broker = getTeleportBroker();
  const msg = { type: 'notice', text };
  broker.sendToPlayer(a.owner, 'notice', msg);
  const here = broker.room(sys.sectorKeyHere());
  if (here !== null) {
    for (const p of here.collectRiders(a).pilots) if (p.playerId !== a.owner) here.sendToPlayer(p.playerId, 'notice', msg);
  }
  serverLogEvent('teleport_lock_failed', { sectorKey: sys.sectorKeyHere(), far });
}
