/**
 * Live film 2026-11-28 (battle-mixed): a battleship + 6 fighters, Line
 * abreast, Move. The battleship led the temporary squad and never moved; the
 * fighters crawled out past 7 km. On the fleet side: the slots were spaced by
 * the BATTLESHIP for every fighter, and laid off the battleship's nose (it
 * faced east, the Move went north). Now each slot is sized by its own ship
 * (a fighter beside the battleship sits just clear of its hull), the slot
 * frame is the travel heading (leader -> goal), and a fighter counts as on
 * its slot within its OWN spacing. Take 2: the battleship held while it was
 * still turning at 1.2°/s, though holding never shortens a turn: now a leader
 * still turning onto the heading sets off (it creeps round its turn) and
 * holds only once its nose is round (`FORM_UP_TURN_COS`). Owner decision 3
 * (mixed groups): the capitals take the shape and the fighters screen them
 * on an escort ring (`escortRing`), so with ONE capital the battleship leads
 * and the fighters ring it; the wait counts only each fighter's distance
 * off the ring, within its OWN spacing.
 */
import { describe, it, expect } from 'vitest';
import { FleetCommandSubsystem, type FleetCommandHooks, type FleetPose } from './FleetCommandSubsystem.js';
import { followSquadLeader } from './squadFollowSlot.js';
import type { FlockSlotOffset, IAiBehaviour } from '../../core/contracts/IAiBehaviour.js';
import { facingOf } from '../../core/ai/virtualPilot.js';
import { escortRing } from '../livingworld/FlagshipDirector.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { ShipKind } from '../../shared-types/shipKinds/types.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import type { FleetOrder } from '../../shared-types/messages/fleetStatusMessages.js';

const BB = getShipKind('battleship');
const FIGHTER = getShipKind('fighter');
const BB_SEP = shipTuning(BB).flockSeparation;
const F_SEP = shipTuning(FIGHTER).flockSeparation;
const GOAL = { x: 0, y: 60000 };
const FIGHTERS = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'];

function harness() {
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
    // Everyone faces EAST (forward +x = (-sin a, cos a)); the Move goes north.
    poses.set(id, { x, y, vx: 0, vy: 0, angle: -Math.PI / 2, angvel: 0 });
    sys.attach(id, 'alice', { kind }, { x, y });
  };
  add('bb', BB, 0, 0);
  FIGHTERS.forEach((id, i) => add(id, FIGHTER, (i - 2.5) * 2000, -BB_SEP));
  sys.applyOrder('alice', ['bb', ...FIGHTERS], { kind: 'move', x: GOAL.x, y: GOAL.y, shape: 'lineAbreast' });
  const leaderSpeed = (): number => {
    for (let i = issued.length - 1; i >= 0; i--) if (issued[i]!.id === 'bb') return (issued[i]!.order as { speed: number }).speed;
    return Number.NaN;
  };
  const ships = { get: (id: string) => (kinds.has(id) ? { kind: kinds.get(id)!.id } : undefined) };
  return { sys, poses, leaderSpeed, ships, setNow: (t: number) => { now = t; } };
}

const RING = escortRing('battleship', 'fighter');

/** Turn the battleship's nose `deg` off the travel heading (north). */
function noseOff(h: ReturnType<typeof harness>, deg: number): void {
  h.poses.get('bb')!.angle = (deg * Math.PI) / 180;
}

/** Put the followers evenly on a ring of `radius` round the battleship
 *  (at the origin), the first `rotDeg` round from dead ahead (north). */
function placeOnRing(h: ReturnType<typeof harness>, radius: number, rotDeg = 0): void {
  const sq = h.sys.squadOf('bb')!;
  let k = 0;
  for (const m of sq.memberIds) {
    if (m === 'bb') continue;
    const a = (rotDeg * Math.PI) / 180 + (2 * Math.PI * k++) / 6;
    const p = h.poses.get(m)!;
    p.x = -Math.sin(a) * radius; p.y = Math.cos(a) * radius; // ahead = north, left = west
  }
}

describe('Form up, mixed sizes: battleship + 6 fighters, Line abreast (live film)', () => {
  it('the battleship leads; each fighter slot is on its escort ring, evenly round it', () => {
    const h = harness();
    const sq = h.sys.squadOf('f1')!;
    expect(sq.leaderId).toBe('bb');
    const slots = new Map<string, FlockSlotOffset>();
    for (const id of FIGHTERS) {
      const brain = { setFlockFollow: (_l: string, _m: readonly string[], o?: FlockSlotOffset) => { slots.set(id, { ...o! }); } };
      followSquadLeader(brain as unknown as IAiBehaviour, sq.leaderId, sq.memberIds, id, h.ships, sq.shape, sq.heading);
    }
    for (const id of FIGHTERS) {
      const s = slots.get(id)!;
      expect(Math.hypot(s.along, s.across), id).toBeCloseTo(RING, 6);
      expect(Math.hypot(s.along, s.across), `${id} clear of the hull`).toBeGreaterThan(BB.radius + FIGHTER.radius);
    }
    const angles = FIGHTERS.map((id) => Math.atan2(slots.get(id)!.across, slots.get(id)!.along)).sort((x, y) => x - y);
    for (let i = 1; i < 6; i++) expect(angles[i]! - angles[i - 1]!).toBeCloseTo(Math.PI / 3, 6);
  });

  it('a battleship still turning onto the heading sets off; round, it holds for the scattered fighters', () => {
    const h = harness();
    h.sys.refreshSquads();
    expect(h.leaderSpeed(), 'nose east, the Move north: turning, so it goes').toBeGreaterThan(0);
    h.setNow(500);
    noseOff(h, 10);
    h.sys.refreshSquads();
    expect(h.leaderSpeed(), 'round (10° off): scattered, hold').toBe(0);
  });

  it('the slot frame is the travel heading (north); the wait is the ring, not each station', () => {
    const h = harness();
    const sq = h.sys.squadOf('bb')!;
    expect(sq.heading).toBeCloseTo(facingOf(GOAL.x, GOAL.y), 9);
    // Nearly round (15° off north, inside the turn tolerance): it waits.
    noseOff(h, 15);
    h.sys.refreshSquads();
    expect(h.leaderSpeed(), 'scattered: hold').toBe(0);
    // On the old Line abreast reach (a fighter-beside-battleship step out):
    // inside the escort ring, not formed.
    h.setNow(500);
    placeOnRing(h, (BB_SEP + F_SEP) / 2 - F_SEP);
    h.sys.refreshSquads();
    expect(h.leaderSpeed(), 'inside the ring: still holding').toBe(0);
    // On the ring, slid 15° round from their stations: formed, go (they
    // slide round the ring on the way).
    h.setNow(1000);
    placeOnRing(h, RING, 15);
    h.sys.refreshSquads();
    expect(h.leaderSpeed(), 'on the ring: go').toBeGreaterThan(0);
  });

  it("a fighter counts as on the ring within ITS spacing, not the battleship's", () => {
    const h = harness();
    noseOff(h, 0);
    h.sys.refreshSquads();
    h.setNow(500);
    placeOnRing(h, RING);
    // One fighter 3 fighter spacings out past the ring (it sits dead ahead):
    // far under a battleship spacing, but off the ring.
    h.poses.get('f1')!.y += 3 * F_SEP;
    h.sys.refreshSquads();
    expect(h.leaderSpeed(), 'a fighter off the ring: hold').toBe(0);
    h.setNow(1000);
    h.poses.get('f1')!.y -= 2.5 * F_SEP;
    h.sys.refreshSquads();
    expect(h.leaderSpeed(), 'half a fighter spacing out: go').toBeGreaterThan(0);
  });
});
