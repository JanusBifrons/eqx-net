/**
 * Torpedo (plan ordnance 3b): lock on + slow turn. Fighters out-run or
 * out-turn it, capitals cannot. Five PDC rounds shoot one down. Pure, as the
 * cruise tests (same hand-rolled harness).
 */
import { describe, it, expect } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { MissileSimulation } from './MissileSimulation.js';
import { getWeapon, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF, SLOT_VX_OFF, SLOT_VY_OFF } from '../../shared-types/sabLayout.js';

const TORPEDO = getWeapon('torpedo') as MissileWeaponDef;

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


/** Runs the sim with the target fleeing along +x at `speed` u/s. */
function chase(speed: number, startGap: number): { hits: string[]; expired: boolean; ticks: number } {
  const { sim, addDrone, events, hits } = makeSim();
  addDrone('swarm-target', 0, startGap, 0);
  sim.spawn('player-a', 0, 0, 1, 0, TORPEDO, () => true, 'swarm-target');
  let x = startGap;
  let ticks = 0;
  while (sim.size() > 0 && ticks < TORPEDO.lifetimeTicks + 10) {
    x += speed / 60;
    addDrone('swarm-target', 0, x, 0);
    sim.advance();
    ticks++;
  }
  return { hits, expired: events.some((e) => e.tag === 'missile_expired'), ticks };
}

describe('torpedo — slow, so fighters escape and capitals do not', () => {
  it('reach is the bomber release distance: about 6 km', () => {
    expect(TORPEDO.speed * TORPEDO.lifetimeTicks / 60 * 0.5).toBeCloseTo(6000, 6);
  });

  it('a fighter running at 530 u/s (the slowest fighter top speed) out-runs it', () => {
    const r = chase(530, 1500);
    expect(r.hits).toEqual([]);
    expect(r.expired).toBe(true);
  });

  it('a capital at 165 u/s is caught from 3 km', () => {
    const r = chase(165, 3000);
    expect(r.hits).toContain('swarm-target');
    expect(r.expired).toBe(false);
  });

  it('turns at 0.25 rad/s: a target abeam at 400 u is not hit on the first pass', () => {
    const { sim, addDrone, hits } = makeSim();
    addDrone('swarm-target', 0, 0, 400);
    sim.spawn('player-a', 0, 0, 1, 0, TORPEDO, () => true, 'swarm-target');
    for (let i = 0; i < 120; i++) sim.advance(); // 2 s: 600 u flown, 0.5 rad turned
    expect(hits).toEqual([]);
  });
});

describe('torpedo — point defence', () => {
  it('takes five 1-damage PDC rounds to shoot down', () => {
    const { sim, addDrone } = makeSim();
    addDrone('swarm-target', 0, 5000, 0);
    sim.spawn('player-a', 0, 0, 1, 0, TORPEDO, () => true, 'swarm-target');
    const id = [...sim.live()][0]!.id;
    for (let i = 0; i < 4; i++) expect(sim.damageMissile(id, 1)).toBe(false);
    expect(sim.size()).toBe(1);
    expect(sim.damageMissile(id, 1)).toBe(true);
    expect(sim.size()).toBe(0);
  });
});
