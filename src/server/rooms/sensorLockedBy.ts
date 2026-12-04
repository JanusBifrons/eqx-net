/**
 * Sensors S4: the own-ship "locked by" warning in a sensors room
 * (owner 2026-12-01). Guide: docs/architecture/sensors.md "Locked by".
 *
 *  - No warning while a lock only builds: only COMPLETED locks are listed.
 *  - Every locker counts: AI pilots (`NpcLockSubsystem`), players
 *    (`LockSubsystem`) and their AI-flown hulls (the wingman machine).
 *  - A locker the pilot's side SEES or sees FADING (`canLockState`, the lock
 *    rule's own predicate) is NAMED: a `lockedBy` row `{ t, s: 2, p: 100 }`.
 *  - One it cannot see is NOT named: the server sends only its bearing from
 *    the pilot (`lockedByB`, `encodeLockedByBearing`), never its id.
 *
 * Rooms with the sensors switch off (`sensorsOnFor` false) keep today's
 * behaviour exactly: `rowsFor` / `totalFor` / `lockedTotalFor` pass straight
 * through to `NpcLockSubsystem` and `bearingsFor` is always undefined.
 *
 * Built lazily, once per server tick (the first snapshot of a tick asks),
 * over every completed lock in the room: O(locks). Steady state allocates
 * nothing (#14): per-pilot rows, row objects and bearing arrays are reused;
 * key strings are cached per id.
 */
import { LOCKED_BY_WIRE_ROWS } from '../../shared-types/combat/lockProfile.js';
import { encodeLockedByBearing } from '../../shared-types/sensors/lockedByBearing.js';
import type { NpcLockSubsystem, WireLockedBy } from './NpcLockSubsystem.js';
import type { LockSubsystem } from './LockSubsystem.js';
import type { SensorSubsystem } from './SensorSubsystem.js';

export interface SensorLockedByDeps {
  sensors(): Pick<SensorSubsystem, 'enabled' | 'sideOf' | 'sideSees' | 'positionOf'>;
  npcLocks(): Pick<NpcLockSubsystem, 'wireFor' | 'totalFor' | 'lockedTotalFor' | 'forEachLocked'>;
  locks(): Pick<LockSubsystem, 'forEachLocked' | 'enabledPlayers'>;
  /** The AI-flown hulls' lock machine (keyed by hull key); absent: none. */
  wingmanLocks?(): Pick<LockSubsystem, 'forEachLocked'> | null;
  /** The rebuild stamp: a new value ⇒ rebuild on the next read. */
  stamp(): number;
}

interface PilotRows {
  pid: string;
  side: string;
  gen: number;
  hasPose: boolean;
  x: number;
  y: number;
  /** Named lockers (wire rows; shared ref on the snapshot). */
  rows: WireLockedBy[];
  /** Row objects, reused across builds. */
  pool: WireLockedBy[];
  /** Unseen lockers' quantised bearings (shared ref on the snapshot). */
  bearings: number[];
  /** Every named locker, rows or not (the snapshot's `lockedByN`). */
  named: number;
}

export class SensorLockedBy {
  private readonly byPid = new Map<string, PilotRows>();
  /** Lock key `p:<pid>` → the pilot's rows (player locks name targets by key). */
  private readonly byKey = new Map<string, PilotRows>();
  /** id → `p:<id>` (built once per id). */
  private readonly hullKeys = new Map<string, string>();
  private readonly pos = { x: 0, y: 0 };
  private builtAt = Number.NaN;
  private gen = 0;
  /** The wingman visitor writes hull keys, the player visitor pids: same rule. */
  private readonly playerVisitor = { s: this as SensorLockedBy,
    locked(lockerId: string, key: string): void { const p = this.s.byKey.get(key); if (p !== undefined) this.s.add(p, lockerId, this.s.hullKey(lockerId)); } };
  private readonly npcVisitor = { s: this as SensorLockedBy,
    lockedOn(npcId: string, pilotId: string, lockerKey: string): void { const p = this.s.byPid.get(pilotId); if (p !== undefined) this.s.add(p, npcId, lockerKey); } };

  constructor(private readonly d: SensorLockedByDeps) {}

  /** The snapshot's `lockedBy` rows for pilot `pid` (shared ref). */
  rowsFor(pid: string): WireLockedBy[] | undefined {
    if (!this.d.sensors().enabled) return this.d.npcLocks().wireFor(pid);
    const p = this.pilot(pid);
    return p !== undefined && p.rows.length > 0 ? p.rows : undefined;
  }

  /** Every locker of `pid` the rows stand for (`lockedByN`). */
  totalFor(pid: string): number {
    if (!this.d.sensors().enabled) return this.d.npcLocks().totalFor(pid);
    return this.pilot(pid)?.named ?? 0;
  }

  /** Completed locks among them (`lockedByL`): in a sensors room every one. */
  lockedTotalFor(pid: string): number {
    if (!this.d.sensors().enabled) return this.d.npcLocks().lockedTotalFor(pid);
    return this.pilot(pid)?.named ?? 0;
  }

  /** The snapshot's `lockedByB` (unseen lockers' bearings), or undefined. */
  bearingsFor(pid: string): number[] | undefined {
    if (!this.d.sensors().enabled) return undefined;
    const p = this.pilot(pid);
    return p !== undefined && p.bearings.length > 0 ? p.bearings : undefined;
  }

  private pilot(pid: string): PilotRows | undefined {
    const stamp = this.d.stamp();
    if (stamp !== this.builtAt) { this.builtAt = stamp; this.rebuild(); }
    return this.byPid.get(pid);
  }

  private hullKey(id: string): string {
    let k = this.hullKeys.get(id);
    if (k === undefined) {
      if (this.hullKeys.size > 1024) this.hullKeys.clear();
      k = `p:${id}`;
      this.hullKeys.set(id, k);
    }
    return k;
  }

  private rebuild(): void {
    const gen = ++this.gen;
    const s = this.d.sensors();
    for (const pid of this.d.locks().enabledPlayers()) {
      let p = this.byPid.get(pid);
      if (p === undefined) {
        p = { pid, side: '', gen, hasPose: false, x: 0, y: 0, rows: [], pool: [], bearings: [], named: 0 };
        this.byPid.set(pid, p);
        this.byKey.set(this.hullKey(pid), p);
      }
      p.gen = gen;
      p.side = s.sideOf(pid);
      p.hasPose = s.positionOf(pid, this.pos);
      p.x = this.pos.x; p.y = this.pos.y;
      p.rows.length = 0; p.bearings.length = 0; p.named = 0;
    }
    for (const [pid, p] of this.byPid) {
      if (p.gen !== gen) { this.byPid.delete(pid); this.byKey.delete(this.hullKey(pid)); }
    }
    this.d.npcLocks().forEachLocked(this.npcVisitor);
    this.d.locks().forEachLocked(this.playerVisitor);
    this.d.wingmanLocks?.()?.forEachLocked(this.playerVisitor);
  }

  /** One completed lock by `lockerId` (picture id) on pilot `p`. */
  private add(p: PilotRows, lockerId: string, lockerKey: string): void {
    if (lockerId === p.pid) return;
    if (this.d.sensors().sideSees(p.side, lockerId)) {
      p.named++;
      if (p.rows.length >= LOCKED_BY_WIRE_ROWS) return;
      let row = p.pool[p.rows.length];
      if (row === undefined) { row = { t: '', s: 2, p: 100 }; p.pool.push(row); }
      row.t = lockerKey; row.s = 2; row.p = 100;
      p.rows.push(row);
      return;
    }
    // Unseen: direction only, never the id.
    if (!p.hasPose || p.bearings.length >= LOCKED_BY_WIRE_ROWS || !this.d.sensors().positionOf(lockerId, this.pos)) return;
    p.bearings.push(encodeLockedByBearing(Math.atan2(this.pos.y - p.y, this.pos.x - p.x)));
  }
}
