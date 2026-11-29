/**
 * Mixed groups (formations, owner decision 3): in a multi-select Move of
 * capitals AND sub-caps, the capitals take the picked shape among
 * themselves and the sub-caps screen them on an escort ring, the way
 * flagship escorts hold stations (`escortRing`). Before: the fighters were
 * put into the line beside the battleship.
 *
 * The ring is round the capitals' centre (one capital: the lead capital
 * itself), its radius the escort distance of the capital furthest out
 * (`escortRing` + its distance from the centre), so every ring slot sits at
 * least its escort distance from EVERY capital: no slot inside a hull.
 */
import { describe, it, expect } from 'vitest';
import { FleetCommandSubsystem, type FleetCommandHooks, type FleetPose } from './FleetCommandSubsystem.js';
import { followSquadLeader } from './squadFollowSlot.js';
import { formationSlotOffset } from './fleetSpreadMove.js';
import { escortRing } from '../livingworld/FlagshipDirector.js';
import type { FlockSlotOffset, IAiBehaviour } from '../../core/contracts/IAiBehaviour.js';
import { getShipKind, type ShipKindId } from '../../shared-types/shipKinds.js';
import type { ShipKind } from '../../shared-types/shipKinds/types.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import type { FleetFormationShape, FleetOrder } from '../../shared-types/messages/fleetStatusMessages.js';

const BB = getShipKind('battleship');
const CR = getShipKind('heavy-cruiser');
const FIGHTER = getShipKind('fighter');
const BB_SEP = shipTuning(BB).flockSeparation;
const CR_SEP = shipTuning(CR).flockSeparation;
const F_SEP = shipTuning(FIGHTER).flockSeparation;
const GOAL = { x: 0, y: 60000 };
const FIGHTERS = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'];

interface Setup { capitals: Array<[string, ShipKind, number]>; fighters: readonly string[]; shape?: FleetFormationShape }

function harness(setup: Setup) {
  const kinds = new Map<string, ShipKind>();
  const poses = new Map<string, FleetPose>();
  const issued: Array<{ id: string; order: FleetOrder }> = [];
  let now = 0;
  const hooks: FleetCommandHooks = {
    ownerOf: (id) => (kinds.has(id) ? 'alice' : null),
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
    kinds.set(id, kind);
    // Everyone faces north, the way the Move goes.
    poses.set(id, { x, y, vx: 0, vy: 0, angle: 0, angvel: 0 });
    sys.attach(id, 'alice', { kind }, { x, y });
  };
  for (const [id, kind, x] of setup.capitals) add(id, kind, x, 0);
  setup.fighters.forEach((id, i) => add(id, FIGHTER, (i - 2.5) * 2000, -2 * BB_SEP));
  const ids = [...setup.capitals.map((c) => c[0]), ...setup.fighters];
  sys.applyOrder('alice', ids, { kind: 'move', x: GOAL.x, y: GOAL.y, shape: setup.shape ?? 'lineAbreast' });
  const speedOf = (id: string): number => {
    for (let i = issued.length - 1; i >= 0; i--) if (issued[i]!.id === id) return (issued[i]!.order as { speed: number }).speed;
    return Number.NaN;
  };
  const ships = { get: (id: string) => (kinds.has(id) ? { kind: kinds.get(id)!.id } : undefined) };
  /** Each follower's follow slot (travel frame, from the leader). */
  const followSlots = (): Map<string, FlockSlotOffset> => {
    const sq = sys.squadOf(ids[0]!)!;
    const out = new Map<string, FlockSlotOffset>();
    for (const id of ids) {
      if (id === sq.leaderId) continue;
      const brain = { setFlockFollow: (_l: string, _m: readonly string[], o?: FlockSlotOffset) => { out.set(id, { ...o! }); } };
      followSquadLeader(brain as unknown as IAiBehaviour, sq.leaderId, sq.memberIds, id, ships, sq.shape, sq.heading);
    }
    return out;
  };
  /** Each ship's goal (a follower's rides as its own Move order). */
  const goals = (): Map<string, { x: number; y: number }> => {
    const out = new Map<string, { x: number; y: number }>();
    for (const row of sys.statusFor('alice')) if (row.order !== null && row.order.kind === 'move') out.set(row.id, { x: row.order.x, y: row.order.y });
    return out;
  };
  return { sys, poses, speedOf, followSlots, goals, setNow: (t: number) => { now = t; } };
}

const MIXED: Setup = { capitals: [['bb', BB, 0], ['cr', CR, 8000]], fighters: FIGHTERS };
/** Line abreast of the two capitals: the cruiser beside the battleship. */
const CR_ACROSS = (BB_SEP + CR_SEP) / 2;
/** The ring: round the capitals' centre (halfway along the line), as far
 *  as the capital furthest out needs (its escort distance + its reach). */
const RING_R = CR_ACROSS / 2 + Math.max(escortRing('battleship', 'fighter'), escortRing('heavy-cruiser', 'fighter'));

describe('Mixed group Move: capitals take the shape, sub-caps screen them on an escort ring', () => {
  it('1 battleship + 1 cruiser + 6 fighters, Line abreast: the capitals on the line, the fighters on a ring', () => {
    const h = harness(MIXED);
    const sq = h.sys.squadOf('bb')!;
    expect(sq.leaderId, 'the battleship leads').toBe('bb');
    const slots = h.followSlots();
    // The cruiser: on the line beside the battleship (a capital step out).
    const cr = slots.get('cr')!;
    expect(cr.along).toBeCloseTo(0, 6);
    expect(Math.abs(cr.across)).toBeCloseTo(CR_ACROSS, 6);
    const ctr = { along: 0, across: cr.across / 2 };
    const caps: Array<[ShipKindId, { along: number; across: number }]> = [['battleship', { along: 0, across: 0 }], ['heavy-cruiser', cr]];
    const angles: number[] = [];
    for (const id of FIGHTERS) {
      const s = slots.get(id)!;
      const r = Math.hypot(s.along - ctr.along, s.across - ctr.across);
      expect(r, `${id} on the escort ring round the capitals`).toBeCloseTo(RING_R, 3);
      for (const [kind, c] of caps) {
        const d = Math.hypot(s.along - c.along, s.across - c.across);
        expect(d, `${id} at least its escort distance from the ${kind}`).toBeGreaterThanOrEqual(escortRing(kind, 'fighter') - 1e-6);
        expect(d, `${id} not inside the ${kind}'s hull`).toBeGreaterThan(getShipKind(kind).radius + FIGHTER.radius);
      }
      angles.push(Math.atan2(s.across - ctr.across, s.along - ctr.along));
    }
    // Spread round the ring (evenly: six stations 60° apart).
    angles.sort((a, b) => a - b);
    for (let i = 1; i < angles.length; i++) expect(angles[i]! - angles[i - 1]!).toBeCloseTo(Math.PI / 3, 6);
  });

  it('the goal slots: the capitals on the line at the goal, the fighters ringed round them', () => {
    const h = harness(MIXED);
    const g = h.goals();
    const bb = g.get('bb')!, cr = g.get('cr')!;
    expect(Math.hypot(bb.x - GOAL.x, bb.y - GOAL.y), 'the battleship takes the goal').toBeLessThan(1e-6);
    expect(Math.abs(cr.y - GOAL.y), 'the cruiser abreast of it').toBeLessThan(1e-6);
    expect(Math.abs(cr.x - GOAL.x)).toBeCloseTo(CR_ACROSS, 6);
    const cx = (bb.x + cr.x) / 2, cy = (bb.y + cr.y) / 2;
    for (const id of FIGHTERS) {
      const p = g.get(id)!;
      expect(Math.hypot(p.x - cx, p.y - cy), `${id}'s goal is on the ring`).toBeCloseTo(RING_R, 3);
      expect(Math.hypot(p.x - bb.x, p.y - bb.y)).toBeGreaterThan(BB.radius + FIGHTER.radius);
      expect(Math.hypot(p.x - cr.x, p.y - cr.y)).toBeGreaterThan(CR.radius + FIGHTER.radius);
    }
  });

  it('form-up waits on the capitals\' line plus a ring near enough, not each fighter\'s exact station', () => {
    const h = harness(MIXED);
    h.sys.refreshSquads();
    expect(h.speedOf('bb'), 'scattered fighters, 2 battleship spacings back: hold').toBe(0);
    // Capitals on their line; fighters on the ring but shuffled round it
    // (each a station on from its own) and a little off the radius.
    const slots = h.followSlots();
    const cr = slots.get('cr')!;
    const placeAt = (id: string, along: number, across: number): void => {
      const p = h.poses.get(id)!;
      p.x = -across; p.y = along; // north-facing frame: left = -x
    };
    placeAt('cr', cr.along, cr.across);
    const ctr = { along: 0, across: cr.across / 2 };
    FIGHTERS.forEach((id, i) => {
      const s = slots.get(FIGHTERS[(i + 1) % FIGHTERS.length]!)!;
      const a = Math.atan2(s.across - ctr.across, s.along - ctr.along), r = RING_R + 0.5 * F_SEP;
      placeAt(id, ctr.along + r * Math.cos(a), ctr.across + r * Math.sin(a));
    });
    h.setNow(500);
    h.sys.refreshSquads();
    expect(h.speedOf('bb'), 'capitals formed, ring near enough: go').toBeGreaterThan(0);
    // One fighter 4 fighter spacings out from the ring: hold again.
    h.setNow(1000);
    const p = h.poses.get('f1')!;
    const ox = p.x + ctr.across, oy = p.y - ctr.along, ol = Math.hypot(ox, oy);
    p.x += (ox / ol) * 4 * F_SEP; p.y += (oy / ol) * 4 * F_SEP;
    h.sys.refreshSquads();
    expect(h.speedOf('bb'), 'a fighter well off the ring: hold').toBe(0);
  });

  it('only capitals: the line is unchanged (no ring)', () => {
    const h = harness({ capitals: [['bb', BB, 0], ['cr', CR, 8000], ['cr2', CR, -8000]], fighters: [] });
    const slots = h.followSlots();
    const want = formationSlotOffset(1, [BB_SEP, CR_SEP, CR_SEP], 'lineAbreast', { along: 0, across: 0 });
    for (const id of ['cr', 'cr2']) expect(Math.abs(slots.get(id)!.across)).toBeCloseTo(Math.abs(want.across), 6);
  });

  it('only sub-caps: the fighters keep the shape (no ring)', () => {
    const h = harness({ capitals: [], fighters: FIGHTERS, shape: 'wedge' });
    const slots = h.followSlots();
    const sq = h.sys.squadOf('f1')!;
    let k = 0;
    for (const id of sq.memberIds) {
      if (id === sq.leaderId) continue;
      k++;
      const want = formationSlotOffset(k, F_SEP, 'wedge', { along: 0, across: 0 });
      expect(slots.get(id)!.along).toBeCloseTo(want.along, 6);
      expect(slots.get(id)!.across).toBeCloseTo(want.across, 6);
    }
  });
});
