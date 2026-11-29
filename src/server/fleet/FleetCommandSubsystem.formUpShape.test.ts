/**
 * Formations F4 on the F3 temporary squad: the Move's picked shape is the
 * shape the followers hold while they form up and go. The temporary squad
 * stores it (`FleetSquad.shape`), the room's follow hand-off passes it to the
 * brain (`followSquadLeader` -> `squadFollowSlot`), and the leader-wait
 * (`formUpGap`) measures the followers against THAT shape's slots. Keep
 * shape makes no temporary squad: each ship flies its own slot Move.
 * All capitals here (a light cruiser leading two destroyers), so the shape
 * holds for every ship; a mixed group rings its sub-caps instead
 * (`FleetCommandSubsystem.formUpEscorts.test.ts`).
 */
import { describe, it, expect } from 'vitest';
import { FleetCommandSubsystem, type FleetCommandHooks, type FleetPose } from './FleetCommandSubsystem.js';
import { formationSlotOffset, type FleetFormationShape } from './fleetSpreadMove.js';
import { followSquadLeader } from './squadFollowSlot.js';
import { formationSlotPoint, makeFormationSlotPoint } from '../../core/ai/flocking.js';
import type { FlockSlotOffset, IAiBehaviour } from '../../core/contracts/IAiBehaviour.js';
import { FLOCK_SLOT_HEADING_MIN_FRAC } from '../../core/ai/hostileDroneTuning.js';
import { makePilotHandling } from '../../core/ai/virtualPilot.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { ShipKind } from '../../shared-types/shipKinds/types.js';
import { shipBodyMass, shipTuning } from '../../shared-types/shipScale/tuning.js';
import type { FleetOrder } from '../../shared-types/messages/fleetStatusMessages.js';

const WING = getShipKind('destroyer');
const LEAD = getShipKind('light-cruiser');
const IDS = ['f1', 'd', 'f2'];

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
    poses.set(id, { x, y, vx: 0, vy: 0, angle: -Math.PI / 2, angvel: 0 });
    sys.attach(id, 'alice', { kind }, { x, y });
  };
  add('f1', WING, -30000, -30000);
  add('d', LEAD, -2000, 3000);
  add('f2', WING, -30000, 36000);
  const move = (shape: FleetFormationShape): void => {
    sys.applyOrder('alice', IDS, { kind: 'move', x: 40000, y: 0, shape });
  };
  const leaderSpeed = (): number => {
    for (let i = issued.length - 1; i >= 0; i--) if (issued[i]!.id === 'd') return (issued[i]!.order as { speed: number }).speed;
    return Number.NaN;
  };
  const ships = { get: (id: string) => (kinds.has(id) ? { kind: kinds.get(id)!.id } : undefined) };
  return { sys, kinds, poses, move, leaderSpeed, setNow: (t: number) => { now = t; }, ships };
}

/** Put every follower on its `shape` slot beside the leader's live pose. */
function placeOnSlots(h: ReturnType<typeof harness>, shape: Exclude<FleetFormationShape, 'keepShape'>): void {
  const sq = h.sys.squadOf('d')!;
  const lp = h.poses.get(sq.leaderId)!;
  const sizes = [sq.leaderId, ...sq.memberIds.filter((m) => m !== sq.leaderId)].map((m) => shipTuning(h.kinds.get(m)!).flockSeparation);
  const out = makeFormationSlotPoint();
  let k = 0;
  for (const m of sq.memberIds) {
    if (m === sq.leaderId) continue;
    const o = formationSlotOffset(++k, sizes, shape, { along: 0, across: 0 });
    const cruise = makePilotHandling(h.kinds.get(m)!, shipBodyMass(h.kinds.get(m)!)).cruiseSpeed;
    formationSlotPoint(lp.x, lp.y, lp.vx, lp.vy, sq.heading ?? lp.angle, o.along, o.across, cruise * FLOCK_SLOT_HEADING_MIN_FRAC, out);
    const p = h.poses.get(m)!;
    p.x = out.x; p.y = out.y;
  }
}

describe('FleetCommandSubsystem — the picked shape on the form-up squad (formations F4)', () => {
  it('a Line abreast Move: the followers hold line-abreast slots beside the leader', () => {
    const h = harness();
    h.move('lineAbreast');
    const sq = h.sys.squadOf('f1')!;
    expect(sq.temporary).toBe(true);
    expect(sq.leaderId).toBe('d');
    expect(sq.shape).toBe('lineAbreast');
    // The room's follow hand-off gives each follower its line-abreast slot:
    // level with the leader (along 0), out to the side, one rank each way,
    // each a destroyer-beside-cruiser step out (the mean of the two sizes).
    const spacing = (shipTuning(WING).flockSeparation + shipTuning(LEAD).flockSeparation) / 2;
    const slots: FlockSlotOffset[] = [];
    const brain = { setFlockFollow: (_l: string, _m: readonly string[], o?: FlockSlotOffset) => { slots.push({ ...o! }); } };
    for (const id of ['f1', 'f2']) followSquadLeader(brain as unknown as IAiBehaviour, sq.leaderId, sq.memberIds, id, h.ships, sq.shape, sq.heading);
    for (const s of slots) expect(Math.abs(s.along)).toBeLessThan(1e-9);
    expect(slots.map((s) => s.across).sort((a, b) => a - b)).toEqual([-spacing, spacing]);
  });

  it('the leader-wait measures Line abreast slots, not the Column', () => {
    const h = harness();
    h.move('lineAbreast');
    h.sys.refreshSquads();
    const held = h.leaderSpeed();
    expect(held, 'scattered: hold').toBe(0);
    h.setNow(500);
    placeOnSlots(h, 'column');
    h.sys.refreshSquads();
    expect(h.leaderSpeed(), 'on Column slots: still not formed').toBe(0);
    h.setNow(1000);
    placeOnSlots(h, 'lineAbreast');
    h.sys.refreshSquads();
    expect(h.leaderSpeed(), 'on Line abreast slots: go').toBeGreaterThan(0);
  });

  it('a Column Move stores Column; a Keep shape Move makes no temporary squad', () => {
    const h = harness();
    h.move('column');
    expect(h.sys.squadOf('d')!.shape).toBe('column');
    h.move('keepShape');
    for (const id of IDS) {
      expect(h.sys.squadOf(id), id).toBeNull();
      expect(h.sys.ordersOf(id)!.order?.kind).toBe('move');
    }
  });
});
