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
import { SENSOR_SEEN } from '@shared-types/sensors/spotting';
import { SWARM_KIND_STRUCTURE } from '@shared-types/swarmWireFormat';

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

/** `swarm-<n>` -> n, else -1. Alloc-free (parsed by hand, as `fogHidesId`). */
function swarmIdOf(id: string): number {
  if (id.length <= 6 || !id.startsWith('swarm-')) return -1;
  let n = 0;
  for (let i = 6; i < id.length; i++) {
    const c = id.charCodeAt(i) - 48;
    if (c < 0 || c > 9) return -1;
    n = n * 10 + c;
  }
  return n;
}

/**
 * The Lock hexes' read (personal Lock, fleet Lock / Attack): may the tapped
 * focus (a pick id: a `mirror.ships` key or `swarm-<n>`) be offered as a NEW
 * lock target? As `keyLockSighted` (a GONE contact never is), plus a ghost
 * (FADING) structure is not: a remembered building is not a target. Unknown
 * ids and neutral terrain: true. Allocation-free (store selectors call it).
 */
export function focusLockSighted(mirror: RenderMirror, focusId: string): boolean {
  const t = mirror.sensors === true ? mirror.sensorContacts : undefined;
  if (t === undefined) return true;
  if (mirror.ships.has(focusId)) return shipLockSighted(mirror, focusId);
  const n = swarmIdOf(focusId);
  const e = n < 0 ? undefined : mirror.swarm?.get(n);
  if (e === undefined) return true;
  if (e.kind === SWARM_KIND_STRUCTURE) return liveCodeState(t.swarm.get(n), t.elapsedSec()) === SENSOR_SEEN;
  return swarmLockSighted(mirror, n, e.kind);
}
