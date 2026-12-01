/**
 * Missile tracking — closest-bias lock + mid-flight re-acquisition (playtest
 * 2026-06-10 Issue 10: "missiles should bias tracking the closest enemy a lot
 * more"). Pure (no SectorRoom/Rapier/Colyseus): a mutable swarm registry + a
 * SAB pose buffer, observing locks via the `serverLogEvent` diag hook.
 *
 * Before the fix a heat-seeker locked ONCE at launch and, if that target died,
 * flew straight forever. The fix re-runs the closest-hostile selection from the
 * missile's current position every MISSILE_REACQUIRE_INTERVAL_TICKS while it has
 * no lock — so it chases the nearest remaining enemy.
 */
import { describe, it, expect } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { MissileSimulation } from './MissileSimulation.js';
import { getWeapon, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import {
  slotBase,
  SLOT_X_OFF,
  SLOT_Y_OFF,
  SLOT_VX_OFF,
  SLOT_VY_OFF,
} from '../../shared-types/sabLayout.js';

const HEAT_SEEKER = getWeapon('heat-seeker') as MissileWeaponDef;

interface DroneRec { id: string; slot: number; radius: number; kind: number }

function makeSim() {
  const drones = new Map<string, DroneRec>();
  const sabF32 = new Float32Array(4096);
  const events: Array<{ tag: string; data: Record<string, unknown> }> = [];

  function addDrone(id: string, slot: number, x: number, y: number, kind = 1): void {
    drones.set(id, { id, slot, radius: 8, kind });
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
    applyDamage: () => {},
    broadcastFired: () => {},
    broadcastDetonated: () => {},
    bus: new Bus(),
    serverLogEvent: (tag, data) => { events.push({ tag, data }); },
  });

  return { sim, drones, addDrone, events };
}

describe('MissileSimulation — closest-bias lock at launch', () => {
  it('locks the NEAREST hostile, not a farther one', () => {
    const { sim, addDrone, events } = makeSim();
    addDrone('swarm-far', 0, 800, 0);
    addDrone('swarm-near', 1, 200, 0);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true);
    const spawned = events.find((e) => e.tag === 'missile_spawned');
    expect(spawned?.data['lockedTargetId']).toBe('swarm-near');
  });
});

describe('MissileSimulation — mid-flight re-acquisition (Issue 10)', () => {
  it('re-locks the nearest remaining hostile when its target dies', () => {
    const { sim, drones, addDrone, events } = makeSim();
    addDrone('swarm-a', 0, 250, 0); // nearest → launch lock
    addDrone('swarm-b', 1, 600, 0); // farther → re-acq target after A dies
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true);
    expect(events.find((e) => e.tag === 'missile_spawned')?.data['lockedTargetId']).toBe('swarm-a');

    // Target A dies before the first advance → lock can't resolve → re-acquire
    // (ageTicks 0 % interval === 0 fires immediately) onto the remaining B.
    drones.delete('swarm-a');
    sim.advance();

    const reacq = events.find((e) => e.tag === 'missile_reacquired');
    expect(reacq, 'missile should re-acquire after its target died').toBeDefined();
    expect(reacq!.data['targetId']).toBe('swarm-b');
  });

  it('a missile with NO remaining hostile flies on (no spurious re-lock)', () => {
    const { sim, drones, addDrone, events } = makeSim();
    addDrone('swarm-a', 0, 250, 0);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true);
    drones.delete('swarm-a'); // no hostiles left at all
    for (let i = 0; i < 25; i++) sim.advance();
    expect(events.some((e) => e.tag === 'missile_reacquired')).toBe(false);
  });
});

describe('MissileSimulation — terrain is never a seeker lock', () => {
  it('skips a nearer asteroid (0), scrap / loot pod (3) and wreck piece (4) for the drone behind them', () => {
    const { sim, addDrone, events } = makeSim();
    addDrone('rock', 0, 100, 0, 0);
    addDrone('scrap-1', 1, 120, 0, 3);
    addDrone('wreck-1', 2, 140, 0, 4);
    addDrone('swarm-far', 3, 700, 0);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true);
    expect(events.find((e) => e.tag === 'missile_spawned')?.data['lockedTargetId']).toBe('swarm-far');
  });
});

describe('MissileSimulation — missiles follow the pilot lock (lock-to-fire #19)', () => {
  const spawnedLock = (events: Array<{ tag: string; data: Record<string, unknown> }>) =>
    events.find((e) => e.tag === 'missile_spawned')?.data['lockedTargetId'];

  it('homes on the LOCKED target even when another hostile is nearer', () => {
    const { sim, addDrone, events } = makeSim();
    addDrone('swarm-near', 0, 200, 0);
    addDrone('swarm-locked', 1, 0, 900);
    sim.spawn('player-a', 0, 0, 1, 0, HEAT_SEEKER, () => true, 'swarm-locked');
    expect(spawnedLock(events)).toBe('swarm-locked');
    for (let i = 0; i < 10; i++) sim.advance();
    const m = [...sim.live()][0]!;
    expect(m.lockedTargetId).toBe('swarm-locked');
    expect(events.some((e) => e.tag === 'missile_reacquired')).toBe(false);
  });

  it('keeps the lock past the nearest-pick reach limit', () => {
    const { sim, addDrone, events } = makeSim();
    const far = (HEAT_SEEKER.speed * HEAT_SEEKER.lifetimeTicks) / 60 + 500;
    addDrone('swarm-near', 0, 200, 0);
    addDrone('swarm-locked', 1, far, 0);
    sim.spawn('player-a', 0, 0, 1, 0, HEAT_SEEKER, () => true, 'swarm-locked');
    expect(spawnedLock(events)).toBe('swarm-locked');
  });

  it('no lock supplied ⇒ the nearest-hostile pick, unchanged', () => {
    const { sim, addDrone, events } = makeSim();
    addDrone('swarm-far', 0, 800, 0);
    addDrone('swarm-near', 1, 200, 0);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true, null);
    expect(spawnedLock(events)).toBe('swarm-near');
  });

  it('a lock that no longer resolves (gone / terrain / self) ⇒ the nearest pick', () => {
    for (const lock of ['swarm-gone', 'rock', 'player-a']) {
      const { sim, addDrone, events } = makeSim();
      addDrone('rock', 0, 100, 0, 0);
      addDrone('swarm-near', 1, 200, 0);
      sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true, lock);
      expect(spawnedLock(events), lock).toBe('swarm-near');
    }
  });

  it('the locked target lost mid-flight ⇒ re-acquires the nearest remaining hostile', () => {
    const { sim, drones, addDrone, events } = makeSim();
    addDrone('swarm-near', 0, 200, 0);
    addDrone('swarm-locked', 1, 600, 0);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true, 'swarm-locked');
    expect(spawnedLock(events)).toBe('swarm-locked');
    drones.delete('swarm-locked');
    sim.advance();
    expect(events.some((e) => e.tag === 'missile_lock_lost')).toBe(true);
    expect(events.find((e) => e.tag === 'missile_reacquired')?.data['targetId']).toBe('swarm-near');
  });
});
