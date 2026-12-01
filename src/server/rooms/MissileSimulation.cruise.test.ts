/**
 * Cruise missile (plan ordnance cruise 1): boosts from launch speed to cruise
 * speed, has no time limit while it has its target, and once the target is
 * gone coasts straight and is cleared after `lostTargetTicks` without
 * re-acquiring. Pure (no SectorRoom/Rapier/Colyseus), as the tracking tests.
 */
import { describe, it, expect } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { MissileSimulation } from './MissileSimulation.js';
import { getWeapon, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF, SLOT_VX_OFF, SLOT_VY_OFF } from '../../shared-types/sabLayout.js';

const CRUISE = getWeapon('cruise-missile') as MissileWeaponDef;

interface DroneRec { id: string; slot: number; radius: number; kind: number }

function makeSim() {
  const drones = new Map<string, DroneRec>();
  const sabF32 = new Float32Array(4096);
  const events: Array<{ tag: string; data: Record<string, unknown> }> = [];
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
    serverLogEvent: (tag, data) => { events.push({ tag, data }); },
  });
  return { sim, drones, addDrone, events, hits };
}

const speedOf = (sim: MissileSimulation): number => {
  const m = [...sim.live()][0]!;
  return Math.hypot(m.vx, m.vy);
};

describe('cruise missile — boost then cruise, no lifetime while locked', () => {
  it('flies 50 km to a still locked target and hits it: 150 u/s at launch, 900 u/s after the boost', () => {
    const { sim, addDrone, events, hits } = makeSim();
    addDrone('swarm-target', 0, 50_000, 0);
    sim.spawn('player-a', 0, 0, 1, 0, CRUISE, () => true, 'swarm-target');
    expect(speedOf(sim)).toBeCloseTo(150, 6);

    for (let i = 0; i < CRUISE.boostTicks! + 1; i++) sim.advance();
    expect(speedOf(sim)).toBeCloseTo(900, 6);

    // 50 km at 900 u/s ≈ 56 s ≈ 3,400 ticks: far past lifetimeTicks (1800).
    let ticks = CRUISE.boostTicks! + 1;
    while (sim.size() > 0 && ticks < 5000) { sim.advance(); ticks++; }
    expect(ticks).toBeGreaterThan(CRUISE.lifetimeTicks);
    expect(events.some((e) => e.tag === 'missile_expired')).toBe(false);
    expect(hits).toContain('swarm-target');
  });
});

describe('cruise missile — lost target', () => {
  it('coasts straight, is cleared after lostTargetTicks and never re-acquires a nearby hostile', () => {
    const { sim, drones, addDrone, events } = makeSim();
    addDrone('swarm-target', 0, 50_000, 0);
    addDrone('swarm-near', 1, 0, 2000); // a hostile close by, off the flight line
    sim.spawn('player-a', 0, 0, 1, 0, CRUISE, () => true, 'swarm-target');
    for (let i = 0; i < 600; i++) sim.advance(); // 10 s in flight, still locked
    expect(sim.size()).toBe(1);

    drones.delete('swarm-target');
    const m = [...sim.live()][0]!;
    const angle = m.angle;
    let ticks = 0;
    for (; ticks < 100; ticks++) sim.advance();
    expect(m.angle).toBe(angle); // coasts straight
    expect(m.angvel).toBe(0);
    while (sim.size() > 0 && ticks < 4000) { sim.advance(); ticks++; }

    expect(ticks).toBeGreaterThanOrEqual(CRUISE.lostTargetTicks! - 1);
    expect(ticks).toBeLessThanOrEqual(CRUISE.lostTargetTicks! + 1);
    expect(events.some((e) => e.tag === 'missile_reacquired')).toBe(false);
    const expired = events.find((e) => e.tag === 'missile_expired');
    expect(expired?.data['lockedTargetId']).toBeNull();
  });

  it('a heat-seeker still re-acquires (unchanged)', () => {
    const { sim, drones, addDrone, events } = makeSim();
    const heat = getWeapon('heat-seeker') as MissileWeaponDef;
    addDrone('swarm-a', 0, 250, 0);
    addDrone('swarm-b', 1, 600, 0);
    sim.spawn('player-a', 0, 0, 0, 1, heat, () => true);
    drones.delete('swarm-a');
    sim.advance();
    expect(events.find((e) => e.tag === 'missile_reacquired')?.data['targetId']).toBe('swarm-b');
  });
});
