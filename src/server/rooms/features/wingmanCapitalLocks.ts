/**
 * An AI-flown capital's weapon groups pick their targets the way its owner's
 * own AUTO groups do (owner play test 2026-11-28: owned capitals never locked
 * a drone swarm). The brain's ONE pick, pushed into every group and re-asked
 * on each re-pick, restarted the slow capital locks before any finished and
 * gave the AA battery the main guns' target. So the hull's groups run AUTO in
 * the one `LockSubsystem`: each idle group picks by its own heaviest gun's
 * class (`mountPriority`), its own reach and arcs, hostile to the owner, and
 * keeps that lock until the target dies or leaves its fire range (the lock
 * step's own rules). The brain's pick still steers, and is the AUTO pick's
 * `prefer` (it wins its class when a group can reach it: focus fire). Hold
 * fire runs the groups MAN (no self-pick). Orders and salvage still request
 * their locks (`WingmanPilots.tickWingmanTargets`). Sub-caps keep the brain's
 * pick: their trigger is the brain's. Per-tick path (#14): no allocation.
 */
import { hasTurretFireControl } from '../../../core/combat/mountReach.js';
import { getShipKind } from '../../../shared-types/shipKinds.js';
import type { LockSubsystem, WireGroup } from '../LockSubsystem.js';
import type { WingmanKeptLocks } from './wingmanKeptLocks.js';

export interface WingmanCapitalLocksHost {
  wingmanLocks(): Pick<LockSubsystem, 'wireFor' | 'ensureGroups' | 'setMode' | 'setPreferred' | 'cancelLock'>;
}

export class WingmanCapitalLocks {
  constructor(private readonly h: WingmanCapitalLocksHost, private readonly kept: Pick<WingmanKeptLocks, 'takeAiLock'>) {}

  /** A capital (`hasTurretFireControl`) hull `sid` of kind `kindId`: its
   *  groups run AUTO (`auto`; else MAN: Hold fire), preferring swarm entity
   *  `prefer` (the brain's pick, -1 none). False (nothing done): not a capital. */
  sync(sid: string, kindId: string, auto: boolean, prefer: number): boolean {
    if (!hasTurretFireControl(getShipKind(kindId))) return false;
    const locks = this.h.wingmanLocks();
    locks.setPreferred(sid, prefer);
    const gs = locks.wireFor(sid) ?? locks.ensureGroups(sid);
    if (gs === undefined) return true;
    const m = auto ? 0 : 1;
    for (let g = 0; g < gs.length; g++) if (gs[g]!.m !== m) locks.setMode(sid, gs[g]!.id, auto ? 'auto' : 'manual');
    return true;
  }

  /** Gun group `grp` has no order to follow: AUTO owns it, so a lock the AI
   *  pilot asked for there (a finished order's) is let go. */
  release(sid: string, grp: WireGroup): void {
    const k = this.kept.takeAiLock(sid, grp.id);
    if (k === undefined) return;
    for (let i = 0; i < grp.l.length; i++) if (grp.l[i]!.t === k) { this.h.wingmanLocks().cancelLock(sid, grp.id, k); return; }
  }
}
