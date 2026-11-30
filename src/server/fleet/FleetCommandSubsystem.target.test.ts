/**
 * Ship intent S1: a ship holds a Course (move / stop / salvage) and a Target
 * side by side. An Attack sets the Target and leaves the Course (a moving
 * ship keeps moving); Stop drops the Course and keeps the Target; Clear drops
 * the Target and keeps the Course. Every ship of a whole squad takes the
 * Target, not just the leader.
 */
import { describe, it, expect } from 'vitest';
import { FleetCommandSubsystem, type FleetCommandHooks, type FleetPose } from './FleetCommandSubsystem.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { FleetOrder } from '../../shared-types/messages/fleetStatusMessages.js';

const FIGHTER = { kind: getShipKind('fighter') };

function harness() {
  const issued: Array<[string, FleetOrder['kind']]> = [];
  const hooks: FleetCommandHooks = {
    ownerOf: () => 'alice',
    readPose: (_id, out: FleetPose) => { Object.assign(out, { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 }); return true; },
    orderIssued: (id, o) => issued.push([id, o.kind]),
  };
  const sys = new FleetCommandSubsystem(hooks, { disabled: false });
  for (const id of ['a', 'b', 'c']) sys.attach(id, 'alice', FIGHTER, { x: 0, y: 0 });
  return { sys, issued };
}

describe('FleetCommandSubsystem — Course and Target are separate slots (ship intent S1)', () => {
  it('an Attack sets the Target and keeps a running Move', () => {
    const { sys, issued } = harness();
    sys.applyOrder('alice', ['a'], { kind: 'move', x: 5000, y: 0 });
    issued.length = 0;
    sys.applyOrder('alice', ['a'], { kind: 'attack', targetId: 'swarm-9' });
    const o = sys.ordersOf('a')!;
    expect(o.order?.kind).toBe('move');
    expect(o.target).toBe('swarm-9');
    expect(issued).toEqual([['a', 'attack']]);
    const st = sys.statusFor('alice').find((s) => s.id === 'a')!;
    expect(st.order?.kind).toBe('move');
    expect(st.targetId).toBe('swarm-9');
  });

  it('Stop drops the Course only; Clear drops the Target only', () => {
    const { sys } = harness();
    sys.applyOrder('alice', ['a'], { kind: 'move', x: 5000, y: 0 });
    sys.applyOrder('alice', ['a'], { kind: 'attack', targetId: 'swarm-9' });
    sys.applyOrder('alice', ['a'], { kind: 'stop' });
    expect(sys.ordersOf('a')!.order?.kind).toBe('stop');
    expect(sys.ordersOf('a')!.target).toBe('swarm-9');
    sys.applyOrder('alice', ['a'], { kind: 'move', x: 100, y: 0 });
    sys.setTarget('alice', ['a'], null);
    expect(sys.ordersOf('a')!.order?.kind).toBe('move');
    expect(sys.ordersOf('a')!.target).toBeNull();
  });

  it('every ship of a whole squad takes the Target, not just its leader', () => {
    const { sys } = harness();
    expect(sys.formSquad('alice', ['a', 'b', 'c'])).not.toBeNull();
    sys.applyOrder('alice', ['a', 'b', 'c'], { kind: 'attack', targetId: 'swarm-9' });
    for (const id of ['a', 'b', 'c']) expect(sys.ordersOf(id)!.target, id).toBe('swarm-9');
  });

  it('a Target on a ship not owned by the caller is ignored', () => {
    const { sys } = harness();
    expect(sys.setTarget('bob', ['a'], 'swarm-9')).toEqual([]);
    expect(sys.ordersOf('a')!.target).toBeNull();
  });
});
