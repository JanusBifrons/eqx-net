/**
 * Ship intent S0: the playtest trace of why each AI-flown ship's weapon
 * groups are or aren't firing. On the fleet status timer it reads, per lock
 * group, the lock's stage (the AI pilots' `LockSubsystem.wireFor`) and the
 * fire gate's last answer for that group (`FireHoldLedger`, written where the
 * gate refuses), and logs a `fire_hold` event to the server event log
 * (`/dev/events`, bucket `combat`) only when that pair changes.
 *
 * A group whose last answer is older than {@link FIRE_HOLD_STALE_TICKS} is
 * `not_trying`: nothing pulled its trigger lately (no locked target, or the
 * AI pilot holds fire).
 *
 * Off the physics tick (a ~2.5 Hz UI timer, bounded by the fleet), so the
 * per-change key and payload allocation is tolerated.
 */
import { FIRE_HOLD, FIRE_HOLD_REASONS } from '../../shared-types/fireHold.js';
import type { FireHoldEntry } from '../rooms/fireHoldLedger.js';

/** An answer older than this (server ticks, 1 s) means the group stopped trying. */
export const FIRE_HOLD_STALE_TICKS = 60;

/** The lock wire's view the trace reads: per group, its locks' stages. */
export type FireHoldTraceGroups = ReadonlyArray<{
  readonly id: string;
  readonly l: ReadonlyArray<{ readonly t: string; readonly s: number; readonly r?: 1 }>;
}>;

export interface FireHoldTraceDeps {
  fireHold(shipId: string, groupId: string): FireHoldEntry | undefined;
  serverTick(): number;
  log(tag: string, data: Record<string, unknown>): void;
}

export class FireHoldTrace {
  /** `ship|group` → last logged `reason/lockStage`. */
  private readonly last = new Map<string, string>();

  constructor(private readonly deps: FireHoldTraceDeps) {}

  /** The reason the trace reports for one group now. */
  reasonOf(shipId: string, groupId: string, now: number): string {
    const e = this.deps.fireHold(shipId, groupId);
    if (e === undefined || now - e.tick > FIRE_HOLD_STALE_TICKS) return 'not_trying';
    return FIRE_HOLD_REASONS[e.code];
  }

  /** Log each of `shipId`'s groups whose reason or lock stage changed. */
  note(shipId: string, groups: FireHoldTraceGroups | undefined): void {
    if (groups === undefined) return;
    const now = this.deps.serverTick();
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi]!;
      // The group's best live lock: -1 none, else the wire stage (2 = locked).
      let stage = -1;
      let target = '';
      for (let i = 0; i < g.l.length; i++) {
        const k = g.l[i]!;
        if (k.r === 1 || k.t === '' || k.s <= stage) continue;
        stage = k.s;
        target = k.t;
      }
      const reason = this.reasonOf(shipId, g.id, now);
      const key = `${shipId}|${g.id}`;
      const sig = `${reason}/${stage}`;
      if (this.last.get(key) === sig) continue;
      this.last.set(key, sig);
      const e = this.deps.fireHold(shipId, g.id);
      this.deps.log('fire_hold', {
        ship: shipId,
        group: g.id,
        reason,
        lockStage: stage,
        target,
        readyInTicks: e !== undefined && (e.code === FIRE_HOLD.reloading || e.code === FIRE_HOLD.charging) ? Math.max(0, e.readyTick - now) : undefined,
      });
    }
  }
}
