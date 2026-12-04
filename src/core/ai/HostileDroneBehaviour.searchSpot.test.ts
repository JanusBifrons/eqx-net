/**
 * Sensors S7f: search where last seen (`modes/searchMode.ts`, the S7d chase
 * extended for an attack order's GONE target in `modes/pursueMode.ts`).
 * Guide: docs/architecture/sensors.md "S7f search where last seen".
 *
 * A Hunt pilot with nothing SEEN flies to the freshest hostile FADING spot
 * its SIDE knows (`view.fadingContacts`) within 2× its sensor range, while
 * fewer than the cap of its side claim it, and flies one expanding square
 * there. Driven through the kinematic model of `applyShipInput`.
 */
import { describe, expect, it } from 'vitest';
import { HostileDroneBehaviour } from './HostileDroneBehaviour.js';
import { getShipKind, type ShipKind } from '../../shared-types/shipKinds.js';
import type { AiEntity, AiFadingContact, AiSwarmView, AiWorldView } from '../contracts/IAiBehaviour.js';
import { stepKinematic } from './pilotTestKit.js';
import { TargetClaimBoard } from './tactics/targetClaims.js';
import { fnv1a32 } from '../random/rng.js';
import { HUNT_SPOT_CAP, HUNT_SPOT_REACH_SENSOR_MUL } from './hostileDroneTuning.js';

type Mut<T> = { -readonly [K in keyof T]: T[K] };
type Body = Mut<AiEntity> & { angvel: number };

const FIGHTER = getShipKind('fighter');
const OWNER = 'owner-1';

/** One sensor picture the test drives, shared by every hunter of the side. */
interface World {
  view: Mut<AiWorldView>;
  robots: Mut<AiSwarmView>[];
  /** Contacts the side SEES now. */
  seen: Set<string>;
  /** The side's FADING ships (what `view.fadingContacts` lists), with the
   *  tick each was last seen (its age grows with the clock, as on the server). */
  fading: Array<AiFadingContact & { seenTick: number }>;
  /** GONE contacts still in the sector, with their last-seen spot. */
  gone: Map<string, { x: number; y: number }>;
  tick: number;
  /** `view.fadingContacts` calls (the server builds once per beat; this counts asks). */
  asks: number;
}

function world(withList = true): World {
  const w: World = {
    view: { players: [], tick: 0, dtSec: 1 / 60, claims: new TargetClaimBoard() },
    robots: [{ id: 'r1', x: -40_000, y: -40_000, vx: 0, vy: 0, allegiance: 'robots' }],
    seen: new Set(), fading: [], gone: new Map(), tick: 100, asks: 0,
  };
  w.view.swarms = w.robots;
  w.view.sees = (_o, t) => !t.startsWith('r') || w.seen.has(t);
  w.view.lastKnown = (_o, t, out, orGone) => {
    const f = w.fading.find((c) => c.id === t);
    const s = f ?? (orGone === true ? w.gone.get(t) : undefined);
    if (s === undefined) return false;
    out.x = s.x; out.y = s.y;
    return true;
  };
  if (withList) {
    w.view.fadingContacts = () => {
      w.asks++;
      return { beat: Math.floor(w.tick / 60), items: w.fading.map((c) => ({ ...c, ageSec: (w.tick - c.seenTick) / 60 })) };
    };
  }
  return w;
}

/** `r1` FADING at (`x`, `y`), last seen `ageSec` ago (an ally spotted it). */
function fade(w: World, x: number, y: number, ageSec = 2, id = 'r1'): void {
  w.fading.push({ id, x, y, ageSec, allegiance: 'robots', ownerId: null, seenTick: w.tick - 60 * ageSec });
}

interface Hunter { b: HostileDroneBehaviour; self: Body; kind: ShipKind }

function hunter(id = 'own-1', x = 0, y = 0, kind: ShipKind = FIGHTER): Hunter {
  const b = new HostileDroneBehaviour(kind, { side: 'players', ownerId: OWNER });
  b.setHunt(true);
  return { b, kind, self: { id, x, y, vx: 0, vy: 0, angle: 0, angvel: 0 } };
}

/** Fly every hunter `ticks` ticks (in order, as the controller does). */
function fly(w: World, hs: Hunter[], ticks: number, each?: () => boolean | void): void {
  for (let i = 0; i < ticks; i++, w.tick++) {
    w.view.tick = w.tick;
    if (each?.() === true) return;
    for (const h of hs) stepKinematic(h.self, h.kind, h.b.tick(h.self, w.view));
  }
}

const dist = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);
const quarterOf = (h: Hunter): number => (h.b as unknown as { _search: { quarter: number } })._search.quarter;

describe('sensors S7f: search where last seen', () => {
  it('a Hunt pilot flies to a FADING spot its ally spotted, not the live pose', () => {
    const w = world();
    const h = hunter();
    const spot = { x: 1.2 * h.b.getSensorRange(), y: 600 };
    fade(w, spot.x, spot.y);
    fly(w, [h], 5);
    expect(h.b.getSearchSpotId()).toBe('r1');
    expect(h.b.getTargetId()).toBeNull(); // nothing SEEN: no fight
    let nearest = Infinity;
    fly(w, [h], 60 * 60, () => { nearest = Math.min(nearest, dist(h.self, spot)); });
    expect(nearest).toBeLessThan(400);
  });

  it('after the spot, one square, then the plain Hunt square resumes (not again)', () => {
    const w = world();
    const h = hunter();
    fade(w, 1.5 * h.b.getSensorRange(), 0);
    fly(w, [h], 5);
    expect(h.b.getSearchSpotId()).toBe('r1');
    fly(w, [h], 60 * 300, () => h.b.getSearchSpotId() === null);
    expect(h.b.getSearchSpotId(), 'never finished its square').toBeNull();
    fly(w, [h], 120);
    expect(h.b.getSearchSpotId(), 'the same spot is not searched twice').toBeNull();
    expect(h.b.getActivity()).toBe('searching');
  });

  it('four hunters, one spot: at most the cap claim it, and their first legs differ', () => {
    const w = world();
    const ids = ['own-1', 'own-2', 'own-3', 'own-4'];
    const hs = ids.map((id, i) => hunter(id, 300 * i, 0));
    fade(w, 1.5 * hs[0]!.b.getSensorRange(), 0);
    fly(w, hs, 5);
    const claimants = hs.filter((h) => h.b.getSearchSpotId() === 'r1');
    expect(claimants.length).toBe(HUNT_SPOT_CAP);
    expect(w.view.claims!.count('players', 'r1')).toBe(HUNT_SPOT_CAP);
    expect(fnv1a32('own-1') % 4).not.toBe(fnv1a32('own-2') % 4); // the rig: two different quarters
    expect(quarterOf(claimants[0]!)).not.toBe(quarterOf(claimants[1]!));
    fly(w, hs, 60 * 3);
    expect(hs.filter((h) => h.b.getSearchSpotId() === 'r1').length, 'still capped').toBe(HUNT_SPOT_CAP);
  });

  it('a capital alone fills a contact (cap 1)', () => {
    const w = world();
    const BS = getShipKind('battleship');
    const hs = [hunter('cap-1', 0, 0, BS), hunter('cap-2', 0, 3000, BS)];
    fade(w, 1.2 * hs[0]!.b.getSensorRange(), 0);
    fly(w, hs, 5);
    expect(hs.filter((h) => h.b.getSearchSpotId() === 'r1').length).toBe(1);
  });

  it('Defensive and Hold fire do not search', () => {
    const w = world();
    const d = hunter('own-1');
    d.b.setEngageOnSight(false);
    const f = hunter('own-2');
    f.b.setHoldFire(true);
    fade(w, 1.5 * d.b.getSensorRange(), 0);
    fly(w, [d, f], 60 * 3);
    expect(d.b.getSearchSpotId()).toBeNull();
    expect(f.b.getSearchSpotId()).toBeNull();
    // Mid-search: Hold fire ends it.
    const g = hunter('own-3');
    fly(w, [g], 5);
    expect(g.b.getSearchSpotId()).toBe('r1');
    g.b.setHoldFire(true);
    fly(w, [g], 2);
    expect(g.b.getSearchSpotId()).toBeNull();
  });

  it('a spot beyond 2× the sensor range is ignored', () => {
    const w = world();
    const h = hunter();
    fade(w, 1.1 * HUNT_SPOT_REACH_SENSOR_MUL * h.b.getSensorRange(), 0);
    fly(w, [h], 60 * 3);
    expect(h.b.getSearchSpotId()).toBeNull();
  });

  it('a fresher spot takes over; the contact SEEN ends the search', () => {
    const w = world();
    const h = hunter();
    const S = h.b.getSensorRange();
    fade(w, 1.5 * S, 0, 5);
    fly(w, [h], 5);
    expect(h.b.getSearchSpotId()).toBe('r1');
    fade(w, 0, 1.5 * S, 1, 'r2');
    w.robots.push({ id: 'r2', x: -40_000, y: 40_000, vx: 0, vy: 0, allegiance: 'robots' });
    fly(w, [h], 61);
    expect(h.b.getSearchSpotId(), 'the fresher spot').toBe('r2');
    // r2 SEEN, at its live pose: the pick takes it, the search ends.
    w.seen.add('r2');
    w.robots[1]!.x = h.self.x + 800; w.robots[1]!.y = h.self.y;
    fly(w, [h], 3);
    expect(h.b.getTargetId()).toBe('r2');
    expect(h.b.getSearchSpotId()).toBeNull();
  });

  it('an attack order on a GONE target: one sweep of its spot, then back to the post', () => {
    const w = world();
    const h = hunter();
    h.b.setHunt(false);
    h.b.setGuardPost(0, 0, 1000);
    const R = h.b.getGuardRadius();
    const spot = { x: R + 1500, y: 0 };
    w.gone.set('r1', spot); // never FADING to this ship: the order names a GONE contact
    h.b.setOrderedTarget('r1', 100);
    fly(w, [h], 5);
    expect(h.b.getPursuitId()).toBe('r1');
    let nearest = Infinity;
    fly(w, [h], 60 * 240, () => {
      nearest = Math.min(nearest, dist(h.self, spot));
      return h.b.getPursuitId() === null;
    });
    expect(nearest).toBeLessThan(400);
    expect(h.b.getPursuitId()).toBeNull();
    expect(h.b.getOrderedTarget()).toBe('r1');
    let back = Infinity;
    fly(w, [h], 60 * 60, () => { back = Math.min(back, Math.hypot(h.self.x, h.self.y)); });
    expect(back, 'back to its post').toBeLessThan(R);
    expect(h.b.getPursuitId(), 'one sweep only').toBeNull();
  });

  it('Hold fire under an attack order still sweeps the ordered target', () => {
    const w = world();
    const h = hunter();
    h.b.setHunt(false);
    h.b.setHoldFire(true);
    w.gone.set('r1', { x: 2000, y: 0 });
    h.b.setOrderedTarget('r1', 100);
    fly(w, [h], 5);
    expect(h.b.getPursuitId()).toBe('r1');
  });

  it('switch off (no view.fadingContacts): the Hunt square is unchanged', () => {
    const a = world(false), b = world(true);
    fade(a, 3000, 0);
    const ha = hunter(), hb = hunter();
    for (let i = 0; i < 600; i++) {
      a.view.tick = a.tick++; b.view.tick = b.tick++;
      const ia = ha.b.tick(ha.self, a.view), ib = hb.b.tick(hb.self, b.view);
      expect([ib.fx, ib.fy, ib.torque]).toEqual([ia.fx, ia.fy, ia.torque]);
      stepKinematic(ha.self, ha.kind, ia); stepKinematic(hb.self, hb.kind, ib);
    }
    expect(ha.b.getSearchSpotId()).toBeNull();
    expect(b.asks).toBeGreaterThan(0);
  });
});
