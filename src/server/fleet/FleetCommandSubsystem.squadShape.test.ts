/**
 * Formations F2b, standing squads: `form_squad` carries the picked `shape`
 * (`sq.shape`), a Move with a shape to a WHOLE squad re-shapes it, and the
 * followers are put in slot order by the ONE group-Move slot generator
 * (`spreadMoveSlots` + `layOutTempSquad`, `uncrossSquadOrder`) so no two
 * cross to reach their slots; the leader stays the leader. The shape is
 * saved with the squad.
 */
import { describe, it, expect } from 'vitest';
import { FleetCommandSubsystem, type FleetCommandHooks, type FleetPose } from './FleetCommandSubsystem.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';

const FIGHTER = getShipKind('fighter');
const D = shipTuning(FIGHTER).flockSeparation;

function harness() {
  const poses = new Map<string, FleetPose>();
  const hooks: FleetCommandHooks = {
    ownerOf: () => 'alice',
    readPose: (id, out) => {
      const p = poses.get(id);
      if (!p) return false;
      Object.assign(out, p);
      return true;
    },
  };
  const sys = new FleetCommandSubsystem(hooks, { disabled: false });
  const add = (id: string, x: number, y: number, angle = 0): void => {
    poses.set(id, { x, y, vx: 0, vy: 0, angle, angvel: 0 });
    sys.attach(id, 'alice', { kind: FIGHTER }, { x, y });
  };
  return { sys, add };
}

/** Five fighters abreast on y = 0, the leader in the middle, all facing +y
 *  (ship angle 0: forward (-sin, cos)); left of +y is -x. */
function lineAbreast() {
  const h = harness();
  h.add('L', 0, 0);
  h.add('n1', -D, 0); h.add('n2', -2 * D, 0);
  h.add('p1', D, 0); h.add('p2', 2 * D, 0);
  return h;
}

// A wedge's slots alternate left, right per rank: 1 = left near, 2 = right
// near, 3 = left far, 4 = right far. Uncrossed = each ship takes the slot
// on its own side at its own reach.
const UNCROSSED = ['L', 'n1', 'p1', 'n2', 'p2'];
// Selection order that, taken as slot order, would send p2 to the near-left
// slot across n1 and p1, and so on.
const CROSSING_PICK = ['L', 'p2', 'n1', 'p1', 'n2'];

describe('standing squad shape + uncrossed order (formations F2b)', () => {
  it('form_squad takes the picked shape; none = the default (unset)', () => {
    const { sys, add } = harness();
    add('a', 0, 0); add('b', D, 0); add('c', 0, 5 * D); add('d', D, 5 * D);
    const col = sys.formSquad('alice', ['a', 'b'], 'column')!;
    expect(sys.squad(col.squadId)!.shape).toBe('column');
    const def = sys.formSquad('alice', ['c', 'd'])!;
    expect(sys.squad(def.squadId)!.shape).toBeUndefined();
  });

  it('a squad formed in a crossing order gets its followers uncrossed; the first id still leads', () => {
    const { sys } = lineAbreast();
    const sq = sys.formSquad('alice', CROSSING_PICK, 'wedge')!;
    expect(sys.squad(sq.squadId)!.leaderId).toBe('L');
    expect([...sq.memberIds]).toEqual(UNCROSSED);
    expect([...sys.squad(sq.squadId)!.memberIds]).toEqual(UNCROSSED);
  });

  it('the leader stays the first id even when it is not the middle ship', () => {
    const { sys } = lineAbreast();
    const sq = sys.formSquad('alice', ['n2', 'p2', 'L', 'n1', 'p1'])!;
    expect(sys.squad(sq.squadId)!.leaderId).toBe('n2');
    expect(sq.memberIds[0]).toBe('n2');
    expect([...sq.memberIds].sort()).toEqual([...UNCROSSED].sort());
  });

  it('keepShape keeps the selection order', () => {
    const { sys } = lineAbreast();
    const sq = sys.formSquad('alice', CROSSING_PICK, 'keepShape')!;
    expect([...sq.memberIds]).toEqual(CROSSING_PICK);
  });

  it('a Move with a shape to the WHOLE squad re-shapes it and re-orders toward the goal', () => {
    const { sys } = lineAbreast();
    const sq = sys.formSquad('alice', CROSSING_PICK, 'keepShape')!;
    sys.refreshSquads();
    // Goal straight down -y: forward (0, -1), left = +x, so the near-left slot is p1's.
    sys.applyOrder('alice', CROSSING_PICK, { kind: 'move', x: 0, y: -20 * D, shape: 'wedge' });
    const s = sys.squad(sq.squadId)!;
    expect(s.shape).toBe('wedge');
    expect(s.leaderId).toBe('L');
    expect([...s.memberIds]).toEqual(['L', 'p1', 'n1', 'p2', 'n2']);
    expect(sys.ordersOf('L')!.order).toMatchObject({ kind: 'move', x: 0, y: -20 * D });
  });

  it('a Move to PART of a squad leaves its shape and order alone', () => {
    const { sys } = lineAbreast();
    const sq = sys.formSquad('alice', CROSSING_PICK, 'keepShape')!;
    sys.applyOrder('alice', ['p2', 'n1'], { kind: 'move', x: 0, y: 9 * D, shape: 'column' });
    const s = sys.squad(sq.squadId)!;
    expect(s.shape).toBe('keepShape');
    expect([...s.memberIds]).toEqual(CROSSING_PICK);
  });

  it('the shape survives an export / hydrate round trip', () => {
    const a = lineAbreast();
    const sq = a.sys.formSquad('alice', CROSSING_PICK, 'lineAbreast')!;
    const saved = JSON.parse(JSON.stringify(a.sys.exportSquads())) as unknown[];
    const b = lineAbreast();
    expect(b.sys.restoreSquads(saved)).toBe(1);
    expect(b.sys.squad(sq.squadId)).toMatchObject({ shape: 'lineAbreast', leaderId: 'L' });
    expect([...b.sys.squad(sq.squadId)!.memberIds]).toEqual([...sq.memberIds]);
  });
});
