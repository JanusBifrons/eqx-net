/**
 * Sensors S7b (#19): a guided missile picks a NEW target (at launch with no
 * pilot lock, or the re-acquire every 10 ticks) only from what its owner's
 * side SEES (`deps.sees`, production `SensorSubsystem.aiSees`). A missile
 * already homing keeps its target when it turns unseen: the lock holds.
 * Absent `sees` (sensors off): unchanged. Guide: docs/architecture/sensors.md.
 */
import { describe, it, expect } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { MissileSimulation } from './MissileSimulation.js';
import { missileMayPick, type MissileSees } from './missileSight.js';
import { getWeapon, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';

const HEAT_SEEKER = getWeapon('heat-seeker') as MissileWeaponDef;

interface DroneRec { id: string; slot: number; radius: number; kind: number }

function makeSim(sees?: MissileSees) {
  const drones = new Map<string, DroneRec>();
  const sabF32 = new Float32Array(4096);
  const events: Array<{ tag: string; data: Record<string, unknown> }> = [];
  const addDrone = (id: string, slot: number, x: number, y: number): void => {
    drones.set(id, { id, slot, radius: 8, kind: 1 });
    sabF32[slotBase(slot) + SLOT_X_OFF] = x;
    sabF32[slotBase(slot) + SLOT_Y_OFF] = y;
  };
  const sim = new MissileSimulation({
    sabF32, serverTick: () => 0, playerToSlot: [], getActiveShip: () => undefined, shipPoseCache: new Map(),
    lingeringSlots: new Map(), lingeringPoseCache: new Map(),
    swarmRegistry: { get: (id) => drones.get(id) ?? null, all: function* () { yield* drones.values(); } },
    applyDamage: () => {}, broadcastFired: () => {}, broadcastDetonated: () => {}, bus: new Bus(),
    serverLogEvent: (tag, data) => { events.push({ tag, data }); }, sees,
  });
  const lockedAtLaunch = (): unknown => events.find((e) => e.tag === 'missile_spawned')?.data['lockedTargetId'];
  return { sim, drones, addDrone, events, lockedAtLaunch };
}

describe('sensors S7b: missileMayPick', () => {
  it('asks the predicate with the owner and target; absent predicate: always', () => {
    const asked: string[] = [];
    const sees: MissileSees = (o, t) => { asked.push(`${o}>${t}`); return t === 'seen'; };
    expect(missileMayPick(sees, 'swarm-1', 'seen')).toBe(true);
    expect(missileMayPick(sees, 'swarm-1', 'hidden')).toBe(false);
    expect(asked).toEqual(['swarm-1>seen', 'swarm-1>hidden']);
    expect(missileMayPick(undefined, 'swarm-1', 'hidden')).toBe(true);
  });
});

describe('sensors S7b: a missile picks only what its side sees', () => {
  it('at launch: skips a nearer unseen drone for a seen one, asking by the owner', () => {
    const owners = new Set<string>();
    const { sim, addDrone, lockedAtLaunch } = makeSim((o, t) => { owners.add(o); return t !== 'swarm-near'; });
    addDrone('swarm-near', 0, 200, 0);
    addDrone('swarm-far', 1, 800, 0);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true);
    expect(lockedAtLaunch()).toBe('swarm-far');
    expect([...owners]).toEqual(['player-a']);
  });

  it('at launch: nothing seen means no lock', () => {
    const { sim, addDrone, lockedAtLaunch } = makeSim(() => false);
    addDrone('swarm-a', 0, 200, 0);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true);
    expect(lockedAtLaunch()).toBeNull();
  });

  it('re-acquire: never onto an unseen drone; picks it once seen', () => {
    const seen = new Set(['swarm-a']);
    const { sim, drones, addDrone, events, lockedAtLaunch } = makeSim((_o, t) => seen.has(t));
    addDrone('swarm-a', 0, 250, 0);
    addDrone('swarm-b', 1, 600, 0);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true);
    expect(lockedAtLaunch()).toBe('swarm-a');
    drones.delete('swarm-a'); // its target dies: re-acquire runs
    for (let i = 0; i < 25; i++) sim.advance();
    expect(events.some((e) => e.tag === 'missile_reacquired')).toBe(false);
    seen.add('swarm-b');
    for (let i = 0; i < 25; i++) sim.advance();
    expect(events.find((e) => e.tag === 'missile_reacquired')?.data['targetId']).toBe('swarm-b');
  });

  it('the lock holds: a pick or a pilot lock that turns unseen keeps homing', () => {
    const seen = new Set(['swarm-a']);
    const { sim, addDrone, events, lockedAtLaunch } = makeSim((_o, t) => seen.has(t));
    addDrone('swarm-a', 0, 2000, 0);
    addDrone('swarm-b', 1, 0, 2000);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true);
    expect(lockedAtLaunch()).toBe('swarm-a');
    // A pilot's completed lock on an unseen drone: no scan, the missile homes on it.
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true, 'swarm-b');
    expect(events.filter((e) => e.tag === 'missile_spawned')[1]?.data['lockedTargetId']).toBe('swarm-b');
    seen.clear(); // both go unseen mid-flight
    for (let i = 0; i < 20; i++) sim.advance();
    expect(events.some((e) => e.tag === 'missile_lock_lost')).toBe(false);
    const locked = [...sim.live()].map((m) => m.lockedTargetId).sort();
    expect(locked).toEqual(['swarm-a', 'swarm-b']);
  });

  it('sensors off (no predicate): the nearest drone, as before', () => {
    const { sim, addDrone, lockedAtLaunch } = makeSim();
    addDrone('swarm-near', 0, 200, 0);
    addDrone('swarm-far', 1, 800, 0);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true);
    expect(lockedAtLaunch()).toBe('swarm-near');
  });
});
