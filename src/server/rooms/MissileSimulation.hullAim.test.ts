/**
 * Missiles on a capital aim at random hull points (owner 2026-12-01: "spread
 * through random parts of the hull for capitals"), not the centre. Pure harness
 * (no SectorRoom): a swarm registry + SAB pose buffer, seeded `random`.
 */
import { describe, it, expect } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { MissileSimulation } from './MissileSimulation.js';
import { getWeapon, type MissileWeaponDef } from '../../core/combat/WeaponCatalogue.js';
import { insideHull } from '../../core/combat/missileAimPoint.js';
import { shipCollisionParts } from '../../core/geometry/shipHullDecomp.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF, SLOT_ANGLE_OFF } from '../../shared-types/sabLayout.js';

const HEAT_SEEKER = getWeapon('heat-seeker') as MissileWeaponDef;

function makeSim(shipKind: string, angle = 0) {
  const sabF32 = new Float32Array(4096);
  const rec = { id: 'swarm-target', slot: 0, radius: 50, kind: 1, shipKind };
  const b = slotBase(0);
  sabF32[b + SLOT_X_OFF] = 0;
  sabF32[b + SLOT_Y_OFF] = 3000;
  sabF32[b + SLOT_ANGLE_OFF] = angle;
  let seed = 12345;
  const sim = new MissileSimulation({
    sabF32,
    serverTick: () => 0,
    playerToSlot: [],
    getActiveShip: () => undefined,
    shipPoseCache: new Map(),
    lingeringSlots: new Map(),
    lingeringPoseCache: new Map(),
    swarmRegistry: { get: (id) => (id === rec.id ? rec : null), all: function* () { yield rec; } },
    applyDamage: () => {},
    broadcastFired: () => {},
    broadcastDetonated: () => {},
    bus: new Bus(),
    random: () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; },
  });
  return sim;
}

describe('MissileSimulation — hull aim on capitals', () => {
  it('a 20-missile salvo on a battleship picks 20 different points inside the hull', () => {
    const sim = makeSim('battleship');
    for (let i = 0; i < 20; i++) sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true, 'swarm-target');
    const live = [...sim.live()];
    expect(live).toHaveLength(20);
    const parts = shipCollisionParts('battleship');
    const keys = new Set(live.map((m) => `${m.aimLx.toFixed(2)},${m.aimLy.toFixed(2)}`));
    expect(keys.size).toBe(20);
    for (const m of live) expect(insideHull(m.aimLx, m.aimLy, parts)).toBe(true);
  });

  it('a non-capital target keeps the centre aim', () => {
    const sim = makeSim('fighter');
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true, 'swarm-target');
    const m = [...sim.live()][0]!;
    expect(m.aimLx).toBe(0);
    expect(m.aimLy).toBe(0);
  });

  it('steers at the aim point turned by the target heading, not the centre', () => {
    const sim = makeSim('battleship', 0.7);
    sim.spawn('player-a', 0, 0, 0, 1, HEAT_SEEKER, () => true, 'swarm-target');
    const m = [...sim.live()][0]!;
    m.aimLx = 200; // pin a known local offset
    m.aimLy = 0;
    m.angle = 0;
    sim.advance();
    const wx = 200 * Math.cos(0.7);
    const wy = 3000 + 200 * Math.sin(0.7);
    // Desired heading to (wx, wy) from near the origin is negative (aim point is at +x).
    const desired = Math.atan2(-wx, wy);
    expect(Math.sign(m.angle)).toBe(Math.sign(desired));
    expect(m.angle).not.toBe(0);
  });
});
