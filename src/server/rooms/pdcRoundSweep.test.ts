/**
 * Point defence (plan ordnance 1b): a PDC round meets missiles and nothing
 * else. `PdcRoundSweep` downs a missile through `damageMissile`, never the
 * shooter's own; `ProjectilePipeline` with the `ordnance` dep drops the round
 * on a hit and flies it through ships; `CapitalTargetList` feeds hostile
 * missiles to a capital's turrets as ordnance candidates.
 */
import { describe, expect, it } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { getWeapon, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import { ORDNANCE_TARGET_CLASS } from '../../core/combat/mountTargeting.js';
import { SLOT_X_OFF, SLOT_Y_OFF, slotBase } from '../../shared-types/sabLayout.js';
import type { MissileDetonatedEvent } from '../../shared-types/messages/missileMessages.js';
import { MissileSimulation } from './MissileSimulation.js';
import { PdcRoundSweep } from './pdcRoundSweep.js';
import { PD_BURST_RADIUS, PD_FUSE_RADIUS } from '../../core/combat/pointDefence.js';
import { ProjectilePipeline } from './ProjectilePipeline.js';
import { CapitalTargetList } from './capitalTargetList.js';

const HEAT_SEEKER = getWeapon('heat-seeker') as MissileWeaponDef;
const PDC = getWeapon('pdc');
if (PDC.mode !== 'projectile') throw new Error('pdc is a projectile weapon');

function makeSim() {
  const detonated: MissileDetonatedEvent[] = [];
  const sim = new MissileSimulation({
    sabF32: new Float32Array(1024),
    serverTick: () => 0,
    playerToSlot: [],
    getActiveShip: () => undefined,
    shipPoseCache: new Map(),
    lingeringSlots: new Map(),
    lingeringPoseCache: new Map(),
    swarmRegistry: { get: () => null, all: function* () { /* empty */ } },
    applyDamage: () => {},
    broadcastFired: () => {},
    broadcastDetonated: (m) => { detonated.push(m); },
    bus: new Bus(),
  });
  return { sim, detonated };
}

/** A round record as the pipeline holds one (only the fields the sweep reads). */
const round = (x: number, y: number, vx: number, vy: number, ownerId = 'capital-1') =>
  ({ x, y, vx, vy, radius: PDC.radius, damage: PDC.damage, ownerId, weaponId: 'pdc' }) as never;

describe('PdcRoundSweep', () => {
  it('a round crossing a missile downs it through damageMissile (intercepted)', () => {
    const { sim, detonated } = makeSim();
    sim.spawn('raider', 100, 0, -1, 0, HEAT_SEEKER, () => true); // head-on
    const sweep = new PdcRoundSweep(() => sim);
    // The round's step runs from x=0 to x=200 along the missile's line.
    expect(sweep.sweep(round(0, 0, PDC.speed, 0), 200, 0)).toBe(true);
    expect(sim.size()).toBe(0);
    expect(detonated[0]!.cause).toBe('intercepted');
    expect(sweep.hits).toBe(1);
    expect(sweep.kills).toBe(1);
  });

  it('misses a missile off its path, and never hits its own shooter\'s missile', () => {
    const { sim } = makeSim();
    sim.spawn('raider', 100, 500, 0, -1, HEAT_SEEKER, () => true);
    sim.spawn('capital-1', 100, 0, -1, 0, HEAT_SEEKER, () => true);
    const sweep = new PdcRoundSweep(() => sim);
    expect(sweep.sweep(round(0, 0, PDC.speed, 0), 200, 0)).toBe(false);
    expect(sim.size()).toBe(2);
  });

  it('hits the EARLIEST missile on the step', () => {
    const { sim } = makeSim();
    const far = sim.spawn('raider', 150, 0, -1, 0, HEAT_SEEKER, () => true)!;
    sim.spawn('raider', 60, 0, -1, 0, HEAT_SEEKER, () => true);
    const sweep = new PdcRoundSweep(() => sim);
    expect(sweep.sweep(round(0, 0, PDC.speed, 0), 200, 0)).toBe(true);
    expect(sim.size()).toBe(1);
    const left: number[] = [];
    sim.forEachMissileNear(0, 0, Infinity, (id) => { left.push(id); });
    expect(left).toEqual([far]);
  });

  it('a round passing near a missile bursts at its closest pass (proximity fuse)', () => {
    const { sim } = makeSim();
    sim.spawn('raider', 300, PD_BURST_RADIUS - 10, -1, 0, HEAT_SEEKER, () => true);
    const sweep = new PdcRoundSweep(() => sim);
    // Still closing at the end of this step: no burst yet.
    expect(sweep.sweep(round(0, 0, PDC.speed, 0), 200, 0)).toBe(false);
    // It passes x=300 on the next step: it bursts there.
    expect(sweep.sweep(round(200, 0, PDC.speed, 0), 200, 0)).toBe(true);
    expect(sweep.bursts).toBe(1);
    expect(sweep.hits).toBe(1);
  });

  it('a pass beyond PD_FUSE_RADIUS, or near only its own side missile, does not burst', () => {
    const { sim } = makeSim();
    sim.spawn('raider', 100, PD_FUSE_RADIUS + 20, -1, 0, HEAT_SEEKER, () => true);
    sim.spawn('capital-1', 100, 10, -1, 0, HEAT_SEEKER, () => true);
    const sweep = new PdcRoundSweep(() => sim);
    expect(sweep.sweep(round(0, 0, PDC.speed, 0), 200, 0)).toBe(false);
    expect(sweep.bursts).toBe(0);
    expect(sweep.duds).toBe(0);
    expect(sim.size()).toBe(2);
  });

  it('a pass inside the fuse but beyond PD_BURST_RADIUS bursts harmlessly (flak, owner take 15)', () => {
    const { sim } = makeSim();
    sim.spawn('raider', 100, PD_BURST_RADIUS + 20, -1, 0, HEAT_SEEKER, () => true);
    const sweep = new PdcRoundSweep(() => sim);
    expect(PD_FUSE_RADIUS).toBeGreaterThan(PD_BURST_RADIUS + 20);
    // The round ends (true) but the missile is untouched.
    expect(sweep.sweep(round(0, 0, PDC.speed, 0), 200, 0)).toBe(true);
    expect(sweep.duds).toBe(1);
    expect(sweep.hits).toBe(0);
    expect(sim.size()).toBe(1);
  });

  it('no missile owner ⇒ no hit', () => {
    expect(new PdcRoundSweep(() => undefined).sweep(round(0, 0, 1, 0), 10, 0)).toBe(false);
  });
});

describe('ProjectilePipeline with point defence', () => {
  function harness() {
    const sab = new Float32Array(8192);
    const b = slotBase(1);
    sab[b + SLOT_X_OFF] = 150; // a ship right on the round's line
    sab[b + SLOT_Y_OFF] = 0;
    const clock = { tick: 1000 };
    const hits: string[] = [];
    const { sim } = makeSim();
    const pipe = new ProjectilePipeline({
      sabF32: sab,
      serverTick: () => clock.tick,
      playerToSlot: [],
      getActiveShip: () => undefined,
      shipPoseCache: new Map(),
      playerSweep: () => null,
      swarmRegistry: { all: () => [{ id: 'ship', slot: 1, radius: 40, kind: 1 }], version: 0 },
      lingeringSlots: new Map(),
      applyDamage: (target) => { hits.push(target); return false; },
      ordnance: new PdcRoundSweep(() => sim),
    });
    return { pipe, clock, hits, sim };
  }
  const run = (h: ReturnType<typeof harness>, ticks: number): void => {
    for (let i = 0; i < ticks && h.pipe.size() > 0; i++) { h.pipe.advance(); h.clock.tick++; }
  };

  it('a PDC round flies through a ship and downs the missile behind it', () => {
    const h = harness();
    h.sim.spawn('raider', 600, 0, 0, -1, HEAT_SEEKER, () => true);
    h.pipe.spawn('capital-1', 0, 0, PDC.speed, 0, PDC.damage, PDC.radius, PDC.maxTicks, 'pdc');
    run(h, 200);
    expect(h.hits).toEqual([]);
    expect(h.sim.size()).toBe(0);
    expect(h.pipe.size()).toBe(0);
  });

  it('a gun round still hits the ship (only ordnance-only rounds take the sweep)', () => {
    const h = harness();
    const laser = getWeapon('autocannon');
    if (laser.mode !== 'projectile') throw new Error('autocannon is a projectile');
    h.pipe.spawn('capital-1', 0, 0, laser.speed, 0, laser.damage, laser.radius, laser.maxTicks, 'autocannon');
    run(h, 200);
    expect(h.hits).toEqual(['ship']);
  });
});

describe('CapitalTargetList ordnance candidates', () => {
  it('lists every missile as ordnance; hostile only by the missile\'s own launch rule', () => {
    const { sim } = makeSim();
    // The raider's missile homes on anything but its own side; the escort's
    // missile is friendly to capital-1.
    sim.spawn('raider', 100, 0, 0, -1, HEAT_SEEKER, (id) => id === 'capital-1');
    sim.spawn('escort', 200, 0, 0, -1, HEAT_SEEKER, (id) => id !== 'capital-1');
    const list = new CapitalTargetList();
    const out = list.build(1, [], [], undefined, (v) => sim.forEachMissileNear(0, 0, Infinity, v));
    expect(out.length).toBe(2);
    expect(list.cls.slice(0, 2)).toEqual([ORDNANCE_TARGET_CLASS, ORDNANCE_TARGET_CLASS]);
    const hostile = [0, 1].map((j) => list.hostileTo(j, 'capital-1', () => false));
    expect(hostile.sort()).toEqual([false, true]);
    expect(out.every((v) => v.id.startsWith('missile-'))).toBe(true);
    // Same tick ⇒ the same list, not rebuilt; next tick rebuilds.
    expect(list.build(1, [], [], undefined, () => {})).toBe(out);
    expect(list.build(2, [], [], undefined, () => {}).length).toBe(0);
  });
});
