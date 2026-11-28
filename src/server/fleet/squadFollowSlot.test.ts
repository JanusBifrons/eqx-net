import { describe, expect, it } from 'vitest';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import { formationSlotOffset, makeFleetSpreadScratch, spreadMoveSlots } from './fleetSpreadMove.js';
import { followSquadLeader, squadFollowSlot } from './squadFollowSlot.js';

const ships = new Map<string, { kind: string }>([
  ['L', { kind: 'fighter' }], ['a', { kind: 'fighter' }], ['b', { kind: 'heavy' }], ['c', { kind: 'fighter' }],
]);
const members = ['a', 'L', 'b', 'c'];
const spacing = Math.max(shipTuning(getShipKind('fighter')).flockSeparation, shipTuning(getShipKind('heavy')).flockSeparation);

describe('squadFollowSlot (formations F2b)', () => {
  it('the leader has no slot (slot 0 is its own place)', () => {
    expect(squadFollowSlot(members, 'L', 'L', ships)).toBeUndefined();
  });

  it('followers take wedge slots 1, 2, 3 in squad order, spaced by the largest member', () => {
    const want = { along: 0, across: 0 };
    const got = (id: string): { along: number; across: number } => ({ ...squadFollowSlot(members, 'L', id, ships)! });
    expect(got('a')).toEqual({ ...formationSlotOffset(1, spacing, 'wedge', want) });
    expect(got('b')).toEqual({ ...formationSlotOffset(2, spacing, 'wedge', want) });
    expect(got('c')).toEqual({ ...formationSlotOffset(3, spacing, 'wedge', want) });
    // Rank 1 sits behind and to the left / right of the leader.
    expect(got('a').along).toBeLessThan(0);
    expect(got('a').across).toBeGreaterThan(0);
    expect(got('b').across).toBeLessThan(0);
  });

  it('is the same layout a group Move lays out (one slot generator)', () => {
    // A group Move east from the origin: its lead slot sits on the goal, and
    // slot k = goal + forward·along + left·across (forward +x, left +y).
    const s = makeFleetSpreadScratch(4);
    for (let i = 0; i < 4; i++) { s.offX[i] = 0; s.offY[i] = 0; s.size[i] = spacing; }
    spreadMoveSlots(4, 1000, 0, spacing, s, 'wedge');
    const a = formationSlotOffset(1, spacing, 'wedge', { along: 0, across: 0 });
    expect(s.slotX[1]).toBeCloseTo(1000 + a.along, 6);
    expect(s.slotY[1]).toBeCloseTo(a.across, 6);
  });

  it('keepShape and non-members fly the cohesion pack (no slot)', () => {
    expect(squadFollowSlot(members, 'L', 'a', ships, 'keepShape')).toBeUndefined();
    expect(squadFollowSlot(members, 'L', 'zz', ships)).toBeUndefined();
  });
});

describe('followSquadLeader', () => {
  it('hands the brain its slot with the follow order, and drops hunt + leash', () => {
    const calls: unknown[][] = [];
    const brain = {
      setHunt: (on: boolean) => calls.push(['hunt', on]),
      clearGuardPost: () => calls.push(['leash']),
      setFlockFollow: (l: string, m: readonly string[], s?: { along: number; across: number }) => calls.push(['follow', l, m, s && { ...s }]),
    } as unknown as Parameters<typeof followSquadLeader>[0];
    followSquadLeader(brain, 'L', members, 'a', ships);
    expect(calls).toEqual([
      ['hunt', false], ['leash'],
      ['follow', 'L', members, { ...formationSlotOffset(1, spacing, 'wedge', { along: 0, across: 0 }) }],
    ]);
  });
});
