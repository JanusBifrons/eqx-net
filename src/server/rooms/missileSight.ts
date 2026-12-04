/**
 * Sensors S7b (#19): a guided missile or torpedo picks a NEW target only from
 * what its owner's side SEES (`SensorSubsystem.aiSees`, the S7a rule: FADING
 * does not count, the seeker homes on the live pose). It gates the candidate
 * set of `MissileSimulation.lockOnTarget`, used for the pick at launch (no
 * pilot lock) and the re-acquire every 10 ticks. A missile already homing
 * (launched on a completed lock, or a pick it made earlier) keeps its target
 * when it turns unseen: the lock holds. Kept out of the god file
 * (god-file-extension-points.md). Guide: docs/architecture/sensors.md.
 */

/** May a missile owned by `ownerId` (a playerId, a swarm id or a hull key)
 *  pick picture id `targetId`? */
export type MissileSees = (ownerId: string, targetId: string) => boolean;

/** The missile simulation's sight dep (`MissileSimulationDeps` extends it). */
export interface MissileSightDeps {
  /** Production: `SensorSubsystem.aiSees` (switch off: always). Absent ⇒ always. */
  sees?: MissileSees;
}

/** May a missile of `ownerId` pick `targetId` as a new target? Absent
 *  `sees` (no sensors wiring): always. O(1), no allocation. */
export function missileMayPick(sees: MissileSees | undefined, ownerId: string, targetId: string): boolean {
  return sees === undefined || sees(ownerId, targetId);
}
