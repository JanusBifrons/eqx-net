/**
 * The last answer the fire gate gave each (shooter, weapon group): fired, or
 * the reason it refused (`shared-types/fireHold.ts`), with the server tick
 * and, for a reload, the tick the group is ready again. Written only by
 * `PlayerFireResolver.fireCore` at the point each gate refuses; read by the
 * playtest log (`FleetStatusStream`) and later the Command readout.
 *
 * A group that stops pulling its trigger (no locked target, or its AI pilot
 * holds fire) is not written: its entry just ages, and readers treat an old
 * entry as "not trying".
 *
 * Allocation: one map per shooter and one entry per group, the first time
 * each is seen; every later record mutates in place (#14).
 *
 * A shooter that dies or leaves never records again, so `record` prunes:
 * once per {@link FIRE_HOLD_PRUNE_TICKS} it drops every shooter silent that
 * long (readers already treat such an entry as stale, so nothing visible
 * changes). `forget` is the immediate path where a caller has one.
 */
import type { FireHoldCode } from '../../shared-types/fireHold.js';

export interface FireHoldEntry {
  code: FireHoldCode;
  /** Server tick of the attempt. */
  tick: number;
  /** For `reloading`: the server tick the soonest bearing mount is ready. */
  readyTick: number;
}

/** Prune period and silence window, server ticks (60 s at 60 Hz). */
export const FIRE_HOLD_PRUNE_TICKS = 3600;

export class FireHoldLedger {
  private readonly byShooter = new Map<string, Map<string, FireHoldEntry>>();
  private lastPruneTick = 0;

  record(shooterId: string, groupKey: string, code: FireHoldCode, tick: number, readyTick = 0): void {
    if (tick - this.lastPruneTick > FIRE_HOLD_PRUNE_TICKS) this.prune(tick);
    let groups = this.byShooter.get(shooterId);
    if (groups === undefined) {
      groups = new Map(); // once per shooter
      this.byShooter.set(shooterId, groups);
    }
    const e = groups.get(groupKey);
    if (e === undefined) {
      groups.set(groupKey, { code, tick, readyTick }); // once per group
      return;
    }
    e.code = code;
    e.tick = tick;
    e.readyTick = readyTick;
  }

  /** The group's last answer, or undefined if it never pulled its trigger. */
  of(shooterId: string, groupKey: string): FireHoldEntry | undefined {
    return this.byShooter.get(shooterId)?.get(groupKey);
  }

  /** Forget a shooter (leave, death, transit). */
  forget(shooterId: string): void {
    this.byShooter.delete(shooterId);
  }

  /** Shooters held (test / diag hook). */
  get shooterCount(): number { return this.byShooter.size; }

  /** Drop every shooter with no record in the last FIRE_HOLD_PRUNE_TICKS. Alloc-free. */
  private prune(tick: number): void {
    this.lastPruneTick = tick;
    for (const id of this.byShooter.keys()) {
      const groups = this.byShooter.get(id)!;
      let newest = -Infinity;
      for (const e of groups.values()) if (e.tick > newest) newest = e.tick;
      if (tick - newest > FIRE_HOLD_PRUNE_TICKS) this.byShooter.delete(id);
    }
  }
}
