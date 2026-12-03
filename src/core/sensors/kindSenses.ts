/**
 * Sensors: the eye range, radar range and signature of one ship or structure
 * kind. ONE source (#15) for the server's sensor picture (`SensorSubsystem`,
 * which re-exports these) and the client's Command-view fog (`sensorFog.ts`).
 * Lives in core, not shared-types, because the ship radar reads the AI
 * pilot's `engagementProfile`. Guide: docs/architecture/sensors.md.
 */
import { engagementProfile } from '../ai/pilot/engagementProfile.js';
import { signatureFor } from '../../shared-types/combat/lockProfile.js';
import { eyeRangeFor, roleSensorRange } from '../../shared-types/sensors/sensorRanges.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { isCapitalKindId } from '../combat/capitalHits.js';

/** Eye range, radar range and signature of one kind (cached by kind id). */
export interface KindSenses { eye: number; radar: number; sig: number }

/** A ship kind's senses: the eye of its flying view; the radar the AI pilot
 *  brain uses (`HostileDroneBehaviour`: `roleSensorRange(aiRole,
 *  engagementProfile(kind).fireRange)`); its hull radius as signature. */
export function shipSenses(kindId: string): KindSenses {
  const k = getShipKind(kindId);
  return { eye: eyeRangeFor(k), radar: roleSensorRange(k.aiRole, engagementProfile(k).fireRange), sig: signatureFor(k) };
}

/**
 * A structure kind's senses. Structures have no AI role or flying view, so:
 *  - EYE = `eyeRangeFor({ radius })`: the hull-floor view a ship of the same
 *    size would have (~1.4 km for every building; wider only for a footprint
 *    past `HULL_ZOOM_REF_RADIUS`). A base sees what is around it.
 *  - RADAR = `roleSensorRange('capital', weaponRange ?? 0)`: a fixed gun
 *    platform reads like a capital (1.5 × its weapon reach), floored at
 *    `ON_SIGHT_ENGAGE_RANGE` for unarmed buildings, so every base has the
 *    same baseline radar a ship has.
 *  - signature = its bounding radius (`signatureFor`, as lock code uses).
 */
export function structureSenses(kindId: string): KindSenses {
  const k = getStructureKind(kindId);
  return { eye: eyeRangeFor({ radius: k.radius }), radar: roleSensorRange('capital', k.weaponRange ?? 0), sig: k.radius };
}

/**
 * Can sensors hide a ship of this kind from another side? Every kind but a
 * capital (owner pick: capital hulls stay visible until S9). ONE rule (#15)
 * for the client fog (`sensorFogView`) and the server's per-side ship cut
 * (B1, `SideStructureView`), so a capital the client always draws is always
 * sent. An unknown kind is hideable.
 */
export function isSensorHiddenKind(kindId: string | null | undefined): boolean {
  return kindId == null || !isCapitalKindId(kindId);
}
