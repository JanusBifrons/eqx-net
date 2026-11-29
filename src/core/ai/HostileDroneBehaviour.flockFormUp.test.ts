/**
 * Formation slots while the leader HOLDS for the form-up (formations F3,
 * live film 2026-11-28: a battleship's six fighters crawled out at ~45 % of
 * cruise, on a line laid off the battleship's nose, not along the Move).
 * A follower far from its slot closes at its own cruise (no boost), whatever
 * the stopped leader's speed; and a slot carrying the group's travel heading
 * is laid along that heading, not along the near-stopped leader's facing.
 */
import { describe, it, expect } from 'vitest';
import { HostileDroneBehaviour } from './HostileDroneBehaviour.js';
import type { AiEntityPoseOut, AiWorldView, FlockSlotOffset } from '../contracts/IAiBehaviour.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipBodyMass, shipTuning } from '../../shared-types/shipScale/tuning.js';
import { stepKinematic } from './pilotTestKit.js';
import { makePilotHandling } from './virtualPilot.js';
import { CALM_CRUISE_FRAC } from './hostileDroneTuning.js';

const KIND = getShipKind('fighter');
const H = makePilotHandling(KIND, shipBodyMass(KIND));
const SPACING = shipTuning(KIND).flockSeparation;

interface Flown { x: number; y: number; topSpeed: number }

/** A stopped leader at the origin facing `leaderAngle`; the follower, at
 *  rest at (sx, sy), flies `ticks` ticks through the player controls. */
function fly(slot: FlockSlotOffset, leaderAngle: number, sx: number, sy: number, ticks: number): Flown {
  const b = new HostileDroneBehaviour(KIND);
  b.setFlockFollow('leader', ['leader', 'f0'], slot);
  const body = { x: sx, y: sy, vx: 0, vy: 0, angle: 0, angvel: 0 };
  const view: { -readonly [K in keyof AiWorldView]: AiWorldView[K] } = {
    players: [],
    tick: 0,
    dtSec: 1 / 60,
    resolveEntityInto: (id: string, out: AiEntityPoseOut): boolean => {
      if (id !== 'leader') return false;
      out.x = 0; out.y = 0; out.vx = 0; out.vy = 0; out.angle = leaderAngle; out.angvel = 0;
      return true;
    },
  };
  let topSpeed = 0;
  for (let i = 1; i <= ticks; i++) {
    view.tick = i;
    stepKinematic(body, KIND, b.tick({ id: 'f0', ...body }, view));
    topSpeed = Math.max(topSpeed, Math.hypot(body.vx, body.vy));
  }
  return { x: body.x, y: body.y, topSpeed };
}

describe('HostileDroneBehaviour — formation slot while the leader holds (F3)', () => {
  it('a follower far from its slot closes at its own cruise, not the calm 45 %', () => {
    // Leader stopped facing +y; the slot 40 spacings out to its right.
    const r = fly({ along: 0, across: -40 * SPACING }, 0, -10 * SPACING, -10 * SPACING, 900);
    expect(r.topSpeed, 'well above the calm cruise').toBeGreaterThan(H.cruiseSpeed * 0.85);
    expect(r.topSpeed, 'calm cruise was the old crawl').toBeGreaterThan(H.cruiseSpeed * CALM_CRUISE_FRAC * 1.5);
    expect(r.topSpeed, 'never past the top speed').toBeLessThanOrEqual(H.maxSpeed * 1.01);
  });

  it('a slot with the travel heading is laid along it, not off the stopped leader\'s nose', () => {
    // Leader faces EAST (forward +x) but the group travels NORTH (heading 0,
    // forward +y): "left" is -x, so the slot is west of the leader, not north.
    const slot: FlockSlotOffset = { along: 0, across: 4 * SPACING, heading: 0 };
    const r = fly(slot, -Math.PI / 2, 0, -SPACING, 1200);
    expect(Math.hypot(r.x + 4 * SPACING, r.y), 'on the heading-frame slot (west)').toBeLessThan(SPACING);
  });

  it('with no heading the slot keeps the stopped leader\'s facing (unchanged)', () => {
    const r = fly({ along: 0, across: 4 * SPACING }, -Math.PI / 2, 0, -SPACING, 1200);
    expect(Math.hypot(r.x, r.y - 4 * SPACING), 'on the facing-frame slot (north)').toBeLessThan(SPACING);
  });
});
