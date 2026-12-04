/**
 * Cruise missiles route round ships (plan ordnance 4b step 3, owner
 * 2026-12-02): capitals that are not the target and the owner's own side's
 * hulls block its line like a rock; the target, the owner and small hostiles
 * do not. Heat-seekers ignore all of it. The terrain query is a clear mock so
 * only ships are on the line.
 */
import { describe, it, expect } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { MissileSimulation } from './MissileSimulation.js';
import type { MissileRouteQuery } from './missileRouting.js';
import { MissileShipObstacles, type MissileShipSource } from './missileShipObstacles.js';
import { getWeapon, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import type { WarpLineStop } from '../../core/nav/warpLineStop.js';
import { shipHitBound } from '../../core/combat/shipHitShape.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';

const CRUISE = getWeapon('cruise-missile') as MissileWeaponDef;
const HEAT = getWeapon('heat-seeker') as MissileWeaponDef;

/** No rock field, no structures: every line is clear of terrain. */
const CLEAR: MissileRouteQuery = {
  lineStop(_fx: number, _fy: number, tx: number, ty: number, out: WarpLineStop): WarpLineStop {
    out.x = tx; out.y = ty; out.blocked = false; out.shortBy = 0;
    return out;
  },
};

interface Ship { id: string; x: number; y: number; kind: string | null }

/** Hostile to the owner: ids starting `hostile`, and the target. */
const isHostile = (id: string): boolean => id.startsWith('hostile') || id === 'swarm-target';

function makeSim(ships: Ship[], routes: MissileRouteQuery | undefined) {
  const recs = new Map<string, { id: string; slot: number; radius: number; kind: number; shipKind?: string | null }>();
  const sabF32 = new Float32Array(1 << 16);
  const hits: string[] = [];
  ships.forEach((s, slot) => {
    recs.set(s.id, { id: s.id, slot, radius: s.kind ? shipHitBound(s.kind) : 8, kind: 1, shipKind: s.kind });
    const b = slotBase(slot);
    sabF32[b + SLOT_X_OFF] = s.x;
    sabF32[b + SLOT_Y_OFF] = s.y;
  });
  const sim = new MissileSimulation({
    sabF32,
    serverTick: () => 0,
    playerToSlot: [],
    getActiveShip: () => undefined,
    shipPoseCache: new Map(),
    lingeringSlots: new Map(),
    lingeringPoseCache: new Map(),
    swarmRegistry: { get: (id) => recs.get(id) ?? null, all: () => recs.values() },
    applyDamage: (targetId) => { hits.push(targetId); },
    broadcastFired: () => {},
    broadcastDetonated: () => {},
    bus: new Bus(),
    random: () => 0.37, // a capital target's hull aim point, the same every run
    routes,
  });
  return { sim, hits };
}

/** Fly one missile from the origin heading +x at `swarm-target` (at tx, 0). */
function fly(def: MissileWeaponDef, tx: number, others: Ship[], routes: MissileRouteQuery | undefined, owner = 'friend-owner') {
  const { sim, hits } = makeSim([{ id: 'swarm-target', x: tx, y: 0, kind: null }, ...others], routes);
  sim.spawn(owner, 0, 0, 1, 0, def, isHostile, 'swarm-target');
  const track: Array<{ x: number; y: number }> = [];
  for (let t = 0; t < 8000 && sim.size() > 0; t++) {
    sim.advance();
    const m = [...sim.live()][0];
    if (m) track.push({ x: m.x, y: m.y });
  }
  return { track, hits };
}

const closest = (track: Array<{ x: number; y: number }>, x: number, y: number): number =>
  Math.min(...track.map((p) => Math.hypot(p.x - x, p.y - y)));
const maxOff = (track: Array<{ x: number; y: number }>): number => Math.max(...track.map((p) => Math.abs(p.y)));

describe('cruise missiles route round ships (ordnance 4b step 3)', () => {
  it('bends round a friendly frigate on its line (straight, it would hit it)', () => {
    const frigate: Ship = { id: 'friend-1', x: 8000, y: 0, kind: 'missile-frigate' };
    const plain = fly(CRUISE, 20_000, [frigate], undefined);
    expect(plain.hits[0]).toBe('friend-1');
    const routed = fly(CRUISE, 20_000, [frigate], CLEAR);
    expect(routed.hits).not.toContain('friend-1');
    expect(routed.hits).toContain('swarm-target');
    expect(closest(routed.track, 8000, 0)).toBeGreaterThan(shipHitBound('missile-frigate'));
  });

  it('bends round a hostile capital that is not its target', () => {
    const bs: Ship = { id: 'hostile-bs', x: 12_000, y: 0, kind: 'battleship' };
    const routed = fly(CRUISE, 30_000, [bs], CLEAR);
    expect(routed.hits).not.toContain('hostile-bs');
    expect(routed.hits).toContain('swarm-target');
    expect(closest(routed.track, 12_000, 0)).toBeGreaterThan(shipHitBound('battleship'));
  });

  it('never treats its target as an obstacle, even a capital', () => {
    const fly2 = (routes: MissileRouteQuery | undefined) => {
      const { sim, hits } = makeSim([{ id: 'swarm-target', x: 20_000, y: 0, kind: 'battleship' }], routes);
      sim.spawn('friend-owner', 0, 0, 1, 0, CRUISE, isHostile, 'swarm-target');
      const track: Array<{ x: number; y: number }> = [];
      for (let t = 0; t < 8000 && sim.size() > 0; t++) {
        sim.advance();
        for (const m of sim.live()) track.push({ x: m.x, y: m.y });
      }
      return { track, hits };
    };
    const routed = fly2(CLEAR), plain = fly2(undefined);
    expect(routed.track).toEqual(plain.track); // flies at its hull aim point, never round it
    expect(routed.hits).toContain('swarm-target');
  });

  it('skips its owner (a capital on its line)', () => {
    const owner: Ship = { id: 'friend-owner', x: 8000, y: 0, kind: 'battleship' };
    const routed = fly(CRUISE, 20_000, [owner], CLEAR);
    expect(maxOff(routed.track)).toBeLessThan(1);
    expect(routed.hits).toContain('swarm-target');
  });

  it('does not avoid a small hostile that is not its target', () => {
    const fighter: Ship = { id: 'hostile-f', x: 8000, y: 0, kind: 'fighter' };
    const routed = fly(CRUISE, 20_000, [fighter], CLEAR);
    expect(maxOff(routed.track)).toBeLessThan(1);
    expect(routed.hits[0]).toBe('hostile-f');
  });

  it('a heat-seeker ignores ships on its line', () => {
    const frigate: Ship = { id: 'friend-1', x: 1500, y: 0, kind: 'missile-frigate' };
    const routed = fly(HEAT, 3000, [frigate], CLEAR);
    const plain = fly(HEAT, 3000, [frigate], undefined);
    expect(routed.track).toEqual(plain.track);
    expect(routed.hits[0]).toBe('friend-1');
  });

  it('cost: ship candidates per check in a 6-frigate + battleship scene', () => {
    // Owner's side: 3 frigates (one launched); hostile: 3 frigates + the battleship (target).
    const ships: Ship[] = [
      { id: 'friend-owner', x: 0, y: 0, kind: 'missile-frigate' },
      { id: 'friend-2', x: 300, y: 400, kind: 'missile-frigate' },
      { id: 'friend-3', x: 300, y: -400, kind: 'missile-frigate' },
      { id: 'hostile-1', x: 30_000, y: 2000, kind: 'missile-frigate' },
      { id: 'hostile-2', x: 30_000, y: -2000, kind: 'missile-frigate' },
      { id: 'hostile-3', x: 28_000, y: 0, kind: 'missile-frigate' },
      { id: 'swarm-target', x: 34_000, y: 0, kind: 'battleship' },
    ];
    const sabF32 = new Float32Array(1 << 16);
    const recs = ships.map((s, slot) => {
      const b = slotBase(slot);
      sabF32[b + SLOT_X_OFF] = s.x; sabF32[b + SLOT_Y_OFF] = s.y;
      return { id: s.id, slot, kind: 1, shipKind: s.kind };
    });
    const src: MissileShipSource = {
      sabF32, playerToSlot: [], getActiveShip: () => undefined, shipPoseCache: new Map(),
      lingeringSlots: new Map(), lingeringPoseCache: new Map(), swarmRegistry: { all: () => recs },
    };
    const obs = new MissileShipObstacles();
    obs.gather(src, { x: 1000, y: 0, ownerId: 'friend-owner', lockedTargetId: 'swarm-target', isHostile });
    console.log(`[missile ship avoid] per check: ${obs.ships} hulls examined, ${obs.obstacles} kept as obstacles`);
    expect(obs.checks).toBe(1);
    expect(obs.ships).toBe(7);
    expect(obs.obstacles).toBe(2); // the two other friendly frigates; owner, hostiles and target are not
  });
});
