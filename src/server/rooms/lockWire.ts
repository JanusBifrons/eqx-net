/**
 * The own-ship lock wire (`WireLock` / `WireGroup`, `states[].groups`) kept in
 * step with a group's locks. Mutates in place; allocates only when the
 * group's lock count grows (#14). Moved out of `LockSubsystem.ts` for its cap.
 */
import { LOCK_STAGE_CODE, LOCK_TRACK, type LockEntry } from '../../core/combat/lockState.js';
import type { WireLock } from './LockSubsystem.js';

/** Copy one lock onto its wire entry. */
export function writeLockWire(w: WireLock, e: LockEntry): void {
  w.t = e.target;
  w.s = LOCK_STAGE_CODE[e.stage];
  w.p = Math.round(Math.max(0, Math.min(1, e.progress)) * 100);
  if (e.track === LOCK_TRACK.released && e.stage !== 'locked') w.r = 1;
  else if (w.r !== undefined) delete w.r;
  if (e.lostFor > 0) w.c = 1;
  else if (w.c !== undefined) delete w.c;
  if (e.flags !== 0) w.f = e.flags;
  else if (w.f !== undefined) delete w.f;
}

/** Re-shape a group's wire list to match its locks (only on add/remove). */
export function syncLockWire(g: { readonly wire: { readonly l: WireLock[] }; readonly locks: readonly LockEntry[] }): void {
  const l = g.wire.l;
  while (l.length > g.locks.length) l.pop();
  while (l.length < g.locks.length) l.push({ t: '', s: 0, p: 0 });
  for (let i = 0; i < g.locks.length; i++) writeLockWire(l[i]!, g.locks[i]!);
}
