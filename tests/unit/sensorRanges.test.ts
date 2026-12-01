/**
 * Sensors S0: one shared source for the radar range (moved from
 * `roleProfiles.ts`), the eye range and the signature-scaled detection check.
 */
import { describe, expect, it } from 'vitest';
import {
  detectionRange,
  detects,
  detectsSq,
  EYE_VIEW_HALF_PX,
  eyeRangeFor,
  ON_SIGHT_ENGAGE_RANGE,
  REFERENCE_SIGNATURE,
  ROLE_SENSOR_RANGE_MUL,
  roleSensorRange,
} from '../../src/shared-types/sensors/sensorRanges.js';
import { ON_SIGHT_ENGAGE_RANGE as ALLEGIANCE_FLOOR } from '../../src/shared-types/allegiances.js';
import { ROLE_PROFILES, roleSensorRange as roleSensorRangeViaProfiles } from '../../src/core/ai/tactics/roleProfiles.js';
import { FIGHTER, SHIP_KINDS_LIST } from '../../src/shared-types/shipKinds.js';
import { AI_ROLES } from '../../src/shared-types/shipKinds/types.js';
import { signatureFor } from '../../src/shared-types/combat/lockProfile.js';
import { GAMEPLAY_MIN_ZOOM, gunneryViewHalfExtent, hullZoomFactor, zoomFloorForView } from '../../src/shared-types/shipScale/tuning.js';

/** The per-role multipliers `roleProfiles.ts` held before the move. */
const OLD_MUL: Record<string, number> = {
  scout: 5, interceptor: 4, fighter: 3.5, gunship: 3, missileBoat: 2, capital: 1.5, robot: 3.5, civilian: 2,
};

/** The pre-move implementation, verbatim, for the parity check. */
function oldRoleSensorRange(role: string, fireRange: number): number {
  const r = OLD_MUL[role]! * fireRange;
  return r > 1600 ? r : 1600;
}

describe('radar range (moved, one implementation)', () => {
  it('roleProfiles re-exports the shared function itself', () => {
    expect(roleSensorRangeViaProfiles).toBe(roleSensorRange);
  });

  it('keeps the floor and every role multiplier', () => {
    expect(ON_SIGHT_ENGAGE_RANGE).toBe(ALLEGIANCE_FLOOR);
    expect(ON_SIGHT_ENGAGE_RANGE).toBe(1600);
    for (const r of AI_ROLES) {
      expect(ROLE_SENSOR_RANGE_MUL[r], r).toBe(OLD_MUL[r]);
      expect(ROLE_PROFILES[r].sensorRangeMul, r).toBe(ROLE_SENSOR_RANGE_MUL[r]);
    }
  });

  it('gives the same result as before for every role over a range of fire ranges', () => {
    for (const r of AI_ROLES) {
      for (const fire of [0, 10, 200, 400, 457.1, 800, 1600, 5000, 30000]) {
        expect(roleSensorRange(r, fire), `${r} @ ${fire}`).toBe(oldRoleSensorRange(r, fire));
      }
    }
  });
});

describe('eye range', () => {
  it('is > 0 for every hull kind, and capitals see at least as far as every sub-cap', () => {
    let maxSub = 0;
    let minCap = Infinity;
    for (const k of SHIP_KINDS_LIST) {
      for (const mode of ['real', 'legacy'] as const) {
        const e = eyeRangeFor(k, mode);
        expect(e, `${k.id} ${mode}`).toBeGreaterThan(0);
        expect(Number.isFinite(e), k.id).toBe(true);
      }
      const e = eyeRangeFor(k);
      if (k.sizeClass === 'capital') minCap = Math.min(minCap, e);
      else maxSub = Math.max(maxSub, e);
    }
    expect(minCap).toBeGreaterThanOrEqual(maxSub);
  });

  it('is the circle the flying view fits at the zoom-out floor on the reference phone', () => {
    // Pixel 7 sideways: 915 × 412 CSS px. The circle that fits = short half ÷ floor.
    for (const k of SHIP_KINDS_LIST) {
      for (const mode of ['real', 'legacy'] as const) {
        const floor = zoomFloorForView(k, 915, 412, mode);
        expect(eyeRangeFor(k, mode), `${k.id} ${mode}`).toBeCloseTo(EYE_VIEW_HALF_PX / floor, 6);
      }
    }
  });

  it('unarmed / sub-cap hulls use the hull floor; real-mode capitals their gun reach when further', () => {
    for (const k of SHIP_KINDS_LIST) {
      const hull = (EYE_VIEW_HALF_PX * hullZoomFactor(k)) / GAMEPLAY_MIN_ZOOM;
      expect(eyeRangeFor(k, 'legacy'), k.id).toBeCloseTo(hull, 6);
      expect(eyeRangeFor(k, 'real'), k.id).toBeCloseTo(Math.max(hull, gunneryViewHalfExtent(k, 'real')), 6);
    }
  });
});

describe('detects', () => {
  it('reference signature is the fighter, so a fighter is seen at exactly the range', () => {
    expect(REFERENCE_SIGNATURE).toBe(signatureFor(FIGHTER));
    expect(detectionRange(1000, REFERENCE_SIGNATURE)).toBe(1000);
  });

  it('is inclusive at the edge and false just past it', () => {
    const s = REFERENCE_SIGNATURE;
    expect(detects(1000, s, 0)).toBe(true);
    expect(detects(1000, s, 1000)).toBe(true);
    expect(detects(1000, s, 1000.001)).toBe(false);
    expect(detectsSq(1000, s, 1000 * 1000)).toBe(true);
    expect(detectsSq(1000, s, 1000 * 1000 + 1)).toBe(false);
  });

  it('scales the range linearly with signature', () => {
    const s = REFERENCE_SIGNATURE;
    expect(detects(1000, 2 * s, 1999)).toBe(true);
    expect(detects(1000, 2 * s, 2001)).toBe(false);
    expect(detects(1000, s / 2, 499)).toBe(true);
    expect(detects(1000, s / 2, 501)).toBe(false);
    expect(detectionRange(1000, 0)).toBe(0);
  });

  it('detectsSq agrees with detects', () => {
    for (const sig of [REFERENCE_SIGNATURE / 3, REFERENCE_SIGNATURE, REFERENCE_SIGNATURE * 7]) {
      for (const d of [0, 100, 333.3, 1000, 2500, 7000, 9000]) {
        expect(detectsSq(1000, sig, d * d), `${sig} ${d}`).toBe(detects(1000, sig, d));
      }
    }
  });
});
