/**
 * Formations F3: when a group Move forms up at all (`formUpFits`), who leads
 * a line of equals, and what the leader waits for (`formUpGap`). From the
 * 6-destroyer group Move (`ownedShipsGroupMove`): destroyers turn ~1°/s, a
 * 9 km turning radius at cruise, so a 10 km Move gives them no room to turn
 * into a wedge and back; they fly straight to their slots instead.
 */
import { describe, it, expect } from 'vitest';
import { FleetCommandSubsystem, type FleetCommandHooks, type FleetPose } from './FleetCommandSubsystem.js';
import { formUpGap } from './fleetFormUp.js';
import { FORM_UP_TURN_LEG_MUL } from '../../core/ai/hostileDroneTuning.js';
import { makePilotHandling, pilotTurnRadius } from '../../core/ai/virtualPilot.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { ShipKind } from '../../shared-types/shipKinds/types.js';
import { shipBodyMass, shipTuning } from '../../shared-types/shipScale/tuning.js';

const FIGHTER = getShipKind('fighter');
const DESTROYER = getShipKind('destroyer');
const turnR = (k: ShipKind): number => pilotTurnRadius(makePilotHandling(k, shipBodyMass(k)));

function harness(kind: ShipKind, xs: readonly number[]) {
  const poses = new Map<string, FleetPose>();
  const hooks: FleetCommandHooks = {
    ownerOf: (id) => (poses.has(id) ? 'alice' : null),
    readPose: (id, out) => {
      const p = poses.get(id);
      if (!p) return false;
      Object.assign(out, p);
      return true;
    },
  };
  const sys = new FleetCommandSubsystem(hooks, { disabled: false, now: () => 0 });
  const ids = xs.map((x, i) => {
    const id = `s${i}`;
    poses.set(id, { x, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 }); // all face +y, the Move's way
    sys.attach(id, 'alice', { kind }, { x, y: 0 });
    return id;
  });
  return { sys, poses, ids };
}

/** Six abreast, `spacing` apart, centred on x = 0. */
const line = (spacing: number): number[] => [0, 1, 2, 3, 4, 5].map((i) => (i - 2.5) * spacing);

describe('formUpFits: a Move forms up only if the followers can turn into it', () => {
  it('six destroyers on a Move shorter than two turning radii fly straight to their slots (no temporary squad)', () => {
    const r = turnR(DESTROYER), sep = shipTuning(DESTROYER).flockSeparation;
    const goalY = 0.8 * FORM_UP_TURN_LEG_MUL * r;
    expect(goalY, 'the test Move is short against the turn').toBeLessThan(FORM_UP_TURN_LEG_MUL * r);
    const h = harness(DESTROYER, line(sep * 1.4));
    h.sys.applyOrder('alice', h.ids, { kind: 'move', x: 0, y: goalY });
    for (const id of h.ids) {
      expect(h.sys.squadOf(id), id).toBeNull();
      expect(h.sys.ordersOf(id)!.order?.kind, `${id} has its own Move`).toBe('move');
    }
  });

  it('the same six on a long Move form up', () => {
    const r = turnR(DESTROYER), sep = shipTuning(DESTROYER).flockSeparation;
    const h = harness(DESTROYER, line(sep * 1.4));
    h.sys.applyOrder('alice', h.ids, { kind: 'move', x: 0, y: 3 * FORM_UP_TURN_LEG_MUL * r });
    expect(h.sys.squadOf(h.ids[0]!)).not.toBeNull();
  });

  it('fighters (a turning radius of tens of units) form up on a short Move', () => {
    const h = harness(FIGHTER, line(shipTuning(FIGHTER).flockSeparation));
    h.sys.applyOrder('alice', h.ids, { kind: 'move', x: 0, y: 3000 });
    expect(h.sys.squadOf(h.ids[0]!)).not.toBeNull();
  });

  it('a line of equals is not led by its end ship: the lead goes to the one the spread gave the goal slot', () => {
    const r = turnR(DESTROYER), sep = shipTuning(DESTROYER).flockSeparation;
    const h = harness(DESTROYER, line(sep * 1.4));
    h.sys.applyOrder('alice', h.ids, { kind: 'move', x: 0, y: 3 * FORM_UP_TURN_LEG_MUL * r });
    const lead = h.sys.squadOf(h.ids[0]!)!.leaderId;
    expect(lead).not.toBe(h.ids[0]);
    expect(lead).not.toBe(h.ids[5]);
  });
});

describe('formUpGap: what the leader waits for', () => {
  /** Leader at the origin facing +y (the travel heading, 0); its one
   *  follower at (across, along) from it. */
  function gapWith(along: number, across: number): number {
    const h = harness(FIGHTER, [0, -300]);
    h.sys.applyOrder('alice', h.ids, { kind: 'move', x: 0, y: 100 * turnR(FIGHTER) });
    const sq = h.sys.squadOf(h.ids[0]!)!;
    const lead = sq.leaderId, other = sq.memberIds.find((m) => m !== lead)!;
    const sep = shipTuning(FIGHTER).flockSeparation;
    const byId = new Map([[lead, { spacing: sep }], [other, { spacing: sep }]]) as unknown as Parameters<typeof formUpGap>[2];
    h.poses.set(lead, { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 });
    h.poses.set(other, { x: across, y: along, vx: 0, vy: 0, angle: 0, angvel: 0 });
    const read = (id: string, out: FleetPose): boolean => { Object.assign(out, h.poses.get(id)!); return true; };
    const lp: FleetPose = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 }, p: FleetPose = { ...lp };
    return formUpGap(sq.memberIds, lead, byId, read, lp, p, sq.shape, 0);
  }

  it('ahead of its slot only the sideways error counts; behind it, the whole distance', () => {
    const ahead = gapWith(5000, 0), farAhead = gapWith(9000, 0);
    expect(farAhead, 'how far ahead does not matter').toBeCloseTo(ahead, 6);
    expect(gapWith(-5000, 0), 'behind: the distance counts').toBeGreaterThan(ahead + 1000);
  });
});
