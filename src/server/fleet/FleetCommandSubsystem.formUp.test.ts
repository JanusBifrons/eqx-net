/**
 * Formations F3 "Form up, then go": a Move on 2+ loose ships makes a
 * TEMPORARY squad on the squad path (when the followers can turn into it:
 * `formUpFits`). Leader = the largest hull (ties: the one the spread gave
 * the lead slot, else the
 * first id); the others follow in their formation slots (F2b); the leader
 * flies the Move at the group pace (F1) and waits until the followers are on
 * their slots (the leader-wait, `core/ai/formUpWait.ts`). The squad
 * dissolves when the Move completes or a new order replaces it, and every
 * member then flies to its own slot round the goal: the layout the group
 * Move's ONE slot generator gives (`spreadMoveSlots`). A player-made squad
 * is never touched, and a single-ship Move is unchanged.
 */
import { describe, it, expect } from 'vitest';
import { FleetCommandSubsystem, type FleetCommandHooks, type FleetPose } from './FleetCommandSubsystem.js';
import { turnSlotsToHeading } from './fleetFormUp.js';
import { clearFleetOrder } from './fleetShipOrders.js';
import { groupSlotOffset, makeFleetSpreadScratch, spreadMoveSlots } from './fleetSpreadMove.js';
import { formationSlotPoint, makeFormationSlotPoint } from '../../core/ai/flocking.js';
import { FLOCK_SLOT_HEADING_MIN_FRAC } from '../../core/ai/hostileDroneTuning.js';
import { facingOf, makePilotHandling } from '../../core/ai/virtualPilot.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { ShipKind } from '../../shared-types/shipKinds/types.js';
import { shipBodyMass, shipTuning } from '../../shared-types/shipScale/tuning.js';
import type { FleetOrder } from '../../shared-types/messages/fleetStatusMessages.js';

const FIGHTER = getShipKind('fighter');
const GUNSHIP = getShipKind('gunship');
const DESTROYER = getShipKind('destroyer');
const GOAL_X = 40000;

function harness() {
  const owners = new Map<string, string>();
  const kinds = new Map<string, ShipKind>();
  const poses = new Map<string, FleetPose>();
  const issued: Array<{ id: string; order: FleetOrder }> = [];
  let now = 0;
  const hooks: FleetCommandHooks = {
    ownerOf: (id) => owners.get(id) ?? null,
    readPose: (id, out) => {
      const p = poses.get(id);
      if (!p) return false;
      Object.assign(out, p);
      return true;
    },
    orderIssued: (id, order) => { issued.push({ id, order: { ...order } }); },
  };
  const sys = new FleetCommandSubsystem(hooks, { disabled: false, now: () => now });
  const add = (id: string, kind: ShipKind, x: number, y: number): void => {
    owners.set(id, 'alice');
    kinds.set(id, kind);
    // Facing +x (toward the goal): forward = (-sin a, cos a).
    poses.set(id, { x, y, vx: 0, vy: 0, angle: -Math.PI / 2, angvel: 0 });
    sys.attach(id, 'alice', { kind }, { x, y });
  };
  const setNow = (t: number): void => { now = t; };
  return { sys, add, poses, kinds, issued, setNow };
}

/** The four mixed ships of the brief, the destroyer not first. */
function fourMixed() {
  const h = harness();
  h.add('f1', FIGHTER, 0, 0);
  h.add('g', GUNSHIP, 0, 3000);
  h.add('d', DESTROYER, -2000, 6000);
  h.add('f2', FIGHTER, 0, 9000);
  return h;
}

const lastIssued = (issued: Array<{ id: string; order: FleetOrder }>, id: string) => {
  for (let i = issued.length - 1; i >= 0; i--) if (issued[i]!.id === id) return issued[i]!.order;
  return undefined;
};

/** Put every follower on its slot beside the leader's live pose (F2b frame). */
function placeOnSlots(h: ReturnType<typeof harness>): void {
  const sq = h.sys.squadOf('d')!;
  const lp = h.poses.get(sq.leaderId)!;
  // Slot sizes in squad order (the leader first), as the follow slots.
  const order = [sq.leaderId, ...sq.memberIds.filter((m) => m !== sq.leaderId)];
  const sizes = order.map((m) => shipTuning(h.kinds.get(m)!).flockSeparation);
  const kindIds = order.map((m) => h.kinds.get(m)!.id); // mixed: the escorts ring the capitals
  const out = makeFormationSlotPoint();
  let k = 0;
  for (const m of sq.memberIds) {
    if (m === sq.leaderId) continue;
    k++;
    const o = groupSlotOffset(k, sizes.length, sizes, kindIds, 'wedge', { along: 0, across: 0 });
    const cruise = makePilotHandling(h.kinds.get(m)!, shipBodyMass(h.kinds.get(m)!)).cruiseSpeed;
    formationSlotPoint(lp.x, lp.y, lp.vx, lp.vy, sq.heading ?? lp.angle, o.along, o.across, cruise * FLOCK_SLOT_HEADING_MIN_FRAC, out);
    const p = h.poses.get(m)!;
    p.x = out.x; p.y = out.y;
  }
}

describe('FleetCommandSubsystem — form up, then go (formations F3)', () => {
  it('a Move on 4 mixed ships makes a temporary squad led by the largest hull; the others follow', () => {
    const h = fourMixed();
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: GOAL_X, y: 0 });
    const sq = h.sys.squadOf('f1');
    expect(sq, 'a temporary squad').not.toBeNull();
    expect(sq!.temporary).toBe(true);
    expect(sq!.leaderId, 'the largest hull leads').toBe('d');
    expect([...sq!.memberIds].sort()).toEqual(['d', 'f1', 'f2', 'g']);
    for (const id of ['g', 'f2']) expect(h.sys.squadOf(id)).toBe(sq);
    // The leader flies the Move to the goal (the lead slot) at the group pace.
    const lo = h.sys.ordersOf('d')!.order as { kind: 'move'; x: number; y: number; speed: number };
    expect(lo.kind).toBe('move');
    expect(lo.x).toBeCloseTo(GOAL_X, 6);
    expect(lo.y).toBeCloseTo(0, 6);
    const pace = Math.min(...[FIGHTER, GUNSHIP, DESTROYER].map((k) => makePilotHandling(k, shipBodyMass(k)).cruiseSpeed));
    expect(lo.speed * makePilotHandling(DESTROYER, shipBodyMass(DESTROYER)).maxSpeed).toBeCloseTo(pace, 6);
    // Members follow (no order of their own) once the roles are applied.
    h.sys.refreshSquads();
    for (const id of ['f1', 'g', 'f2']) {
      expect(h.sys.ordersOf(id)!.order).toBeNull();
      expect(h.sys.squadFollowOf(id)).toBe('d');
    }
    // The owner's panel never sees a temporary squad; members show their slot Move.
    for (const s of h.sys.statusFor('alice')) {
      expect(s.squadId).toBeNull();
      expect(s.order?.kind).toBe('move');
    }
  });

  it('ties for the largest hull go to the first id', () => {
    const h = harness();
    h.add('a', FIGHTER, 0, 0);
    h.add('b', FIGHTER, 0, 500);
    h.sys.applyOrder('alice', ['a', 'b'], { kind: 'move', x: GOAL_X, y: 0 });
    expect(h.sys.squadOf('b')!.leaderId).toBe('a');
  });

  it('the leader waits until the followers are on their slots, then goes', () => {
    const h = fourMixed();
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: GOAL_X, y: 0 });
    const paced = (h.sys.ordersOf('d')!.order as { speed: number }).speed;
    h.sys.refreshSquads();
    expect((lastIssued(h.issued, 'd') as { speed: number }).speed, 'scattered: hold').toBe(0);
    h.setNow(500);
    placeOnSlots(h);
    h.sys.refreshSquads();
    expect((lastIssued(h.issued, 'd') as { speed: number }).speed, 'formed: go at the group pace').toBeCloseTo(paced, 9);
    // The stored order never changed.
    expect((h.sys.ordersOf('d')!.order as { speed: number }).speed).toBeCloseTo(paced, 9);
  });

  it('a stuck follower never freezes the group: the wait times out', () => {
    const h = fourMixed();
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: GOAL_X, y: 0 });
    h.sys.refreshSquads();
    expect((lastIssued(h.issued, 'd') as { speed: number }).speed).toBe(0);
    h.setNow(10 * 60 * 1000);
    h.sys.refreshSquads();
    expect((lastIssued(h.issued, 'd') as { speed: number }).speed).toBeGreaterThan(0);
  });

  it('dissolves on arrival: every member flies to its own slot round the goal (the spreadMoveSlots layout, in the leader frame)', () => {
    const h = fourMixed();
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: GOAL_X, y: 0 });
    h.sys.refreshSquads();
    // The leader's travel completed (the room's `completeHullTravel`).
    clearFleetOrder(h.sys.ordersOf('d')!);
    h.sys.refreshSquads();
    for (const id of ['f1', 'g', 'd', 'f2']) expect(h.sys.squadOf(id), id).toBeNull();
    // The followers' own Moves = the slots the one generator lays out at the goal.
    const ids = ['f1', 'g', 'd', 'f2'];
    const s = makeFleetSpreadScratch(8);
    const start = [[0, 0], [0, 3000], [-2000, 6000], [0, 9000]];
    ids.forEach((id, i) => { s.offX[i] = start[i]![0]!; s.offY[i] = start[i]![1]!; s.size[i] = shipTuning(h.kinds.get(id)!).flockSeparation; s.kind[i] = h.kinds.get(id)!.id; });
    spreadMoveSlots(4, GOAL_X, 0, s, 'wedge');
    // Turned into the frame the squad flies them in: the leader (d) to the goal.
    turnSlotsToHeading(4, GOAL_X, 0, s, facingOf(GOAL_X - start[2]![0]!, 0 - start[2]![1]!));
    const want = ids.map((_, i) => `${s.outX[i]!.toFixed(3)},${s.outY[i]!.toFixed(3)}`).sort();
    const got = ['f1', 'g', 'f2'].map((id) => {
      const o = h.sys.ordersOf(id)!.order as { kind: 'move'; x: number; y: number };
      expect(o.kind).toBe('move');
      return `${o.x.toFixed(3)},${o.y.toFixed(3)}`;
    });
    got.push(`${GOAL_X.toFixed(3)},${(0).toFixed(3)}`);
    expect(got.sort()).toEqual(want);
  });

  it('an Attack is a Target beside the Move: the temporary squad flies on (ship intent S1)', () => {
    const h = fourMixed();
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: GOAL_X, y: 0 });
    h.sys.refreshSquads();
    const sq = h.sys.squadOf('g');
    h.sys.applyOrder('alice', ['g'], { kind: 'attack', targetId: 'enemy' });
    h.sys.refreshSquads();
    expect(h.sys.ordersOf('g')!.target).toBe('enemy');
    for (const id of ['f1', 'g', 'd', 'f2']) expect(h.sys.squadOf(id), id).toBe(sq);
    expect(h.sys.ordersOf('d')!.order?.kind, 'the leader keeps its Move').toBe('move');
  });

  it('dissolves when a new order replaces the Move; the others carry on to their slots', () => {
    const h = fourMixed();
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: GOAL_X, y: 0 });
    h.sys.refreshSquads();
    h.sys.applyOrder('alice', ['g'], { kind: 'stop' });
    for (const id of ['f1', 'g', 'd', 'f2']) expect(h.sys.squadOf(id), id).toBeNull();
    expect(h.sys.ordersOf('g')!.order).toEqual({ kind: 'stop' });
    expect(h.sys.ordersOf('f1')!.order?.kind).toBe('move');
    expect(h.sys.ordersOf('f2')!.order?.kind).toBe('move');
    expect(h.sys.ordersOf('d')!.order?.kind, 'the leader keeps its Move').toBe('move');
    expect(h.sys.squadFollowOf('f1')).toBeNull();
  });

  it('a second Move to the same ships re-forms one temporary squad', () => {
    const h = fourMixed();
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: GOAL_X, y: 0 });
    h.sys.refreshSquads();
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: -GOAL_X, y: 0 });
    const sq = h.sys.squadOf('g')!;
    expect(sq.temporary).toBe(true);
    expect(sq.leaderId).toBe('d');
    expect((h.sys.ordersOf('d')!.order as { x: number }).x).toBeCloseTo(-GOAL_X, 6);
    expect(h.sys.exportState().squads, 'never saved').toEqual([]);
  });

  it('a player-made squad is never dissolved or taken into a temporary squad', () => {
    const h = fourMixed();
    const real = h.sys.formSquad('alice', ['f1', 'g'])!;
    // Whole squad + loose ships: the old group Move, the squad intact.
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: GOAL_X, y: 0 });
    expect(h.sys.squadOf('f1')!.id).toBe(real.squadId);
    expect(h.sys.squadOf('f1')!.temporary).toBe(false);
    expect(h.sys.squadOf('d')).toBeNull();
    expect(h.sys.ordersOf('d')!.order?.kind).toBe('move');
    // A Move on the squad alone: the leader takes it, as before.
    h.sys.applyOrder('alice', ['f1', 'g'], { kind: 'move', x: 100, y: 0 });
    h.sys.refreshSquads();
    clearFleetOrder(h.sys.ordersOf('f1')!);
    h.sys.refreshSquads();
    expect(h.sys.squadOf('g')!.id, 'arrival never dissolves a player squad').toBe(real.squadId);
  });

  it('a single-ship Move is unchanged (no squad)', () => {
    const h = fourMixed();
    h.sys.applyOrder('alice', ['g'], { kind: 'move', x: 100, y: 200 });
    expect(h.sys.squadOf('g')).toBeNull();
    expect(h.sys.ordersOf('g')!.order).toEqual({ kind: 'move', x: 100, y: 200, speed: 1 });
  });

  it('a member its owner takes the controls of leaves: the temporary squad dissolves', () => {
    const h = fourMixed();
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: GOAL_X, y: 0 });
    h.sys.refreshSquads();
    h.sys.detach('g', { keepSquad: true });
    expect(h.sys.squadOf('f1')).toBeNull();
    expect(h.sys.squadOf('g')).toBeNull();
    expect(h.sys.ordersOf('f1')!.order?.kind).toBe('move');
  });
  it('runningOrder gives a follower its slot Move (lazy sectors: a parked follower keeps flying it)', () => {
    const h = fourMixed();
    h.sys.applyOrder('alice', ['f1', 'g', 'd', 'f2'], { kind: 'move', x: GOAL_X, y: 0 });
    const lead = h.sys.squadOf('d')!.leaderId;
    expect(h.sys.runningOrder(lead)).toBe(h.sys.ordersOf(lead)!.order);
    for (const id of ['f1', 'g', 'd', 'f2']) {
      if (id === lead) continue;
      expect(h.sys.ordersOf(id)!.order).toBeNull();
      const o = h.sys.runningOrder(id);
      expect(o?.kind).toBe('move');
      if (o?.kind === 'move') expect(Math.abs(o.x - GOAL_X)).toBeLessThan(GOAL_X / 2);
    }
    expect(h.sys.runningOrder('nobody')).toBeNull();
  });
});
