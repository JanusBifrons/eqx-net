import { describe, expect, it } from 'vitest';
import { FLOCK_LEADER_CLEAR_SEP_FRAC } from '../../core/ai/hostileDroneTuning.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import { escortRing } from '../livingworld/FlagshipDirector.js';
import { formationSlotOffset, makeFleetSpreadScratch, spreadMoveSlots } from './fleetSpreadMove.js';
import { followSquadLeader, squadFollowSlot } from './squadFollowSlot.js';

const ships = new Map<string, { kind: string }>([
  ['L', { kind: 'fighter' }], ['a', { kind: 'fighter' }], ['b', { kind: 'heavy' }], ['c', { kind: 'fighter' }],
]);
const members = ['a', 'L', 'b', 'c'];
const F_SEP = shipTuning(getShipKind('fighter')).flockSeparation;
const H_SEP = shipTuning(getShipKind('heavy')).flockSeparation;
/** Slot sizes in squad order: L (lead), a, b (heavy), c. */
const SIZES = [F_SEP, F_SEP, H_SEP, F_SEP];
const spacing = F_SEP;

describe('squadFollowSlot (formations F2b)', () => {
  it('the leader has no slot (slot 0 is its own place)', () => {
    expect(squadFollowSlot(members, 'L', 'L', ships)).toBeUndefined();
  });

  it('followers take wedge slots 1, 2, 3 in squad order, each sized by its own ship', () => {
    const want = { along: 0, across: 0 };
    const got = (id: string): { along: number; across: number } => {
      const o = squadFollowSlot(members, 'L', id, ships)!;
      return { along: o.along, across: o.across };
    };
    expect(got('a')).toEqual({ ...formationSlotOffset(1, SIZES, 'wedge', want) });
    expect(got('b')).toEqual({ ...formationSlotOffset(2, SIZES, 'wedge', want) });
    expect(got('c')).toEqual({ ...formationSlotOffset(3, SIZES, 'wedge', want) });
    // A fighter beside fighters sits at fighter spacing; the heavy's step is
    // the mean of the two neighbours' sizes.
    expect(Math.hypot(got('a').along, got('a').across)).toBeCloseTo(F_SEP, 6);
    expect(Math.hypot(got('b').along, got('b').across)).toBeCloseTo((F_SEP + H_SEP) / 2, 6);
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
    spreadMoveSlots(4, 1000, 0, s, 'wedge');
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
      setFlockFollow: (l: string, m: readonly string[], s?: { along: number; across: number }) => calls.push(['follow', l, m, s && { along: s.along, across: s.across }]),
    } as unknown as Parameters<typeof followSquadLeader>[0];
    followSquadLeader(brain, 'L', members, 'a', ships);
    expect(calls).toEqual([
      ['hunt', false], ['leash'],
      ['follow', 'L', members, { ...formationSlotOffset(1, SIZES, 'wedge', { along: 0, across: 0 }) }],
    ]);
  });
});

describe('squadFollowSlot: mixed group (battleship + 6 fighters, Line abreast): escort ring', () => {
  const BB = getShipKind('battleship');
  const mixed = new Map<string, { kind: string }>([['bb', { kind: 'battleship' }]]);
  const ids = ['bb'];
  for (let i = 1; i <= 6; i++) { mixed.set(`f${i}`, { kind: 'fighter' }); ids.push(`f${i}`); }
  const RING = escortRing('battleship', 'fighter');
  const slot = (id: string) => squadFollowSlot(ids, 'bb', id, mixed, 'lineAbreast')!;

  it('each fighter screens the battleship at its escort ring (one capital: the ring is round the lead)', () => {
    for (let i = 1; i <= 6; i++) {
      const s = slot(`f${i}`);
      expect(Math.hypot(s.along, s.across), `f${i}`).toBeCloseTo(RING, 6);
    }
  });

  it('the fighters are spread evenly round the ring, the first dead ahead', () => {
    for (let i = 1; i <= 6; i++) {
      const s = slot(`f${i}`), a = (2 * Math.PI * (i - 1)) / 6;
      expect(s.along).toBeCloseTo(RING * Math.cos(a), 6);
      expect(s.across).toBeCloseTo(RING * Math.sin(a), 6);
    }
  });

  it("a temporary squad's travel heading rides the slot (absent: none)", () => {
    expect(squadFollowSlot(ids, 'bb', 'f1', mixed, 'lineAbreast', 1.25)!.heading).toBe(1.25);
    expect(squadFollowSlot(ids, 'bb', 'f1', mixed, 'lineAbreast')!.heading).toBeUndefined();
  });

  it("each slot keeps clear of the battleship's hull, and every station lies outside that keep-out", () => {
    const s = slot('f1');
    expect(s.leaderClear).toBeCloseTo(BB.radius + getShipKind('fighter').radius + FLOCK_LEADER_CLEAR_SEP_FRAC * F_SEP, 9);
    for (let i = 1; i <= 6; i++) expect(Math.hypot(slot(`f${i}`).along, slot(`f${i}`).across)).toBeGreaterThan(s.leaderClear!);
  });
});

describe('spreadMoveSlots: mixed sizes', () => {
  it('the largest mover takes the lead slot; each slot is sized by the ship on it', () => {
    const BB_SEP = shipTuning(getShipKind('battleship')).flockSeparation;
    const s = makeFleetSpreadScratch(8);
    // Battleship last and farthest back, the fighters scattered ahead of it.
    for (let i = 0; i < 6; i++) { s.offX[i] = 200 * i; s.offY[i] = 300 * (i - 2.5); s.size[i] = F_SEP; } // centred on y = 0: travel is +x
    s.offX[6] = -8000; s.offY[6] = 0; s.size[6] = BB_SEP;
    spreadMoveSlots(7, 40000, 0, s, 'lineAbreast');
    expect(s.outX[6]).toBeCloseTo(40000, 6);
    expect(s.outY[6]).toBeCloseTo(0, 6);
    const ys = [0, 1, 2, 3, 4, 5].map((i) => s.outY[i]!).sort((a, b) => a - b);
    const near = (BB_SEP + F_SEP) / 2;
    expect(ys[2]).toBeCloseTo(-near, 6);
    expect(ys[3]).toBeCloseTo(near, 6);
    expect(ys[4]! - ys[3]!).toBeCloseTo(F_SEP, 6);
    expect(ys[1]! - ys[0]!).toBeCloseTo(F_SEP, 6);
  });
});
