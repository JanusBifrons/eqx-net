/**
 * Shootable missiles (plan ordnance, slice 1a): a missile has hit points,
 * `damageMissile` shoots it down with NO damage or impulse to anything, and
 * `forEachMissileNear` is the alloc-free point-defence query.
 */
import { describe, it, expect } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { MissileSimulation } from './MissileSimulation.js';
import { getWeapon, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import {
  MissileDetonatedEventSchema,
  type MissileDetonatedEvent,
} from '../../shared-types/messages/missileMessages.js';
import type { ShipState } from './schema/SectorState.js';

const HEAT_SEEKER = getWeapon('heat-seeker') as MissileWeaponDef;

function makeSim() {
  const damage: string[] = [];
  const detonated: MissileDetonatedEvent[] = [];
  // A victim parked right on the launch point: any splash would reach it.
  const victim = { alive: true, isActive: true, kind: 'fighter', shield: 0 } as unknown as ShipState;
  const sim = new MissileSimulation({
    sabF32: new Float32Array(1024),
    serverTick: () => 0,
    playerToSlot: [['victim', 0]],
    getActiveShip: (id) => (id === 'victim' ? victim : undefined),
    shipPoseCache: new Map([['victim', { x: 3, y: 0, vx: 0, vy: 0, angle: 0 }]]),
    lingeringSlots: new Map(),
    lingeringPoseCache: new Map(),
    swarmRegistry: { get: () => null, all: function* () { /* empty */ } },
    applyDamage: (id) => { damage.push(id); },
    broadcastFired: () => {},
    broadcastDetonated: (m) => { detonated.push(m); },
    bus: new Bus(),
  });
  return { sim, damage, detonated };
}

describe('MissileSimulation intercept', () => {
  it('heat-seeker has 1 intercept hp: one hit shoots it down, no damage, no impulse', () => {
    expect(HEAT_SEEKER.interceptHp).toBe(1);
    const { sim, damage, detonated } = makeSim();
    const id = sim.spawn('shooter', 0, 0, 0, -1, HEAT_SEEKER, () => false)!;
    expect(sim.damageMissile(id, 1)).toBe(true);
    expect(sim.size()).toBe(0);
    expect(damage).toEqual([]);
    expect(sim.drainImpulses().length).toBe(0);
    expect(detonated).toHaveLength(1);
    expect(detonated[0]!.cause).toBe('intercepted');
    expect(detonated[0]!.weaponId).toBe('heat-seeker');
    expect(MissileDetonatedEventSchema.safeParse(detonated[0]).success).toBe(true);
  });

  it('hp above the hit survives; an unknown id is a no-op', () => {
    const { sim, detonated } = makeSim();
    const tough: MissileWeaponDef = { ...HEAT_SEEKER, interceptHp: 3 };
    const id = sim.spawn('shooter', 0, 0, 0, -1, tough, () => false)!;
    expect(sim.damageMissile(id, 1)).toBe(false);
    expect(sim.damageMissile(id, 1)).toBe(false);
    expect(sim.damageMissile(999, 5)).toBe(false);
    expect(sim.size()).toBe(1);
    expect(sim.damageMissile(id, 1)).toBe(true);
    expect(sim.size()).toBe(0);
    expect(detonated).toHaveLength(1);
  });

  it('a def without interceptHp defaults to 1', () => {
    const { sim } = makeSim();
    const plain: MissileWeaponDef = { ...HEAT_SEEKER };
    delete plain.interceptHp;
    const id = sim.spawn('shooter', 0, 0, 0, -1, plain, () => false)!;
    expect(sim.damageMissile(id, 1)).toBe(true);
  });

  it('forEachMissileNear visits only missiles within r (plus their radius)', () => {
    const { sim } = makeSim();
    const near = sim.spawn('a', 100, 0, 0, -1, HEAT_SEEKER, () => false)!;
    sim.spawn('b', 1000, 0, 0, -1, HEAT_SEEKER, () => false);
    const seen: Array<[number, number, number, number, string]> = [];
    sim.forEachMissileNear(0, 0, 100, (id, x, y, _vx, vy, radius, ownerId) => {
      seen.push([id, x, y, radius, ownerId]);
      expect(vy).toBeCloseTo(-HEAT_SEEKER.speed);
    });
    expect(seen).toEqual([[near, 100, 0, HEAT_SEEKER.radius, 'a']]);
    // Edge: exactly r + radius away still counts; just past it does not.
    let n = 0;
    sim.forEachMissileNear(100 + 50 + HEAT_SEEKER.radius, 0, 50, () => { n++; });
    expect(n).toBe(1);
    n = 0;
    sim.forEachMissileNear(100 + 50 + HEAT_SEEKER.radius + 1, 0, 50, () => { n++; });
    expect(n).toBe(0);
  });

  it('an ordinary impact still splashes (no regression from the cause split)', () => {
    const { sim, damage, detonated } = makeSim();
    // Launch straight at the victim at (3, 0).
    sim.spawn('shooter', -40, 0, 1, 0, HEAT_SEEKER, () => false);
    for (let i = 0; i < 60 && sim.size() > 0; i++) sim.advance();
    expect(damage).toContain('victim');
    expect(detonated[0]!.cause).toBeUndefined();
  });
});
