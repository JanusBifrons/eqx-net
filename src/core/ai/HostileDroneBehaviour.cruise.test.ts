/**
 * Cruise missiles slice cm2 (plan ordnance cruise 2): a cruise-armed AI pilot
 * holds where it is and fires on a lock anywhere in the sector, backs off
 * from a hostile inside cruiseThreatRange (what can catch it), and costs no more per tick than a
 * heat-seeker boat (its sensor + neighbour queries stay local). Heat-seeker
 * boats fly as before.
 */
import { describe, it, expect } from 'vitest';
import { HostileDroneBehaviour } from './HostileDroneBehaviour.js';
import { cruiseThreatRange, engagementProfile } from './pilot/engagementProfile.js';
import { getShipKind, type ShipKind } from '../../shared-types/shipKinds.js';
import { getWeapon, weaponAutoFireRange } from '../combat/WeaponCatalogue.js';
import { stepKinematic } from './pilotTestKit.js';
import type { AiEntity, AiSwarmView, AiWorldView, IAiNeighbourQuery } from '../contracts/IAiBehaviour.js';

/** The missile frigate as built: cruise-missile racks (plan ordnance cruise 4). */
const CRUISE = getShipKind('missile-frigate');
const CRUISE_THREAT_RANGE = cruiseThreatRange(CRUISE.maxSpeed);
/** The heat-seeker baseline: the same hull with its racks swapped back. */
const HEAT: ShipKind = {
  ...CRUISE,
  mounts: (CRUISE.mounts ?? []).map((m) => (m.weaponId === 'cruise-missile' ? { ...m, weaponId: 'heat-seeker' } : m)),
};

function ship(id: string, x: number, y: number, allegiance = 'robots', kindId: string | null = null): AiSwarmView {
  return { id, x, y, vx: 0, vy: 0, allegiance, health: 100, maxHealth: 100, kindId };
}

interface Nb { id: string; x: number; y: number; side: string }

/** Brute-force neighbour query that counts its calls and widest radius. */
function countingQuery(list: Nb[]): IAiNeighbourQuery & { calls: number; maxR: number } {
  const q = {
    calls: 0,
    maxR: 0,
    count: list.length,
    queryNeighbours(x: number, y: number, r: number, maxK: number, out: Int32Array, excludeId?: string): number {
      q.calls++;
      if (r > q.maxR) q.maxR = r;
      const hits = list
        .map((e, i) => ({ i, d: Math.hypot(e.x - x, e.y - y), id: e.id }))
        .filter((h) => h.d <= r && h.id !== excludeId)
        .sort((a, b) => a.d - b.d || a.i - b.i);
      const n = Math.min(hits.length, maxK, out.length);
      for (let k = 0; k < n; k++) out[k] = hits[k]!.i;
      return n;
    },
    idAt: (i: number) => list[i]!.id,
    xAt: (i: number) => list[i]!.x,
    yAt: (i: number) => list[i]!.y,
    vxAt: () => 0,
    vyAt: () => 0,
    radiusAt: () => HEAT.radius,
    sideAt: (i: number) => list[i]!.side,
    isPilotAt: () => false,
    isCapitalAt: () => false,
  };
  return q;
}

interface Body { x: number; y: number; vx: number; vy: number; angle: number; angvel: number }

function view(tick: number, swarms: AiSwarmView[], neighbours?: IAiNeighbourQuery): AiWorldView {
  return { players: [], tick, dtSec: 1 / 60, swarms, ...(neighbours ? { neighbours } : {}) };
}

/** Fly a brain through the kinematic model for ticks [from, to). */
function run(b: HostileDroneBehaviour, kind: ShipKind, me: Body, swarms: AiSwarmView[], from: number, to: number, nb?: IAiNeighbourQuery) {
  let fired = 0;
  let firedAt: string | undefined;
  for (let t = from; t < to; t++) {
    const self: AiEntity = { id: 'me', ...me };
    const intent = b.tick(self, view(t + 1, swarms, nb));
    if (intent.fire) { fired++; firedAt = intent.fire.targetId; }
    stepKinematic(me, kind, intent);
  }
  return { fired, firedAt };
}

const origin = (): Body => ({ x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 });

describe('HostileDroneBehaviour — cruise-armed pilot (cruise cm2)', () => {
  it('(c) the heat-seeker profile is unchanged', () => {
    const p = engagementProfile(HEAT);
    expect(p.fireRange).toBe(1400);
    expect(p.stopDistFactor).toBe(0.9);
    expect(p.backoffInsideFactor).toBe(0.4);
    expect(p.fireReach).toBe(1400);
    expect(p.holdStation).toBe(false);
  });

  it('the cruise profile keeps the local band and reaches the sector', () => {
    const p = engagementProfile(CRUISE);
    expect(p.fireRange).toBe(1400);
    expect(p.holdStation).toBe(true);
    expect(p.fireReach).toBe(weaponAutoFireRange(getWeapon('cruise-missile')));
    expect(p.fireReach).toBeGreaterThan(100_000);
    expect(p.fireRange * p.backoffInsideFactor).toBeCloseTo(CRUISE_THREAT_RANGE, 6);
  });

  it('cruiseThreatRange comes from the catalogue (~3 km, past a heat-seeker; a slower torpedo left out)', () => {
    expect(CRUISE_THREAT_RANGE).toBeLessThan(weaponAutoFireRange(getWeapon('torpedo')));
    expect(CRUISE_THREAT_RANGE).toBeGreaterThan(2500);
    expect(CRUISE_THREAT_RANGE).toBeLessThan(3500);
    expect(CRUISE_THREAT_RANGE).toBeGreaterThan(weaponAutoFireRange(getWeapon('heat-seeker')));
  });

  for (const withNb of [false, true]) {
    it(`(a) 50 km from a battleship it does not close in, and fires once locked${withNb ? ' (with neighbours)' : ''}`, () => {
      const swarms = [ship('bs', 0, 50_000, 'robots', 'battleship')];
      const nb = withNb ? countingQuery([{ id: 'me', x: 0, y: 0, side: 'drones' }, { id: 'bs', x: 0, y: 50_000, side: 'robots' }]) : undefined;
      const b = new HostileDroneBehaviour(CRUISE);
      const me = origin();
      const r = run(b, CRUISE, me, swarms, 0, 300, nb);
      expect(b.getTargetId()).toBe('bs');
      expect(r.fired).toBeGreaterThan(0);
      expect(r.firedAt).toBe('bs');
      expect(Math.hypot(me.x, me.y)).toBeLessThan(50);
    });
  }

  it('(c) a heat-seeker boat 50 km out never fires from there', () => {
    const b = new HostileDroneBehaviour(HEAT);
    const me = origin();
    const r = run(b, HEAT, me, [ship('bs', 0, 50_000, 'robots', 'battleship')], 0, 300);
    expect(r.fired).toBe(0);
  });

  it('(b) it backs off from a hostile inside the threat distance', () => {
    const b = new HostileDroneBehaviour(CRUISE);
    const me = origin();
    run(b, CRUISE, me, [ship('f', 0, CRUISE_THREAT_RANGE * 0.7, 'robots', 'fighter')], 0, 240);
    expect(b.getTargetId()).toBe('f');
    expect(me.y).toBeLessThan(-50); // moved away from the threat (+y)
  });

  it('(b) holding a far battleship, it switches to and backs off from a close threat', () => {
    const swarms = [ship('bs', 0, 50_000, 'robots', 'battleship')];
    const b = new HostileDroneBehaviour(CRUISE);
    const me = origin();
    run(b, CRUISE, me, swarms, 0, 60);
    expect(b.getTargetId()).toBe('bs');
    const start = { x: me.x, y: me.y };
    // A fighter appears to its −x side, inside the threat distance.
    swarms.push(ship('f', start.x - CRUISE_THREAT_RANGE * 0.6, start.y, 'robots', 'fighter'));
    run(b, CRUISE, me, swarms, 60, 360);
    expect(b.getTargetId()).toBe('f');
    expect(me.x - start.x).toBeGreaterThan(50); // backed away from it (+x)
  });

  it('per-tick work in a 40-ship scene: cruise costs what a heat-seeker boat costs', () => {
    // 19 friendly wingmen within 2 km, 19 robots 40–60 km out, one battleship.
    // `engaged`: robot r0 moved to 1200 u, inside a heat-seeker boat's sight,
    // so the heat-seeker baseline is in combat (an idle boat queries nothing).
    const scene = (engaged: boolean) => {
      const swarms: AiSwarmView[] = [];
      const nbs: Nb[] = [{ id: 'me', x: 0, y: 0, side: 'drones' }];
      const add = (s: AiSwarmView) => { swarms.push(s); nbs.push({ id: s.id, x: s.x, y: s.y, side: s.allegiance }); };
      for (let i = 0; i < 19; i++) {
        const a = (i / 19) * Math.PI * 2, rr = 600 + (i % 5) * 300;
        add(ship(`w${i}`, Math.cos(a) * rr, Math.sin(a) * rr, 'drones'));
      }
      for (let i = 0; i < 19; i++) {
        const a = (i / 19) * Math.PI * 2, rr = engaged && i === 0 ? 1200 : 40_000 + (i % 5) * 5_000;
        add(ship(`r${i}`, Math.cos(a) * rr, Math.sin(a) * rr, 'robots'));
      }
      add(ship('bs', 0, 50_000, 'robots', 'battleship'));
      return { swarms, nbs };
    };

    const TICKS = 120;
    const measure = (kind: ShipKind, engaged: boolean) => {
      const { swarms, nbs } = scene(engaged);
      let visits = 0;
      const counted = new Proxy(swarms, {
        get(t, p, r) { if (typeof p === 'string' && /^\d+$/.test(p)) visits++; return Reflect.get(t, p, r) as unknown; },
      });
      const q = countingQuery(nbs);
      const b = new HostileDroneBehaviour(kind);
      const self: AiEntity = { id: 'me', x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
      for (let t = 0; t < TICKS; t++) b.tick(self, view(t + 1, counted, q));
      const cand = (b as unknown as { _targets: { cand: Array<{ hostile: boolean }> } })._targets.cand;
      return {
        queriesPerTick: q.calls / TICKS,
        maxQueryRadius: q.maxR,
        listVisitsPerTick: visits / TICKS,
        hostileCandidates: cand.filter((c) => c.hostile).length,
        target: b.getTargetId(),
      };
    };
    const cruiseFar = measure(CRUISE, false);
    const cruiseEngaged = measure(CRUISE, true);
    const heatFar = measure(HEAT, false);
    const heatEngaged = measure(HEAT, true);
    console.log('[cruise cm2] 40-ship scene, per tick:\n' + JSON.stringify({ cruiseFar, cruiseEngaged, heatFar, heatEngaged }, null, 1));
    // The cruise pilot sees and locks the far robots (sector-wide pick)…
    expect(cruiseFar.hostileCandidates).toBe(20);
    expect(cruiseFar.target).not.toBeNull();
    expect(heatFar.target).toBeNull();
    // …for no more work than a heat-seeker boat in combat: the same list walk
    // (the pick walks the view once per tick either way), no more grid
    // queries, and every query inside AiNeighbourGrid's 16-cell full-scan
    // bound (600 u cells → radius < 4800).
    for (const c of [cruiseFar, cruiseEngaged]) {
      expect(c.listVisitsPerTick).toBe(heatEngaged.listVisitsPerTick);
      expect(c.queriesPerTick).toBeLessThanOrEqual(heatEngaged.queriesPerTick);
      expect(c.maxQueryRadius).toBeLessThanOrEqual(heatEngaged.maxQueryRadius);
      expect(c.maxQueryRadius).toBeLessThan(4800);
    }
  });
});
