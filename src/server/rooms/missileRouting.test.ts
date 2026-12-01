/**
 * Cruise missile routing (plan ordnance 4b): a `steersAroundObstacles`
 * missile bends round an obstacle on its line to the target; a clear line
 * flies as before; a heat-seeker ignores obstacles. Pure: the route query is
 * a mocked circle obstacle (the real one is `WarpRouteCheck.lineStop`).
 */
import { describe, it, expect } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { MissileSimulation } from './MissileSimulation.js';
import type { MissileRouteQuery } from './missileRouting.js';
import { getWeapon, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import type { WarpLineStop } from '../../core/nav/warpLineStop.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF, SLOT_VX_OFF, SLOT_VY_OFF } from '../../shared-types/sabLayout.js';

const CRUISE = getWeapon('cruise-missile') as MissileWeaponDef;
const HEAT = getWeapon('heat-seeker') as MissileWeaponDef;

/** A round obstacle: the first point on a segment inside it, margin 0. */
function circleQuery(cx: number, cy: number, r: number): MissileRouteQuery & { calls: number } {
  const q = {
    calls: 0,
    lineStop(fx: number, fy: number, tx: number, ty: number, out: WarpLineStop): WarpLineStop {
      q.calls++;
      const dx = tx - fx, dy = ty - fy, len = Math.hypot(dx, dy);
      out.x = tx; out.y = ty; out.blocked = false; out.shortBy = 0;
      if (len <= 0) return out;
      const ux = dx / len, uy = dy / len;
      const ox = fx - cx, oy = fy - cy;
      const b = ox * ux + oy * uy, c = ox * ox + oy * oy - r * r, disc = b * b - c;
      if (disc <= 0) return out;
      const t = -b - Math.sqrt(disc);
      const tHit = c <= 0 ? 0 : t;
      if (tHit < 0 || tHit >= len) return out;
      out.x = fx + ux * tHit; out.y = fy + uy * tHit; out.blocked = true; out.shortBy = len - tHit;
      return out;
    },
  };
  return q;
}

function makeSim(routes?: MissileRouteQuery) {
  const drones = new Map<string, { id: string; slot: number; radius: number; kind: number }>();
  const sabF32 = new Float32Array(4096);
  const hits: string[] = [];
  function addDrone(id: string, slot: number, x: number, y: number): void {
    drones.set(id, { id, slot, radius: 8, kind: 1 });
    const b = slotBase(slot);
    sabF32[b + SLOT_X_OFF] = x;
    sabF32[b + SLOT_Y_OFF] = y;
    sabF32[b + SLOT_VX_OFF] = 0;
    sabF32[b + SLOT_VY_OFF] = 0;
  }
  const sim = new MissileSimulation({
    sabF32,
    serverTick: () => 0,
    playerToSlot: [],
    getActiveShip: () => undefined,
    shipPoseCache: new Map(),
    lingeringSlots: new Map(),
    lingeringPoseCache: new Map(),
    swarmRegistry: {
      get: (id) => drones.get(id) ?? null,
      all: function* () { yield* drones.values(); },
    },
    applyDamage: (targetId) => { hits.push(targetId); },
    broadcastFired: () => {},
    broadcastDetonated: () => {},
    bus: new Bus(),
    routes,
  });
  return { sim, addDrone, hits };
}

/** Fly one missile at a drone at (tx, 0) from the origin, heading +x; returns its track. */
function fly(def: MissileWeaponDef, tx: number, routes: MissileRouteQuery | undefined, maxTicks: number) {
  const { sim, addDrone, hits } = makeSim(routes);
  addDrone('swarm-target', 0, tx, 0);
  sim.spawn('player-a', 0, 0, 1, 0, def, () => true, 'swarm-target');
  const track: Array<{ x: number; y: number }> = [];
  for (let t = 0; t < maxTicks && sim.size() > 0; t++) {
    sim.advance();
    const m = [...sim.live()][0];
    if (m) track.push({ x: m.x, y: m.y });
  }
  return { track, hits };
}

describe('cruise missile routing (plan ordnance 4b)', () => {
  it('bends round an obstacle on its line and still reaches the target', () => {
    const CX = 8000, R = 2000;
    const q = circleQuery(CX, 0, R);
    const { track, hits } = fly(CRUISE, 20_000, q, 6000);
    // It left the straight line (y = 0) well before the obstacle...
    const atObstacle = track.find((p) => p.x >= CX)!;
    expect(atObstacle).toBeDefined();
    expect(Math.abs(atObstacle.y)).toBeGreaterThan(R);
    // ...never entered it, and hit the target on the far side.
    const minDist = Math.min(...track.map((p) => Math.hypot(p.x - CX, p.y)));
    expect(minDist).toBeGreaterThan(R);
    expect(hits).toContain('swarm-target');
    // About once a second, not every tick.
    expect(q.calls).toBeLessThan(track.length);
  });

  it('flies exactly as before when the line is clear', () => {
    const q = circleQuery(8000, 50_000, 2000); // far off the line
    const routed = fly(CRUISE, 20_000, q, 6000);
    const plain = fly(CRUISE, 20_000, undefined, 6000);
    expect(q.calls).toBeGreaterThan(0);
    expect(routed.track).toEqual(plain.track);
    expect(routed.hits).toContain('swarm-target');
  });

  it('a heat-seeker ignores obstacles: same track, no route query', () => {
    const q = circleQuery(1500, 0, 300);
    const routed = fly(HEAT, 3000, q, 600);
    const plain = fly(HEAT, 3000, undefined, 600);
    expect(q.calls).toBe(0);
    expect(routed.track).toEqual(plain.track);
    expect(Math.max(...routed.track.map((p) => Math.abs(p.y)))).toBeLessThan(1);
  });
});
