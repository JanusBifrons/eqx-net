/**
 * Trailer B1: an escort squad flies its formation shape on the ship it
 * escorts (a V on a flown ship), not a loose pack. The escorted ship takes
 * slot 0 and the squad members slots 1, 2, ... in squad order, from the one
 * slot generator (`squadFollowSlot`); Keep shape stays the cohesion pack.
 */
import { describe, expect, it } from 'vitest';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import { formationSlotOffset } from './fleetSpreadMove.js';
import { followEscorted } from './squadFollowSlot.js';
import { FLOCK_ESCORT_SPACING_FRAC } from '../../core/ai/hostileDroneTuning.js';

const ships = new Map<string, { kind: string }>([
  ['boss', { kind: 'fighter' }], ['a', { kind: 'fighter' }], ['b', { kind: 'fighter' }],
]);
const members = ['a', 'b'];
const F_SEP = shipTuning(getShipKind('fighter')).flockSeparation;
// An escort V flies at FLOCK_ESCORT_SPACING_FRAC of the group-Move spacing (B6).
const E_SEP = F_SEP * FLOCK_ESCORT_SPACING_FRAC;
const SIZES = [E_SEP, E_SEP, E_SEP];

type Call = [string, ...unknown[]];
function fakeBrain(calls: Call[]): Parameters<typeof followEscorted>[0] {
  return {
    setHunt: (on: boolean) => calls.push(['hunt', on]),
    clearGuardPost: () => calls.push(['leash']),
    setFlockFollow: (l: string, m: readonly string[], s?: { along: number; across: number }) =>
      calls.push(['follow', l, [...m], s && { along: s.along, across: s.across }]),
  } as unknown as Parameters<typeof followEscorted>[0];
}

describe('followEscorted (trailer B1: a V on the escorted ship)', () => {
  it('a squad member takes its wedge slot on the escorted ship (slot 0), no hunt', () => {
    const calls: Call[] = [];
    const pack: string[] = [];
    followEscorted(fakeBrain(calls), 'boss', members, 'a', ships, 'wedge', pack);
    expect(calls).toEqual([
      ['hunt', false],
      ['follow', 'boss', ['boss', 'a', 'b'], { ...formationSlotOffset(1, SIZES, 'wedge', { along: 0, across: 0 }) }],
    ]);
    const slot = calls[1]![3] as { along: number; across: number };
    expect(slot.along, 'behind the escorted ship').toBeLessThan(0);
  });

  it('the second member takes the other arm of the V', () => {
    const calls: Call[] = [];
    followEscorted(fakeBrain(calls), 'boss', members, 'b', ships, 'wedge', []);
    const a = formationSlotOffset(1, SIZES, 'wedge', { along: 0, across: 0 });
    const b = calls[1]![3] as { along: number; across: number };
    expect(b).toEqual({ ...formationSlotOffset(2, SIZES, 'wedge', { along: 0, across: 0 }) });
    expect(Math.sign(b.across)).toBe(-Math.sign(a.across));
  });

  it('honours the squad shape (line abreast sits beside, not behind)', () => {
    const calls: Call[] = [];
    followEscorted(fakeBrain(calls), 'boss', members, 'a', ships, 'lineAbreast', []);
    expect(calls[1]![3]).toEqual({ ...formationSlotOffset(1, SIZES, 'lineAbreast', { along: 0, across: 0 }) });
  });

  it('Keep shape stays the loose pack on the escorted ship (no slot)', () => {
    const calls: Call[] = [];
    followEscorted(fakeBrain(calls), 'boss', members, 'a', ships, 'keepShape', []);
    expect(calls[1]).toEqual(['follow', 'boss', ['boss', 'a', 'b'], undefined]);
  });

  it('keeps the guard leash (the caller anchors it to the escorted ship)', () => {
    const calls: Call[] = [];
    followEscorted(fakeBrain(calls), 'boss', members, 'a', ships, 'wedge', []);
    expect(calls.some((c) => c[0] === 'leash')).toBe(false);
  });
});
