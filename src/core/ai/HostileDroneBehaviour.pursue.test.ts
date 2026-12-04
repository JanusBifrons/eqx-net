/**
 * Sensors S7d: chase a ship that slipped away (`modes/pursueMode.ts`).
 * Guide: docs/architecture/sensors.md "S7d chase".
 *
 * The pick sees only SEEN contacts (S7a). When the body target fades, the
 * pilot flies to the spot its side last SAW it at (`view.lastKnown`, the
 * client ghost's spot), never its live pose, searches a little there and
 * gives up. Stance, hold fire, guard post, follower, capital and morale rules
 * (owner 2026-12-04). Driven through the kinematic model of `applyShipInput`.
 */
import { describe, expect, it } from 'vitest';
import { HostileDroneBehaviour } from './HostileDroneBehaviour.js';
import { getShipKind, type ShipKind } from '../../shared-types/shipKinds.js';
import type { AiEntity, AiSwarmView, AiWorldView, IAiNeighbourQuery } from '../contracts/IAiBehaviour.js';
import { stepKinematic } from './pilotTestKit.js';
import { MORALE_OUTCOME, type MoraleOutcome } from './tactics/morale.js';
import { PURSUE_BROADSIDE_REACH_FRAC, PURSUE_LEG_SENSOR_MUL } from './hostileDroneTuning.js';

type Mut<T> = { -readonly [K in keyof T]: T[K] };
type Body = Mut<AiEntity> & { angvel: number };

const FIGHTER = getShipKind('fighter');
const OWNER = 'owner-1';

/** One rig: an owned ship, robot `r1` (and optionally `r2`), and a sensor
 *  picture the test drives (`seen`, `spot`). */
interface Rig {
  b: HostileDroneBehaviour;
  self: Body;
  kind: ShipKind;
  view: Mut<AiWorldView>;
  robots: Mut<AiSwarmView>[];
  /** Contacts the side SEES now. */
  seen: Set<string>;
  /** Contacts FADING now, with their last-seen spot. */
  fading: Map<string, { x: number; y: number }>;
  tick: number;
}

function rig(kind: ShipKind = FIGHTER, robots: Array<[string, number, number]> = [['r1', 1200, 600]], lastKnown = true): Rig {
  const b = new HostileDroneBehaviour(kind, { side: 'players', ownerId: OWNER });
  const r: Rig = {
    b, kind, self: { id: 'own-1', x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 },
    robots: robots.map(([id, x, y]) => ({ id, x, y, vx: 0, vy: 0, allegiance: 'robots' })),
    seen: new Set(robots.map(([id]) => id)), fading: new Map(), tick: 100,
    view: { players: [], tick: 0, dtSec: 1 / 60 },
  };
  r.view.swarms = r.robots;
  r.view.sees = (_o, t) => !t.startsWith('r') || r.seen.has(t);
  if (lastKnown) {
    r.view.lastKnown = (_o, t, out) => {
      const s = r.fading.get(t);
      if (s === undefined) return false;
      out.x = s.x; out.y = s.y;
      return true;
    };
  }
  return r;
}

/** Fly `ticks` ticks; `each` runs before each one (true stops). */
function fly(r: Rig, ticks: number, each?: () => boolean | void): void {
  for (let i = 0; i < ticks; i++, r.tick++) {
    r.view.tick = r.tick;
    if (each?.() === true) return;
    stepKinematic(r.self, r.kind, r.b.tick(r.self, r.view));
  }
}

/** `id` slips away: its side sees it FADING at its current pose, and its
 *  live pose jumps to (`liveX`, `liveY`), far from the spot. */
function slip(r: Rig, id: string, liveX: number, liveY: number): { x: number; y: number } {
  const ro = r.robots.find((x) => x.id === id)!;
  const spot = { x: ro.x, y: ro.y };
  r.seen.delete(id);
  r.fading.set(id, spot);
  ro.x = liveX; ro.y = liveY;
  return spot;
}

const dist = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);

describe('sensors S7d: chase to the last-seen spot', () => {
  it('flies to the last-seen spot, not the live pose', () => {
    const r = rig();
    fly(r, 20);
    expect(r.b.getTargetId()).toBe('r1');
    const spot = slip(r, 'r1', -40_000, -40_000);
    fly(r, 1);
    expect(r.b.getPursuitId()).toBe('r1'); // the pick sees only SEEN: no fight, a chase
    expect(r.b.getActivity()).toBe('chasing');
    let nearest = Infinity, nearestLive = Infinity;
    fly(r, 60 * 15, () => {
      nearest = Math.min(nearest, dist(r.self, spot));
      nearestLive = Math.min(nearestLive, dist(r.self, r.robots[0]!));
    });
    expect(nearest).toBeLessThan(400);
    expect(nearestLive).toBeGreaterThan(30_000);
  });

  it('after the spot, a small local search, then it gives up (and stays given up)', () => {
    const r = rig();
    const S = r.b.getSensorRange();
    fly(r, 20);
    const spot = slip(r, 'r1', -40_000, -40_000);
    fly(r, 1);
    expect(r.b.getPursuitId()).toBe('r1');
    let farthest = 0, chaseTicks = 0;
    fly(r, 60 * 240, () => {
      if (r.b.getPursuitId() === null) return true;
      chaseTicks++;
      farthest = Math.max(farthest, dist(r.self, spot));
    });
    expect(r.b.getPursuitId(), 'never gave up').toBeNull();
    expect(chaseTicks).toBeGreaterThan(60 * 5); // it flew the search legs
    const d = PURSUE_LEG_SENSOR_MUL * S;
    expect(farthest).toBeLessThan(2.3 * d + 600); // local: inside the expanding square
    fly(r, 120);
    expect(r.b.getPursuitId()).toBeNull();
    expect(r.b.getActivity()).not.toBe('chasing');
  });

  it('Hold fire never chases; setting it mid-chase ends the chase', () => {
    const r = rig();
    fly(r, 20);
    r.b.setHoldFire(true);
    slip(r, 'r1', -40_000, -40_000);
    fly(r, 30);
    expect(r.b.getPursuitId()).toBeNull();

    const q = rig();
    fly(q, 20);
    slip(q, 'r1', -40_000, -40_000);
    fly(q, 5);
    expect(q.b.getPursuitId()).toBe('r1');
    q.b.setHoldFire(true);
    fly(q, 30);
    expect(q.b.getPursuitId()).toBeNull();
  });

  it('a guard post chases only a spot inside its radius', () => {
    const r = rig();
    r.b.setGuardPost(0, 0, 3000);
    const R = r.b.getGuardRadius();
    r.robots[0]!.x = 0.5 * R; r.robots[0]!.y = 0;
    fly(r, 20);
    expect(r.b.getTargetId()).toBe('r1');
    slip(r, 'r1', -40_000, 0);
    r.fading.set('r1', { x: R + 800, y: 0 }); // last seen just outside the post
    fly(r, 30);
    expect(r.b.getPursuitId()).toBeNull();

    const q = rig();
    q.b.setGuardPost(0, 0, 3000);
    q.robots[0]!.x = 0.5 * R; q.robots[0]!.y = 0;
    fly(q, 20);
    slip(q, 'r1', -40_000, 0);
    fly(q, 5);
    expect(q.b.getPursuitId(), 'a spot inside the post is chased').toBe('r1');
  });

  it('a follower never chases on its own', () => {
    const r = rig();
    r.b.setFlockFollow('lead', ['lead', 'own-1']);
    fly(r, 20);
    expect(r.b.getTargetId()).toBe('r1');
    slip(r, 'r1', -40_000, -40_000);
    fly(r, 30);
    expect(r.b.getPursuitId()).toBeNull();
  });

  it('a broadside capital closes only to its reach share, then holds broadside', () => {
    const BS = getShipKind('battleship');
    const probe = new HostileDroneBehaviour(BS, { side: 'players', ownerId: OWNER });
    const reach = probe.getFireRange();
    const D = 1.1 * PURSUE_BROADSIDE_REACH_FRAC * reach; // a capital closes at its calm cruise
    const r = rig(BS, [['r1', 0, D]]);
    r.b.markHostile('r1', 100);
    fly(r, 20);
    expect(r.b.getTargetId()).toBe('r1');
    const spot = slip(r, 'r1', -200_000, -200_000);
    fly(r, 1);
    expect(r.b.getPursuitId()).toBe('r1');
    let nearest = Infinity, endSpeed = -1;
    fly(r, 60 * 150, () => {
      nearest = Math.min(nearest, dist(r.self, spot));
      if (r.b.getPursuitId() !== null) return false;
      endSpeed = Math.hypot(r.self.vx, r.self.vy);
      return true;
    });
    expect(nearest).toBeGreaterThan(0.9 * PURSUE_BROADSIDE_REACH_FRAC * reach);
    expect(nearest).toBeLessThan(1.02 * PURSUE_BROADSIDE_REACH_FRAC * reach);
    expect(endSpeed, 'gave up').toBeGreaterThanOrEqual(0);
    expect(endSpeed, 'it braked and held station').toBeLessThan(0.15 * r.b.getCruiseSpeed());
  });

  it('a Defensive ship chases only a contact on its retaliation ledger', () => {
    // Aggressive picks r1 on sight; switched to Defensive, it lets it go.
    const r = rig();
    fly(r, 20);
    expect(r.b.getTargetId()).toBe('r1');
    r.b.setEngageOnSight(false);
    slip(r, 'r1', -40_000, -40_000);
    fly(r, 30);
    expect(r.b.getPursuitId()).toBeNull();
    // A ledger attacker is chased.
    const q = rig();
    q.b.setEngageOnSight(false);
    q.b.markHostile('r1', 100);
    fly(q, 20);
    expect(q.b.getTargetId()).toBe('r1');
    slip(q, 'r1', -40_000, -40_000);
    fly(q, 5);
    expect(q.b.getPursuitId()).toBe('r1');
  });

  it('an attack order on a target that slips away: one sweep, then back to the post', () => {
    const r = rig(FIGHTER, [['r1', 2500, 0]]);
    r.b.setGuardPost(0, 0, 1000);
    const R = r.b.getGuardRadius();
    r.robots[0]!.x = R + 1500;
    r.b.setOrderedTarget('r1', 100);
    fly(r, 20);
    expect(r.b.getTargetId()).toBe('r1');
    slip(r, 'r1', -40_000, -40_000); // outside the post: the order still sweeps it
    fly(r, 5);
    expect(r.b.getPursuitId()).toBe('r1');
    fly(r, 60 * 240, () => r.b.getPursuitId() === null);
    expect(r.b.getPursuitId()).toBeNull();
    expect(r.b.getOrderedTarget()).toBe('r1'); // the order stands
    let back = Infinity;
    fly(r, 60 * 60, () => { back = Math.min(back, Math.hypot(r.self.x, r.self.y)); });
    expect(back, 'back to its post').toBeLessThan(R);
    expect(r.b.getPursuitId(), 'one sweep only').toBeNull();
  });

  it('switch off (no view.lastKnown): the same intents as a picture with no spot', () => {
    const a = rig(FIGHTER, [['r1', 1200, 600]], false);
    const b = rig(FIGHTER, [['r1', 1200, 600]], true);
    for (const r of [a, b]) { fly(r, 20); slip(r, 'r1', -40_000, -40_000); r.fading.clear(); }
    for (let i = 0; i < 300; i++) {
      for (const r of [a, b]) r.view.tick = r.tick++;
      const ia = a.b.tick(a.self, a.view), ib = b.b.tick(b.self, b.view);
      expect([ib.fx, ib.fy, ib.torque]).toEqual([ia.fx, ia.fy, ia.torque]);
      stepKinematic(a.self, a.kind, ia); stepKinematic(b.self, b.kind, ib);
    }
    expect(a.b.getPursuitId()).toBeNull();
    expect(b.b.getPursuitId()).toBeNull();
  });
});

/** A brute-force neighbour index (the morale roll reads the grid). */
function grid(list: Array<{ id: string; x: number; y: number; side: string }>): IAiNeighbourQuery {
  return {
    count: list.length,
    queryNeighbours(x, y, rad, maxK, out, excludeId) {
      let n = 0;
      for (let i = 0; i < list.length && n < maxK && n < out.length; i++) {
        const e = list[i]!;
        if (e.id === excludeId) continue;
        if (Math.hypot(e.x - x, e.y - y) <= rad) out[n++] = i;
      }
      return n;
    },
    idAt: (i) => list[i]!.id, xAt: (i) => list[i]!.x, yAt: (i) => list[i]!.y,
    vxAt: () => 0, vyAt: () => 0, radiusAt: () => 20, sideAt: (i) => list[i]!.side,
    isPilotAt: () => false, isCapitalAt: () => false,
  };
}

describe('sensors S7d: no chase after a Fall back or Flee roll', () => {
  function rolled(outcome: MoraleOutcome): HostileDroneBehaviour {
    const b = new HostileDroneBehaviour(FIGHTER);
    b.setMoraleRoll(() => outcome);
    b.markHostile('enemy', 0);
    const enemy = { id: 'enemy', x: 0, y: 600, vx: 0, vy: 0, allegiance: 'traders' };
    let seen = true;
    const nb = grid([{ id: 'me', x: 0, y: 0, side: 'drones' }, { id: 'enemy', x: 0, y: 600, side: 'traders' }]);
    const view = (tick: number): AiWorldView => ({
      players: [], tick, dtSec: 1 / 60, swarms: [enemy], neighbours: nb,
      sees: (_o, t) => t !== 'enemy' || seen,
      lastKnown: (_o, t, out) => { if (t !== 'enemy' || seen) return false; out.x = 0; out.y = 600; return true; },
    });
    const self = (): AiEntity => ({ id: 'me', x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0, health: 0.2 * FIGHTER.maxHealth });
    let t = 1;
    for (; t <= 90 && b.getLastMoraleOutcome() === -1; t++) b.tick(self(), view(t));
    expect(b.getLastMoraleOutcome()).toBe(outcome);
    expect(b.getTargetId()).toBe('enemy');
    seen = false;
    enemy.x = -40_000;
    for (let k = 0; k < 5; k++, t++) b.tick(self(), view(t));
    return b;
  }

  it('Fall back: no chase', () => {
    expect(rolled(MORALE_OUTCOME.FallBack).getPursuitId()).toBeNull();
  });

  it('Fight on: chases', () => {
    expect(rolled(MORALE_OUTCOME.FightOn).getPursuitId()).toBe('enemy');
  });
});
