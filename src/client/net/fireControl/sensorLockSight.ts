/**
 * Sensors S3a (#19, #15): the client's half of "a lock needs your side to see
 * the target". In a room with the sensors switch on (`mirror.sensors`), the
 * lock line, the Lock action and `lockSelected` offer only contacts the side
 * SEES or sees FADING, by the SAME shared predicate the server's
 * `SensorSubsystem.lockTrackable` calls (`canLockState`, with the live FADING
 * age, `liveCodeState`). Neutral terrain is never sensed: always lockable.
 * Switch off: everything is, as before. Allocation-free (the lock line calls
 * the swarm / ship reads per candidate).
 */
import type { RenderMirror } from '@core/contracts/IRenderer';
import { isContactLockKind } from '@core/combat/lockState';
import { canLockState, liveCodeState } from '@shared-types/sensors/lockGate';

/** Swarm entity `entityId` of swarm `kind` may be offered for a lock. */
export function swarmLockSighted(mirror: RenderMirror, entityId: number, kind: number): boolean {
  const t = mirror.sensors === true ? mirror.sensorContacts : undefined;
  if (t === undefined || !isContactLockKind(kind)) return true;
  return canLockState(liveCodeState(t.swarm.get(entityId), t.elapsedSec()));
}

/** Another pilot's hull (mirror key `key`) may be offered for a lock. */
export function shipLockSighted(mirror: RenderMirror, key: string): boolean {
  const t = mirror.sensors === true ? mirror.sensorContacts : undefined;
  if (t === undefined) return true;
  return canLockState(liveCodeState(t.ships.get(key), t.elapsedSec()));
}

/** A lock key (`s:<entityId>` / `p:<mirror key>`) may be offered for a lock.
 *  UI rate only (it slices the key). */
export function keyLockSighted(mirror: RenderMirror, key: string): boolean {
  if (mirror.sensors !== true) return true;
  if (key.startsWith('s:')) {
    const id = Number(key.slice(2));
    const e = mirror.swarm?.get(id);
    return e === undefined || swarmLockSighted(mirror, id, e.kind);
  }
  return key.startsWith('p:') ? shipLockSighted(mirror, key.slice(2)) : true;
}
