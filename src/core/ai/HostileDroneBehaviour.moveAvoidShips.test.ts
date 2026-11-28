/**
 * Owner report 2026-11-28 (battle rooms): "move a fighter from left to right
 * and it crashes into the side of a battleship between it and the point; it
 * will not steer round it". And: "select a group of capitals, give a Move,
 * they just don't do anything".
 *
 * Every owner Move flies the brain's shared fly-to (`pilot/moveTo.ts`). It
 * must steer round a ship on its line the way it steers round a wreck piece,
 * and a capital must fly to a spot it was sent to even when that spot is
 * close (inside its old 1.5-radius "arrived" band).
 */
import { describe, it, expect } from 'vitest';
import { HostileDroneBehaviour } from './HostileDroneBehaviour.js';
import { getShipKind, type ShipKind } from '../../shared-types/shipKinds.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import { stepKinematic, type KinematicBody } from './pilotTestKit.js';
import type { AiWorldView, IAiNeighbourQuery } from '../contracts/IAiBehaviour.js';
import { TRAVEL_ARRIVED } from './hostileDroneTuning.js';

/** A ship index over `pts` (each with its own radius; capital flag by kind). */
function ships(pts: KinematicBody[], ids: string[], kinds: ShipKind[]): IAiNeighbourQuery {
  return {
    get count() { return pts.length; },
    queryNeighbours: (x, y, r, maxK, out, excludeId, bySurface) => {
      let n = 0;
      for (let i = 0; i < pts.length && n < maxK && n < out.length; i++) {
        if (ids[i] === excludeId) continue;
        // As the room grid: `bySurface` ranges by the distance to the hull circle.
        if (Math.hypot(pts[i]!.x - x, pts[i]!.y - y) - (bySurface ? kinds[i]!.radius : 0) <= r) out[n++] = i;
      }
      return n;
    },
    idAt: (i) => ids[i]!, xAt: (i) => pts[i]!.x, yAt: (i) => pts[i]!.y,
    vxAt: (i) => pts[i]!.vx, vyAt: (i) => pts[i]!.vy,
    radiusAt: (i) => kinds[i]!.radius, sideAt: () => '', isPilotAt: () => true,
    isCapitalAt: (i) => kinds[i]!.sizeClass === 'capital',
  };
}

const FIGHTER = getShipKind('fighter');
const BATTLESHIP = getShipKind('battleship');

const CASES: readonly [string, ShipKind, ShipKind, number][] = [
  ['a fighter', FIGHTER, BATTLESHIP, 0],
  ['a fighter (line off-centre)', FIGHTER, BATTLESHIP, 0.4],
  ['a fighter', FIGHTER, getShipKind('destroyer'), 0],
  ['a destroyer', getShipKind('destroyer'), BATTLESHIP, 0],
];

describe('Move: steer round a ship in the way', () => {
  for (const [who, MOVER, PARKED, off] of CASES) it(`${who} sent past a parked ${PARKED.id} goes round it, never into it, and arrives`, () => {
    const R = PARKED.radius;
    // Parked ship at the origin, nose north; the mover well left of it,
    // ordered well right of it: the straight line runs through it.
    const bs: KinematicBody = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
    const f: KinematicBody = { x: -3 * R - 3 * MOVER.radius, y: off * R, vx: 0, vy: 0, angle: -Math.PI / 2, angvel: 0 };
    const goalX = 3 * R + 3 * MOVER.radius;
    const b = new HostileDroneBehaviour(MOVER);
    b.setTravel(goalX, off * R);
    const nb = ships([bs], ['bs'], [PARKED]);
    let minD = Infinity;
    let t = 1;
    for (; t <= 300 * 60; t++) {
      const view: AiWorldView = { players: [], tick: t, dtSec: 1 / 60, neighbours: nb };
      stepKinematic(f, MOVER, b.tick({ id: 'f', ...f }, view));
      minD = Math.min(minD, Math.hypot(f.x - bs.x, f.y - bs.y));
      if (b.getTravelState() === TRAVEL_ARRIVED) break;
    }
    const msg = `minD=${minD.toFixed(0)} R=${R} t=${(t / 60).toFixed(1)}s end=(${f.x.toFixed(0)},${f.y.toFixed(0)}) state=${b.getTravelState()}`;
    // Never inside the parked ship's bounding circle plus its own hull.
    expect(minD, msg).toBeGreaterThan(R + MOVER.radius);
    expect(b.getTravelState(), msg).toBe(TRAVEL_ARRIVED);
    expect(Math.hypot(f.x - goalX, f.y - off * R), msg).toBeLessThan(shipTuning(MOVER).moveArrive);
    if (process.env.TRACE) console.log(msg);
  });
});

describe('Move: a capital flies to a near spot', () => {
  for (const [label, dx, dy] of [['ahead', 0, 0.8], ['beside', 0.8, 0]] as const) {
    it(`a battleship sent ${label} by 0.8 hull radii moves there and settles on it`, () => {
      const R = BATTLESHIP.radius;
      const s: KinematicBody = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
      const tx = dx * R, ty = dy * R;
      const b = new HostileDroneBehaviour(BATTLESHIP);
      b.setTravel(tx, ty);
      for (let t = 1; t <= 180 * 60; t++) {
        stepKinematic(s, BATTLESHIP, b.tick({ id: 's', ...s }, { players: [], tick: t, dtSec: 1 / 60 }));
      }
      const err = Math.hypot(s.x - tx, s.y - ty);
      const msg = `err=${err.toFixed(0)} R=${R} end=(${s.x.toFixed(0)},${s.y.toFixed(0)}) v=${Math.hypot(s.vx, s.vy).toFixed(1)}`;
      // Closer to the spot than a fifth of a hull radius (it started 0.8 R off).
      expect(err, msg).toBeLessThan(0.2 * R);
    });
  }
});
