/**
 * A missile's DIRECT hit deals its full damage to the hull it struck, however
 * far that hull's centre is from the impact point. Splash falls off from the
 * blast to each OTHER entity's centre; the struck hull is hit, not splashed.
 *
 * Bug (plan ordnance 3d, torpedo-run probe): the struck target took splash by
 * centre distance like everything else, so a torpedo striking a battleship's
 * hull ~500 u from its centre did no damage at all, and ~3 % at 120 u.
 * Harness mirrors `MissileSimulation.sweep.test.ts` (pure mocked deps).
 */
import { describe, it, expect } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { MissileSimulation } from './MissileSimulation.js';
import { getWeapon, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';

const TORPEDO = getWeapon('torpedo') as MissileWeaponDef;

interface DroneRec { id: string; slot: number; radius: number; kind: number }

function makeSim() {
  const drones = new Map<string, DroneRec>();
  const sabF32 = new Float32Array(4096);
  const damage = new Map<string, number>();
  function add(id: string, slot: number, x: number, y: number, radius: number): void {
    drones.set(id, { id, slot, radius, kind: 0 });
    const b = slotBase(slot);
    sabF32[b + SLOT_X_OFF] = x;
    sabF32[b + SLOT_Y_OFF] = y;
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
    applyDamage: (id, _owner, dmg) => { damage.set(id, (damage.get(id) ?? 0) + dmg); },
    broadcastFired: () => {},
    broadcastDetonated: () => {},
    bus: new Bus(),
  });
  return { sim, add, damage };
}

function flyUntilGone(sim: MissileSimulation): void {
  for (let t = 0; t < 600 && sim.size() > 0; t++) sim.advance();
}

describe('MissileSimulation — a direct hit is a hit, not splash', () => {
  it('a torpedo striking a big hull far from its centre deals its full damage (failed pre-fix: 0)', () => {
    const { sim, add, damage } = makeSim();
    // A capital-sized body: radius 500, centre 600 u ahead. The torpedo
    // enters its outline ~100 u out, 500 u from the centre (> splashRadius).
    add('swarm-cap', 0, 0, 600, 500);
    sim.spawn('player-a', 0, 0, 0, 1, TORPEDO, () => false);
    flyUntilGone(sim);
    expect(damage.get('swarm-cap') ?? 0).toBeGreaterThanOrEqual(TORPEDO.damage);
  });

  it('a bystander near the blast still takes only falloff splash', () => {
    const { sim, add, damage } = makeSim();
    add('swarm-cap', 0, 0, 600, 500);
    // A small ship 60 u beside the impact point, inside the splash radius.
    add('swarm-near', 1, 60, 100, 4);
    sim.spawn('player-a', 0, 0, 0, 1, TORPEDO, () => false);
    flyUntilGone(sim);
    const near = damage.get('swarm-near') ?? 0;
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(TORPEDO.damage / 2);
  });
});
