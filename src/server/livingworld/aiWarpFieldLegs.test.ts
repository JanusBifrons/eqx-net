/**
 * A warped leg into a rock-field sector: the warp stops at the field's near
 * side (a warp never crosses rock), and the ship flies the rest. In 10×
 * sectors that rest is 90–275 km (g-7-12: 152 km to its core from every
 * side), far past the old flat 50 km flying allowance, so a convoy hauler in a
 * loaded sector ran out of leg time ~110 km from its base and traded from
 * there (C8 stills, 2026-12-04). The budget and the sleeping-sector travel
 * time now count the real flight in from the near side.
 */
import { describe, expect, it } from 'vitest';
import { WARP_SPEED } from '../../core/physics/warpDrive.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { AI_WARP_FLY_BUDGET_CAP, AI_WARP_WINDUP_S, aiLegBudgetMs, aiLegTravelMs, aiWarpFieldShort } from './aiWarpLegs.js';

const KEY = 'g-7-12';
const FROM = { x: 1_500_000, y: 0 };
const CORE = { x: 0, y: 0 };
const dist = Math.hypot(FROM.x - CORE.x, FROM.y - CORE.y);

describe('a warped leg into a rock field (bigger sectors)', () => {
  it('the warp stops at the field\'s near side, far past the old flying allowance', () => {
    const short = aiWarpFieldShort(KEY, 'trader-hauler', FROM.x, FROM.y, CORE.x, CORE.y);
    expect(short).toBeGreaterThan(2 * AI_WARP_FLY_BUDGET_CAP);
    expect(short).toBeLessThan(dist);
  });

  it('the leg budget covers flying in from the near side', () => {
    const short = aiWarpFieldShort(KEY, 'trader-hauler', FROM.x, FROM.y, CORE.x, CORE.y);
    const budget = aiLegBudgetMs('trader-hauler', dist, 200, short);
    expect(budget).toBeGreaterThanOrEqual((AI_WARP_WINDUP_S + dist / WARP_SPEED + short / 200) * 1000);
  });

  it('a sleeping sector takes as long as the flight in, not a straight warp', () => {
    const short = aiWarpFieldShort(KEY, 'trader-hauler', FROM.x, FROM.y, CORE.x, CORE.y);
    const straight = aiLegTravelMs('trader-hauler', dist);
    expect(aiLegTravelMs('trader-hauler', dist, short) - straight).toBeCloseTo((short / getShipKind('trader-hauler').maxSpeed) * 1000, 0);
  });

  it('no field (an unknown or open sector) or a clear line: nothing extra', () => {
    expect(aiWarpFieldShort('no-such-sector', 'trader-hauler', FROM.x, FROM.y, CORE.x, CORE.y)).toBe(0);
    expect(aiWarpFieldShort(null, 'trader-hauler', FROM.x, FROM.y, CORE.x, CORE.y)).toBe(0);
    expect(aiLegBudgetMs('trader-hauler', dist, 200, 0)).toBe(aiLegBudgetMs('trader-hauler', dist, 200));
  });
});
