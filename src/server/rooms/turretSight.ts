/**
 * Sensors S3b (#19): the capital turrets' side of the sight gate
 * (`WeaponMountTicker.tickCapitalMounts`). The predicate itself is
 * `SensorSubsystem.trackableOn` (the shared `canLockState`), handed in as the
 * ticker's `trackable` dep; this file only adapts it. Guide:
 * docs/architecture/sensors.md "Locks".
 */
import { unseenLockFails, type LockEntry } from '../../core/combat/lockState.js';
import { ORDNANCE_TARGET_CLASS } from '../../core/combat/mountTargeting.js';

/** The ticker's sight dep (`WeaponMountTickerDeps` extends it). */
export interface TurretSightDeps {
  /** Sensors S3b (#19): the shooter's side sees contact `targetId` (`SensorSubsystem.trackableOn`):
   *  no GONE pick, hold or lock build. Absent ⇒ always. */
  trackable?: (shooterId: string, targetId: string) => boolean;
}

/** May `shooterId`'s turrets pick, keep or build a lock on `targetId` (class
 *  `cls`)? A missile is no contact (never on a picture): always. Absent
 *  `trackable` (switch off): always. */
export function turretSees(
  trackable: ((shooterId: string, targetId: string) => boolean) | undefined, shooterId: string, targetId: string, cls: string | undefined,
): boolean {
  return cls === ORDNANCE_TARGET_CLASS || trackable === undefined || trackable(shooterId, targetId);
}

/** May a turret keep its held `targetId`? A completed lock on it holds
 *  through GONE (`unseenLockFails`, the rule `stepLock` uses). */
export function turretKeeps(
  trackable: ((shooterId: string, targetId: string) => boolean) | undefined, shooterId: string, lock: Readonly<LockEntry>, targetId: string, cls: string | undefined,
): boolean {
  return !unseenLockFails(lock.stage === 'locked' && lock.target === targetId, turretSees(trackable, shooterId, targetId, cls));
}

/** Visit every COMPLETED turret lock (a sensor for the hull's side,
 *  `SensorSubsystem.lockedOn`). Once per sensor beat; no allocation beyond
 *  the map iterator. */
export function visitTurretLocks(locks: ReadonlyMap<string, readonly LockEntry[]>, v: { lockedOn(lockerId: string, targetId: string): void }): void {
  for (const [id, row] of locks) for (const e of row) if (e.stage === 'locked' && e.target !== '') v.lockedOn(id, e.target);
}
