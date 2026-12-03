/**
 * Ship intent S2b: `fleet_status` slot 15, per weapon group of one AI-flown
 * ship: [groupId, lockSecsLeft|null, holdCode|null, readySecs|null].
 *
 * - Lock time is the group's soonest lock (`LockSubsystem.lockSecsLeft`, the
 *   `secsLeft` `stepLock` keeps): 0 once locked, null when no lock is building.
 * - The hold code is the fire gate's last answer (`FireHoldLedger`), the same
 *   answer the gate gave (#15); an aged answer ({@link FIRE_HOLD_STALE_TICKS})
 *   means nothing pulled the trigger lately, sent as null ("not trying").
 * - Ready time is sent for a reload only.
 *
 * Times go as seconds LEFT at send time; the client counts them down locally
 * (`fleetGroupSecsNow`), so the 2.5 Hz stream needs no faster cadence.
 * Status stream only (UI timer): allocates.
 */
import { FIRE_HOLD } from '../../shared-types/fireHold.js';
import { FLEET_STATUS_MAX_GROUPS, type FleetLockGroupsView } from '../../shared-types/messages/fleetStatusMessages.js';
import type { FireHoldEntry } from '../rooms/fireHoldLedger.js';
import { FIRE_HOLD_STALE_TICKS } from './fireHoldTrace.js';

/** Server ticks per second (the fixed 60 Hz step). */
const TICKS_PER_SEC = 60;

export interface FleetGroupsSlotDeps {
  /** Seconds to the group's soonest lock: 0 locked, Infinity none building. */
  lockSecsLeft(shipId: string, groupId: string): number;
  fireHold(shipId: string, groupId: string): FireHoldEntry | undefined;
  serverTick(): number;
}

/** One slot-15 entry. */
export type FleetGroupTuple = [string, number | null, number | null, number | null];

/** Round seconds to a tenth (the readout shows whole seconds; keeps the wire short). */
function secs(s: number): number {
  return Math.min(3600, Math.round(s * 10) / 10);
}

/** Slot 15 for `shipId`'s `groups` (the lock wire's group ids), or null when it has none. */
export function fleetGroupsSlot(
  shipId: string,
  groups: FleetLockGroupsView | undefined,
  d: FleetGroupsSlotDeps,
): FleetGroupTuple[] | null {
  if (groups === undefined || groups.length === 0) return null;
  const now = d.serverTick();
  const out: FleetGroupTuple[] = [];
  for (let i = 0; i < groups.length && out.length < FLEET_STATUS_MAX_GROUPS; i++) {
    const id = groups[i]!.id;
    if (id === undefined || id === '') continue;
    const lock = d.lockSecsLeft(shipId, id);
    const e = d.fireHold(shipId, id);
    const live = e !== undefined && now - e.tick <= FIRE_HOLD_STALE_TICKS;
    const ready = live && (e.code === FIRE_HOLD.reloading || e.code === FIRE_HOLD.charging) ? Math.max(0, e.readyTick - now) / TICKS_PER_SEC : null;
    out.push([id, Number.isFinite(lock) ? secs(lock) : null, live ? e.code : null, ready === null ? null : secs(ready)]);
  }
  return out.length > 0 ? out : null;
}
