/**
 * `HullDetour.clearSlot`: a formation slot inside a parked hull (a wedge slot
 * swept across the owner's battleship, `ownedShipsMoveRoundShip`) moves out
 * to the blocking clearance; `plan` skips a hull holding the goal, so the
 * follower flew straight into it.
 */
import { describe, it, expect } from 'vitest';
import { HullDetour } from './hullDetour.js';
import type { AiEntity, IAiNeighbourQuery } from '../../contracts/IAiBehaviour.js';
import { getShipKind } from '../../../shared-types/shipKinds.js';
import { MOVE_DETOUR_CLEAR_MUL } from '../hostileDroneTuning.js';

const FIGHTER = getShipKind('fighter');
const BATTLESHIP = getShipKind('battleship');
const PAD = 0;

/** One parked battleship at the origin, moving at (vx, 0). */
function oneHull(vx = 0): IAiNeighbourQuery {
  return {
    count: 1,
    queryNeighbours(x, y, r, _k, out, excludeId, bySurface) {
      if (excludeId === 'b') return 0;
      const d = Math.hypot(x, y) - (bySurface ? BATTLESHIP.radius : 0);
      if (d > r) return 0;
      out[0] = 0;
      return 1;
    },
    idAt: () => 'b', xAt: () => 0, yAt: () => 0, vxAt: () => vx, vyAt: () => 0,
    radiusAt: () => BATTLESHIP.radius, sideAt: () => 'alice', isPilotAt: () => true, isCapitalAt: () => false,
  };
}

const SELF: AiEntity = { id: 'f', x: -3 * BATTLESHIP.radius, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
const CONTACT = FIGHTER.radius + BATTLESHIP.radius + 2 * PAD;

describe('HullDetour.clearSlot', () => {
  it('a slot inside the hull moves out along the ray from its centre, to the blocking clearance', () => {
    const d = new HullDetour(FIGHTER.radius, PAD);
    expect(d.clearSlot(SELF, 0, 0.5 * BATTLESHIP.radius, 300, oneHull())).toBe(true);
    expect(d.slotX).toBeCloseTo(0, 6);
    expect(d.slotY).toBeCloseTo(CONTACT * MOVE_DETOUR_CLEAR_MUL, 6);
  });

  it('a slot on the hull centre moves out toward the ship', () => {
    const d = new HullDetour(FIGHTER.radius, PAD);
    expect(d.clearSlot(SELF, 0, 0, 300, oneHull())).toBe(true);
    expect(d.slotX).toBeCloseTo(-CONTACT * MOVE_DETOUR_CLEAR_MUL, 6);
  });

  it('a slot clear of the hull, or a hull under way, is left alone', () => {
    const d = new HullDetour(FIGHTER.radius, PAD);
    expect(d.clearSlot(SELF, 0, 1.01 * CONTACT, 300, oneHull())).toBe(false);
    expect(d.clearSlot(SELF, 0, 0.5 * BATTLESHIP.radius, 300, oneHull(300))).toBe(false);
  });
});
