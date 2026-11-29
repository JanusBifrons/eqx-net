/**
 * Formation slots for flock followers (formations F2b): a follower given a
 * slot holds it beside the MOVING leader (the offset turned into the
 * leader's travel frame) and flies the leader's velocity, through a 90° turn,
 * instead of herding into the cohesion blob round the leader.
 */
import { describe, it, expect } from 'vitest';
import { HostileDroneBehaviour } from './HostileDroneBehaviour.js';
import type { AiEntityPoseOut, AiWorldView, FlockSlotOffset } from '../contracts/IAiBehaviour.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipBodyMass, shipTuning } from '../../shared-types/shipScale/tuning.js';
import { stepKinematic } from './pilotTestKit.js';
import { makePilotHandling } from './virtualPilot.js';
import { CALM_CRUISE_FRAC, LEADER_CRUISE_THROTTLE } from './hostileDroneTuning.js';
import { formationSlotPoint, makeFormationSlotPoint } from './flocking.js';

const KIND = getShipKind('fighter');
const H = makePilotHandling(KIND, shipBodyMass(KIND));
/** The pack leader's throttled cruise. */
const LEADER_SPEED = H.cruiseSpeed * CALM_CRUISE_FRAC * LEADER_CRUISE_THROTTLE;
const SPACING = shipTuning(KIND).flockSeparation;
/** Wedge rank 2, left arm (as `formationSlotOffset(3, …)`): far enough off
 *  the leader's line that the old cohesion pack cannot sit on it by chance. */
const SLOT: FlockSlotOffset = { along: -2 * SPACING * Math.SQRT1_2, across: 2 * SPACING * Math.SQRT1_2 };

interface Run { errStraight: number; errTurned: number; relSpeed: number }

/** Leader cruises +y, turns 90° right to +x over 90 ticks, cruises on;
 *  the follower flies through the player controls (`stepKinematic`). */
function fly(slot: FlockSlotOffset | undefined): Run {
  const b = new HostileDroneBehaviour(KIND);
  b.setFlockFollow('leader', ['leader', 'f0'], slot);
  const lead = { x: 0, y: 0, vx: 0, vy: LEADER_SPEED, angle: 0 };
  const body = { x: -400, y: -600, vx: 0, vy: 0, angle: 0, angvel: 0 };
  let tick = 0;
  const view: { -readonly [K in keyof AiWorldView]: AiWorldView[K] } = {
    players: [],
    tick: 0,
    dtSec: 1 / 60,
    resolveEntityInto: (id: string, out: AiEntityPoseOut): boolean => {
      if (id !== 'leader') return false;
      out.x = lead.x; out.y = lead.y; out.vx = lead.vx; out.vy = lead.vy; out.angle = lead.angle; out.angvel = 0;
      return true;
    },
  };
  const p = makeFormationSlotPoint();
  const err = (): number => {
    formationSlotPoint(lead.x, lead.y, lead.vx, lead.vy, lead.angle, SLOT.along, SLOT.across, 0, p);
    return Math.hypot(body.x - p.x, body.y - p.y);
  };
  const step = (n: number, turnPerTick: number): void => {
    for (let i = 0; i < n; i++) {
      lead.angle += turnPerTick;
      lead.vx = -Math.sin(lead.angle) * LEADER_SPEED;
      lead.vy = Math.cos(lead.angle) * LEADER_SPEED;
      lead.x += lead.vx / 60; lead.y += lead.vy / 60;
      view.tick = ++tick;
      stepKinematic(body, KIND, b.tick({ id: 'f0', ...body }, view));
    }
  };
  step(900, 0);
  const errStraight = err();
  step(90, -Math.PI / 2 / 90);
  step(900, 0);
  const errTurned = err();
  const relSpeed = Math.hypot(body.vx - lead.vx, body.vy - lead.vy);
  return { errStraight, errTurned, relSpeed };
}

describe('HostileDroneBehaviour — flock follower formation slots (F2b)', () => {
  it('holds its slot beside a cruising leader, and again after a 90° turn', () => {
    const r = fly(SLOT);
    expect(r.errStraight).toBeLessThan(SPACING);
    expect(r.errTurned).toBeLessThan(SPACING);
  });

  it('moves WITH the leader (matches its velocity in the slot)', () => {
    const r = fly(SLOT);
    expect(r.relSpeed).toBeLessThan(LEADER_SPEED * 0.5);
  });

  it('is not the old cohesion pack: without a slot it sits nowhere near it', () => {
    const r = fly(undefined);
    expect(r.errTurned).toBeGreaterThan(SPACING);
  });

  it('the slot turns with the leader: right turn puts the left slot ahead-left of +x travel', () => {
    const p = makeFormationSlotPoint();
    // Leader at the origin moving +x: left = +y, behind = -x.
    formationSlotPoint(0, 0, LEADER_SPEED, 0, 0, SLOT.along, SLOT.across, 0, p);
    expect(p.x).toBeCloseTo(SLOT.along, 6);
    expect(p.y).toBeCloseTo(SLOT.across, 6);
    // Slower than the heading floor: laid out along its facing (+y) instead.
    formationSlotPoint(0, 0, 1e-3, 0, 0, SLOT.along, SLOT.across, 1, p);
    expect(p.x).toBeCloseTo(-SLOT.across, 6);
    expect(p.y).toBeCloseTo(SLOT.along, 6);
  });
});
