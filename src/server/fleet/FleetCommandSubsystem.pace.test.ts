/**
 * Formations F1 "Group keeps pace": one Move to several ships of different
 * kinds flies the group at the pace of its slowest ship. Each ship's speed
 * fraction is scaled by (the group's pace / its own top speed), the pace being
 * the slowest mover's no-boost top speed (`makePilotHandling(...).cruiseSpeed`,
 * the speed it holds on thrust alone, #18). A paced ship's fraction is < 1, so
 * the AI pilot never boosts on that Move (`TravelMode.writeGoal` boosts only at
 * full). The factor stays on the ship, so the speed telegraph keeps it; a
 * single-ship Move or a group of one kind is not paced. A group Move's
 * followers (form up, F3) hold their paced slot Move until the group arrives:
 * read it from the status line.
 */
import { describe, it, expect } from 'vitest';
import { FleetCommandSubsystem, type FleetCommandHooks, type FleetPose } from './FleetCommandSubsystem.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { ShipKind } from '../../shared-types/shipKinds/types.js';
import { shipBodyMass } from '../../shared-types/shipScale/tuning.js';
import { makePilotHandling } from '../../core/ai/virtualPilot.js';

const FIGHTER = getShipKind('fighter');
const DESTROYER = getShipKind('destroyer');
const GUNSHIP = getShipKind('gunship');

const handling = (k: ShipKind) => makePilotHandling(k, shipBodyMass(k));

function harness() {
  const owners = new Map<string, string>();
  const poses = new Map<string, FleetPose>();
  const hooks: FleetCommandHooks = {
    ownerOf: (id) => owners.get(id) ?? null,
    readPose: (id, out) => {
      const p = poses.get(id);
      if (!p) return false;
      Object.assign(out, p);
      return true;
    },
  };
  const sys = new FleetCommandSubsystem(hooks, { disabled: false });
  const add = (id: string, kind: ShipKind, x = 0, y = 0): void => {
    owners.set(id, 'alice');
    poses.set(id, { x, y, vx: 0, vy: 0, angle: 0, angvel: 0 });
    sys.attach(id, 'alice', { kind }, { x, y });
  };
  return { sys, add };
}

const speedOf = (sys: FleetCommandSubsystem, id: string): number =>
  (sys.statusFor('alice').find((s) => s.id === id)!.order as { kind: 'move'; speed: number }).speed;

describe('FleetCommandSubsystem — group Move keeps pace (formations F1)', () => {
  it('a mixed fighter + destroyer Move flies both at the destroyer pace', () => {
    const { sys, add } = harness();
    add('f', FIGHTER, 0, 0);
    add('d', DESTROYER, 0, 400);
    sys.applyOrder('alice', ['f', 'd'], { kind: 'move', x: 20000, y: 0 });
    const pace = handling(DESTROYER).cruiseSpeed;
    expect(speedOf(sys, 'f')).toBeCloseTo(pace / FIGHTER.maxSpeed, 9);
    expect(speedOf(sys, 'd')).toBeCloseTo(pace / DESTROYER.maxSpeed, 9);
    // The resulting caps (TravelMode: speedFrac × maxSpeed) are equal.
    expect(speedOf(sys, 'f') * FIGHTER.maxSpeed).toBeCloseTo(speedOf(sys, 'd') * DESTROYER.maxSpeed, 6);
    expect(speedOf(sys, 'f'), 'the fighter is held well back').toBeLessThan(0.5);
  });

  it('the pace uses the no-boost top speed, and no paced ship may boost', () => {
    // A gunship has the lower top speed but the higher thrust-only speed: had
    // anyone kept boost, the boosting ship would race off. Paced fractions < 1
    // keep every pilot off boost; caps meet at the slower sustained speed.
    const { sys, add } = harness();
    add('f', FIGHTER, 0, 0);
    add('g', GUNSHIP, 0, 400);
    sys.applyOrder('alice', ['f', 'g'], { kind: 'move', x: 20000, y: 0 });
    const pace = Math.min(handling(FIGHTER).cruiseSpeed, handling(GUNSHIP).cruiseSpeed);
    expect(speedOf(sys, 'f')).toBeLessThan(1);
    expect(speedOf(sys, 'g')).toBeLessThan(1);
    expect(speedOf(sys, 'f') * FIGHTER.maxSpeed).toBeCloseTo(pace, 6);
    expect(speedOf(sys, 'g') * GUNSHIP.maxSpeed).toBeCloseTo(pace, 6);
  });

  it('setMoveSpeed keeps the pace ratio', () => {
    const { sys, add } = harness();
    add('f', FIGHTER, 0, 0);
    add('d', DESTROYER, 0, 400);
    sys.applyOrder('alice', ['f', 'd'], { kind: 'move', x: 20000, y: 0 });
    const f1 = speedOf(sys, 'f'), d1 = speedOf(sys, 'd');
    sys.setMoveSpeed('alice', ['f', 'd'], 0.5);
    expect(speedOf(sys, 'f')).toBeCloseTo(f1 * 0.5, 9);
    expect(speedOf(sys, 'd')).toBeCloseTo(d1 * 0.5, 9);
    sys.setMoveSpeed('alice', ['f'], 1);
    expect(speedOf(sys, 'f')).toBeCloseTo(f1, 9);
  });

  it('a single ship, a re-issued own Move, or a one-kind group is not paced', () => {
    const { sys, add } = harness();
    add('f', FIGHTER, 0, 0);
    add('f2', FIGHTER, 0, 300);
    add('d', DESTROYER, 0, 400);
    sys.applyOrder('alice', ['f'], { kind: 'move', x: 5000, y: 0, speed: 2 / 3 });
    expect(speedOf(sys, 'f')).toBe(2 / 3);
    sys.applyOrder('alice', ['f', 'f2'], { kind: 'move', x: 5000, y: 0 });
    expect(speedOf(sys, 'f'), 'same kind: full, boost kept').toBe(1);
    expect(speedOf(sys, 'f2')).toBe(1);
    sys.applyOrder('alice', ['f', 'd'], { kind: 'move', x: 5000, y: 0 });
    expect(speedOf(sys, 'f')).toBeLessThan(1);
    sys.applyOrder('alice', ['f'], { kind: 'move', x: 9000, y: 0 });
    expect(speedOf(sys, 'f'), 'own order resets the pace').toBe(1);
    sys.setMoveSpeed('alice', ['f'], 0.5);
    expect(speedOf(sys, 'f')).toBe(0.5);
  });
});
