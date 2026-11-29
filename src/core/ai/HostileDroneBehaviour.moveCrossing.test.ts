/**
 * Plan steering-and-formations S5 (owner report 2026-11-28: "the steering is
 * absolutely diabolical"): capitals avoid too. Two ships on Moves whose
 * straight lines cross at the same moment must not meet; a smaller ship
 * yields to a bigger one, which holds its line.
 */
import { describe, it, expect } from 'vitest';
import { HostileDroneBehaviour } from './HostileDroneBehaviour.js';
import { getShipKind, type ShipKind } from '../../shared-types/shipKinds.js';
import { stepKinematic, type KinematicBody } from './pilotTestKit.js';
import type { AiWorldView, IAiNeighbourQuery } from '../contracts/IAiBehaviour.js';
import { TRAVEL_ARRIVED } from './hostileDroneTuning.js';

/** A live ship index over `pts` (each with its kind's radius). */
function ships(pts: KinematicBody[], ids: string[], kinds: ShipKind[]): IAiNeighbourQuery {
  return {
    get count() { return pts.length; },
    queryNeighbours: (x, y, r, maxK, out, excludeId, bySurface) => {
      let n = 0;
      for (let i = 0; i < pts.length && n < maxK && n < out.length; i++) {
        if (ids[i] === excludeId) continue;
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

interface Run { minD: number; done: [boolean, boolean]; maxOff: [number, number] }

/** Ticks a lone `k` takes from rest to fly `d` along its Move line. */
function soloTicks(k: ShipKind, d: number): number {
  const s: KinematicBody = { x: 0, y: -d, vx: 0, vy: 0, angle: 0, angvel: 0 };
  const b = new HostileDroneBehaviour(k);
  b.setTravel(0, d);
  for (let t = 1; t <= 600 * 60; t++) {
    stepKinematic(s, k, b.tick({ id: 's', ...s }, { players: [], tick: t, dtSec: 1 / 60 }));
    if (s.y >= 0) return t;
  }
  return Infinity;
}

/** A flies west→east along y = 0, B south→north along x = 0, each from `d`
 *  out at rest; B starts late so both reach the crossing on the same tick. */
function cross(A: ShipKind, B: ShipKind, dA: number, dB: number): Run {
  const delayB = soloTicks(A, dA) - soloTicks(B, dB);
  const a: KinematicBody = { x: -dA, y: 0, vx: 0, vy: 0, angle: -Math.PI / 2, angvel: 0 };
  const b: KinematicBody = { x: 0, y: -dB, vx: 0, vy: 0, angle: 0, angvel: 0 };
  const ba = new HostileDroneBehaviour(A), bb = new HostileDroneBehaviour(B);
  ba.setTravel(dA, 0);
  if (delayB <= 0) bb.setTravel(0, dB);
  const nb = ships([a, b], ['a', 'b'], [A, B]);
  const run: Run = { minD: Infinity, done: [false, false], maxOff: [0, 0] };
  for (let t = 1; t <= 400 * 60 && !(run.done[0] && run.done[1]); t++) {
    if (t === delayB) bb.setTravel(0, dB);
    const view: AiWorldView = { players: [], tick: t, dtSec: 1 / 60, neighbours: nb };
    stepKinematic(a, A, ba.tick({ id: 'a', ...a }, view));
    // B waits at rest for its start (an idle brain wanders).
    if (t >= delayB) stepKinematic(b, B, bb.tick({ id: 'b', ...b }, view));
    run.minD = Math.min(run.minD, Math.hypot(a.x - b.x, a.y - b.y));
    run.maxOff[0] = Math.max(run.maxOff[0], Math.abs(a.y));
    run.maxOff[1] = Math.max(run.maxOff[1], Math.abs(b.x));
    run.done = [ba.getTravelState() === TRAVEL_ARRIVED, bb.getTravelState() === TRAVEL_ARRIVED];
  }
  return run;
}

const DESTROYER = getShipKind('destroyer');
const BATTLESHIP = getShipKind('battleship');
const FIGHTER = getShipKind('fighter');

describe('Move: ships on crossing Moves never meet', () => {
  it('two destroyers whose lines cross at the same moment pass clear and both arrive', () => {
    const d = 10 * DESTROYER.radius;
    const r = cross(DESTROYER, DESTROYER, d, d);
    const msg = JSON.stringify(r);
    expect(r.minD, msg).toBeGreaterThan(2 * DESTROYER.radius);
    expect(r.done, msg).toEqual([true, true]);
  });

  it('a fighter crossing a battleship yields; the battleship holds its line', () => {
    const d = 8 * BATTLESHIP.radius;
    const r = cross(BATTLESHIP, FIGHTER, d, d);
    const msg = JSON.stringify(r);
    expect(r.minD, msg).toBeGreaterThan(BATTLESHIP.radius + FIGHTER.radius);
    expect(r.maxOff[0], `battleship off its line: ${msg}`).toBeLessThan(0.1 * BATTLESHIP.radius);
    expect(r.done, msg).toEqual([true, true]);
  });
});
