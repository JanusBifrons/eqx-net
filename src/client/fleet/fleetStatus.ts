/**
 * Live status of the local player's own ships (RTS command layer, slice 14).
 *
 * WHY A MODULE SINGLETON (mirrors `net/selectionStats.ts`): the server will
 * stream per-ship status rows (mode, stance, activity, hull...) a few times a
 * second for every owned ship. Routing those through Zustand would re-render
 * React on every row. Instead the (future) status-stream handler calls
 * {@link applyFleetStatus}, which mutates THIS map and bumps a version
 * counter; the fleet panel POLLS the counter ({@link useFleetStatusVersion},
 * ~3 Hz) and re-reads rows only when it moved. Only the selected ids
 * (`selection.ids`) live in Zustand (#2). No positions here either.
 */
import { useEffect, useState } from 'react';
import type { FleetActivity, FleetGroupWire, FleetMode, FleetStance, FleetTargetLostWire } from '@shared-types/messages/fleetStatusMessages';

export type FleetOrderKind = 'move' | 'attack' | 'stop' | 'salvage';

export interface FleetStatusRow {
  mode: FleetMode;
  stance: FleetStance;
  activity: FleetActivity;
  /** The entity the ship is chasing / attacking / escorting, else null. */
  targetId: string | null;
  /** Shield, 0..100, when the server reports it. Shield stays here for now:
   *  no per-ship shield carrier exists for parked hulls (RTS Part A). Hull is
   *  NOT here: it is the room-state health on the mirror ship entry
   *  (`net/shipSchemaHealth.ts`), and morale is not reported. */
  shieldPct?: number;
  /** Squad the ship belongs to, when in one. */
  squadId?: string;
  /** Direct order in progress, when any. */
  orderKind?: FleetOrderKind;
  /** Move-order destination (world units), with `orderKind === 'move'`. */
  orderX?: number;
  orderY?: number;
  /** Patrol route waypoints, while patrolling. */
  route?: readonly (readonly [number, number])[];
  /** The ship being escorted, while escorting. */
  escortId?: string;
  /** What the ship is locking / has locked (pick ids; Command view lock marks). */
  locks?: readonly FleetShipLock[];
  /** Per weapon group: lock time left, why it holds fire, reload left (ship
   *  intent S2b). Seconds are as SENT at {@link groupsAtMs}: count down with
   *  `fleetGroupSecsNow(secs, (gameNow - groupsAtMs) / 1000)`. */
  groups?: readonly FleetGroupWire[];
  /** Game-clock ms the `groups` arrived. */
  groupsAtMs?: number;
  /** Its Target is gone (ship intent S3): last-seen point, age as sent. */
  targetLost?: FleetTargetLostWire;
}

/** One fire-control lock of a fleet ship (the wire's `FleetLockWire`). */
export interface FleetShipLock {
  readonly targetId: string;
  /** Complete (solid mark) vs still building (dashed). */
  readonly locked: boolean;
}

/** A status row as delivered by the stream: the row plus its ship id. */
export interface FleetStatusUpdate extends FleetStatusRow {
  id: string;
}

const rows = new Map<string, FleetStatusRow>();
let version = 0;
/** The game clock the stream stamps `groupsAtMs` with, set by the status
 *  handler; readers count the group timers down against it (#20). */
let gameNowFn: () => number = () => 0;

/** Wire the game clock the stream stamps rows with (the status handler, per room). */
export function setFleetStatusClock(now: () => number): void {
  gameNowFn = now;
}

/** Game-clock ms now, on the clock that stamped `groupsAtMs`. */
export function fleetStatusNow(): number {
  return gameNowFn();
}

/**
 * Apply status rows. `replace: true` treats `updates` as the full owned-fleet
 * list (rows for ids not present are dropped); otherwise rows are upserted.
 * Bumps the version once per call that changed anything.
 */
export function applyFleetStatus(updates: readonly FleetStatusUpdate[], opts?: { replace?: boolean }): void {
  let changed = false;
  if (opts?.replace) {
    for (const id of rows.keys()) {
      if (!updates.some((u) => u.id === id)) {
        rows.delete(id);
        changed = true;
      }
    }
  }
  for (const u of updates) {
    const prev = rows.get(u.id);
    if (prev && sameRow(prev, u)) {
      // Only the countdowns moved: refresh them in place, no version bump
      // (readers count down from `groupsAtMs` between sends).
      prev.groups = u.groups;
      prev.groupsAtMs = u.groupsAtMs;
      continue;
    }
    rows.set(u.id, {
      mode: u.mode,
      stance: u.stance,
      activity: u.activity,
      targetId: u.targetId,
      ...(u.shieldPct !== undefined ? { shieldPct: u.shieldPct } : {}),
      ...(u.squadId !== undefined ? { squadId: u.squadId } : {}),
      ...(u.orderKind !== undefined ? { orderKind: u.orderKind } : {}),
      ...(u.orderX !== undefined ? { orderX: u.orderX } : {}),
      ...(u.orderY !== undefined ? { orderY: u.orderY } : {}),
      ...(u.route !== undefined ? { route: u.route } : {}),
      ...(u.escortId !== undefined ? { escortId: u.escortId } : {}),
      ...(u.locks !== undefined ? { locks: u.locks } : {}),
      ...(u.groups !== undefined ? { groups: u.groups, groupsAtMs: u.groupsAtMs ?? 0 } : {}),
      ...(u.targetLost !== undefined ? { targetLost: u.targetLost } : {}),
    });
    changed = true;
  }
  if (changed) version++;
}

function sameRow(a: FleetStatusRow, b: FleetStatusRow): boolean {
  return (
    a.mode === b.mode &&
    a.stance === b.stance &&
    a.activity === b.activity &&
    a.targetId === b.targetId &&
    a.shieldPct === b.shieldPct &&
    a.squadId === b.squadId &&
    a.orderKind === b.orderKind &&
    a.orderX === b.orderX &&
    a.orderY === b.orderY &&
    a.escortId === b.escortId &&
    sameRoute(a.route, b.route) &&
    sameLocks(a.locks, b.locks) &&
    sameGroups(a.groups, b.groups) &&
    sameLost(a.targetLost, b.targetLost)
  );
}

/** Same gone-Target mark (the point only: its age ticks every send). */
function sameLost(a: FleetTargetLostWire | undefined, b: FleetTargetLostWire | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.x === b.x && a.y === b.y;
}

/** Same groups in the same state: ids, hold reason, whether a lock / reload
 *  is counting. The seconds themselves count down and are not compared. */
function sameGroups(a: readonly FleetGroupWire[] | undefined, b: readonly FleetGroupWire[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.id !== y.id || x.hold !== y.hold) return false;
    if ((x.lockSecs === undefined) !== (y.lockSecs === undefined) || (x.lockSecs === 0) !== (y.lockSecs === 0)) return false;
    if ((x.readySecs === undefined) !== (y.readySecs === undefined)) return false;
  }
  return true;
}

function sameLocks(a: readonly FleetShipLock[] | undefined, b: readonly FleetShipLock[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.targetId !== b[i]!.targetId || a[i]!.locked !== b[i]!.locked) return false;
  }
  return true;
}

function sameRoute(
  a: readonly (readonly [number, number])[] | undefined,
  b: readonly (readonly [number, number])[] | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]![0] !== b[i]![0] || a[i]![1] !== b[i]![1]) return false;
  }
  return true;
}

export function getFleetStatus(id: string): FleetStatusRow | undefined {
  return rows.get(id);
}

export function getFleetStatusVersion(): number {
  return version;
}

/** Visit every row (no allocation). */
export function forEachFleetStatus(visit: (id: string, row: FleetStatusRow) => void): void {
  for (const [id, row] of rows) visit(id, row);
}

/** Drop every row (room change / tests). */
export function resetFleetStatus(): void {
  if (rows.size > 0) {
    rows.clear();
    version++;
  }
}

/** Poll cadence of {@link useFleetStatusVersion} (~3 Hz). */
export const FLEET_STATUS_POLL_MS = 300;

/**
 * The fleet status version, re-read every {@link FLEET_STATUS_POLL_MS} while
 * `active`. Commits a React update only when the version moved.
 */
export function useFleetStatusVersion(active = true): number {
  const [v, setV] = useState(version);
  useEffect(() => {
    if (!active) return;
    setV(version);
    const handle = window.setInterval(() => setV(version), FLEET_STATUS_POLL_MS);
    return () => window.clearInterval(handle);
  }, [active]);
  return v;
}
