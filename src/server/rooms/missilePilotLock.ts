/**
 * Missiles follow the pilot's lock (lock-to-fire #19). A missile fired on a
 * group lock gets that lock's body id (a playerId or a swarm record id) as its
 * initial lock in `MissileSimulation.spawn`, instead of the nearest-hostile
 * pick. This is the "can the missile home on it now" check, kept out of the
 * god file (god-file-extension-points.md).
 */
import { isTerrainLockKind } from '../../core/combat/lockState.js';
import type { MissileSimulationDeps } from './MissileSimulation.js';

/** `spawn`'s lock result when the pilot's lock was used (no candidate scan). */
export const PILOT_LOCK_NO_SCAN = { lock: null, candidateCount: 0, hostileCandidateCount: 0 } as const;

/** The pilot lock `id`'s splash kind when a missile owned by `ownerId` can home
 *  on it now: a live active ship with a pose, or a non-terrain swarm body.
 *  Never the owner. Anything else ⇒ null (the caller falls back to the
 *  nearest-hostile pick). Allocation-free. */
export function pilotLockKind(
  id: string,
  ownerId: string,
  deps: Pick<MissileSimulationDeps, 'getActiveShip' | 'shipPoseCache' | 'swarmRegistry'>,
): 'ship' | 'swarm' | null {
  if (id === ownerId) return null;
  const ship = deps.getActiveShip(id);
  if (ship !== undefined) return ship.alive && ship.isActive && deps.shipPoseCache.has(id) ? 'ship' : null;
  const rec = deps.swarmRegistry.get(id);
  return rec && !isTerrainLockKind(rec.kind) ? 'swarm' : null;
}
