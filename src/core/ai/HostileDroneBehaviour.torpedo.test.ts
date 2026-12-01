/**
 * Torpedo run (plan ordnance 3c): a torpedo bomber closes to its torpedoes'
 * reach, holds there and launches, breaks off while its energy cannot pay
 * another salvo, then runs in again. It is the cruise ship's hold
 * (`holdStation`) with a finite reach, not a new manoeuvre.
 */
import { describe, it, expect } from 'vitest';
import { HostileDroneBehaviour } from './HostileDroneBehaviour.js';
import { engagementProfile } from './pilot/engagementProfile.js';
import { getShipKind, type ShipKind } from '../../shared-types/shipKinds.js';
import { getWeapon, weaponAutoFireRange } from '../combat/WeaponCatalogue.js';
import { stepKinematic } from './pilotTestKit.js';
import type { AiEntity, AiSwarmView, AiWorldView, IAiNeighbourQuery } from '../contracts/IAiBehaviour.js';

const BOMBER = getShipKind('torpedo-bomber');
const REACH = weaponAutoFireRange(getWeapon('torpedo'));

function ship(id: string, x: number, y: number, allegiance = 'robots', kindId: string | null = null): AiSwarmView {
  return { id, x, y, vx: 0, vy: 0, allegiance, health: 100, maxHealth: 100, kindId };
}

interface Body { x: number; y: number; vx: number; vy: number; angle: number; angvel: number }

function view(tick: number, swarms: AiSwarmView[], neighbours?: IAiNeighbourQuery): AiWorldView {
  return { players: [], tick, dtSec: 1 / 60, swarms, ...(neighbours ? { neighbours } : {}) };
}

/** Fly a brain through the kinematic model for ticks [from, to). */
function run(b: HostileDroneBehaviour, kind: ShipKind, me: Body, swarms: AiSwarmView[], from: number, to: number, nb?: IAiNeighbourQuery) {
  let fired = 0;
  let firedAt: string | undefined;
  for (let t = from; t < to; t++) {
    const self: AiEntity = { id: 'me', ...me };
    const intent = b.tick(self, view(t + 1, swarms, nb));
    if (intent.fire) { fired++; firedAt = intent.fire.targetId; }
    stepKinematic(me, kind, intent);
  }
  return { fired, firedAt };
}

const origin = (): Body => ({ x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 });
const brain = (): HostileDroneBehaviour => new HostileDroneBehaviour(BOMBER);

describe('torpedo bomber — the run (plan ordnance 3c)', () => {
  it('profiles as a torpedo boat: holds at the torpedo reach, a launch is one slot (both tubes, paid once)', () => {
    const p = engagementProfile(BOMBER);
    expect(p.weaponMode).toBe('missile');
    expect(p.holdStation).toBe(true);
    expect(p.fireReach).toBe(REACH);
    expect(REACH).toBeGreaterThan(5000);
    expect(p.salvoEnergy).toBe(getWeapon('torpedo').energyCost);
    // A run is two launches: the live pool pays two, not three.
    expect(BOMBER.energyMax!).toBeGreaterThanOrEqual(2 * p.salvoEnergy);
    expect(BOMBER.energyMax!).toBeLessThan(3 * p.salvoEnergy);
  });

  it('closes on a capital just inside its reach and stops near it, launching from there', () => {
    const b = brain();
    const me = origin();
    // It spots a target inside its own reach (engageR = fireReach); orders
    // and aggro hand it farther ones. A point target (no kind): range is to the
    // hull, so a capital's size would only shift every number here.
    const target = [ship('cap', 0, REACH * 0.99, 'robots')];
    const r = run(b, BOMBER, me, target, 0, 60 * 40);
    const gap = Math.hypot(me.x, me.y - REACH * 0.99);
    expect(gap).toBeLessThan(REACH * 0.95);
    expect(gap).toBeGreaterThan(REACH * 0.6); // never bores in to laser range
    expect(r.fired).toBeGreaterThan(0);
    expect(r.firedAt).toBe('cap');
  });

  it('breaks off (opens the gap) once the salvo has drained its energy, then runs in again', () => {
    const b = brain();
    const me = origin();
    const capY = REACH * 0.99;
    const target = [ship('cap', 0, capY, 'robots')];
    run(b, BOMBER, me, target, 0, 60 * 40);
    const held = Math.hypot(me.x, me.y - capY);
    // Two launches go (the room's resolver spends them; here, by hand):
    // below one more salvo, it breaks off.
    const salvo = engagementProfile(BOMBER).salvoEnergy;
    expect(b.trySpendEnergy(salvo)).toBe(true);
    expect(b.trySpendEnergy(salvo)).toBe(true);
    run(b, BOMBER, me, target, 60 * 40, 60 * 44);
    const away = Math.hypot(me.x, me.y - capY);
    expect(away).toBeGreaterThan(held + 200);
    // Latched: past the salvo cost (~3 s of regen) it keeps opening the gap.
    run(b, BOMBER, me, target, 60 * 44, 60 * 54);
    expect(Math.hypot(me.x, me.y - capY)).toBeGreaterThan(away);
    // Recharged to RUN_IN_ENERGY_FRAC (~25 s), it closes back to the launch reach.
    run(b, BOMBER, me, target, 60 * 54, 60 * 90);
    expect(Math.hypot(me.x, me.y - capY)).toBeLessThan(away);
  });
});
