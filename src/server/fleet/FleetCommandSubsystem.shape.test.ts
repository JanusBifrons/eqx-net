/**
 * Formations F4 "Picker": the player's chosen formation rides on the Move.
 * The `fleet_order` schema takes an optional `shape` from the ONE shared list
 * (`FLEET_FORMATION_SHAPES`, both sides read it, #15), refuses anything else
 * and refuses a shape on a non-move order (#3); the handler passes it to
 * `applyOrder`, and the group Move lays out THAT shape's slots
 * (`spreadMoveSlots`). No shape = the shared default (Wedge).
 */
import { describe, it, expect, vi } from 'vitest';
import type { Client } from 'colyseus';
import { FleetCommandSubsystem, type FleetCommandHooks, type FleetPose } from './FleetCommandSubsystem.js';
import { clearFleetOrder } from './fleetShipOrders.js';
import { turnSlotsToHeading } from './fleetFormUp.js';
import { facingOf } from '../../core/ai/virtualPilot.js';
import { DEFAULT_GROUP_MOVE_SHAPE, makeFleetSpreadScratch, spreadMoveSlots } from './fleetSpreadMove.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipTuning } from '../../shared-types/shipScale/tuning.js';
import {
  DEFAULT_FLEET_FORMATION_SHAPE, FLEET_FORMATION_SHAPES, type FleetFormationShape,
} from '../../shared-types/messages/fleetStatusMessages.js';
import { FleetFormationShapeSchema, FleetOrderSchema } from '../../shared-types/messages/clientMessages.js';
import { registerFleetMessages, type FleetMessageHost } from '../rooms/features/fleetMessages.js';

const FIGHTER = getShipKind('fighter');
const START: ReadonlyArray<[number, number]> = [[0, 0], [0, 300], [0, -300], [-300, 0]];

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
  START.forEach(([x, y], i) => {
    poses.set(`s${i}`, { x, y, vx: 0, vy: 0, angle: 0, angvel: 0 });
    sys.attach(`s${i}`, 'alice', { kind: FIGHTER }, { x, y });
  });
  return sys;
}

const IDS = START.map((_, i) => `s${i}`);

let lastLead: string | null = null;

/** Each ship's Move point after one group Move to (5000, 0), sorted: with a
 *  temporary squad (F3) the followers get theirs when the leader arrives at
 *  the goal (the lead slot). The leader is kept in `lastLead`. */
function movePoints(shape?: FleetFormationShape): string[] {
  const sys = harness();
  sys.applyOrder('alice', IDS, shape === undefined ? { kind: 'move', x: 5000, y: 0 } : { kind: 'move', x: 5000, y: 0, shape });
  const lead = sys.squadOf(IDS[0]!)?.leaderId ?? null;
  lastLead = lead;
  if (lead !== null) { sys.refreshSquads(); clearFleetOrder(sys.ordersOf(lead)!); sys.refreshSquads(); }
  return IDS.map((id) => {
    const o = id === lead ? { x: 5000, y: 0 } : sys.ordersOf(id)!.order as { x: number; y: number };
    return `${o.x.toFixed(3)},${o.y.toFixed(3)}`;
  }).sort();
}

/** What `spreadMoveSlots` lays out for the same ships and shape, turned
 *  into the frame the squad flies them in (leader → goal, `turnSlotsToHeading`). */
function expectedPoints(shape: FleetFormationShape): string[] {
  const s = makeFleetSpreadScratch(8);
  const spacing = shipTuning(FIGHTER).flockSeparation;
  START.forEach(([x, y], i) => { s.offX[i] = x; s.offY[i] = y; s.size[i] = spacing; });
  spreadMoveSlots(START.length, 5000, 0, s, shape);
  const li = lastLead === null ? -1 : IDS.indexOf(lastLead);
  if (li >= 0) turnSlotsToHeading(START.length, 5000, 0, s, facingOf(5000 - START[li]![0], -START[li]![1]));
  return IDS.map((_, i) => `${s.outX[i]!.toFixed(3)},${s.outY[i]!.toFixed(3)}`).sort();
}

describe('fleet_order shape: one shared list (formations F4, #15)', () => {
  it('the server default and the schema are the shared ones', () => {
    expect(DEFAULT_GROUP_MOVE_SHAPE).toBe(DEFAULT_FLEET_FORMATION_SHAPE);
    expect(DEFAULT_FLEET_FORMATION_SHAPE).toBe('wedge');
    expect(FleetFormationShapeSchema.options).toEqual([...FLEET_FORMATION_SHAPES]);
  });

  it('a move takes every shared shape; an unknown shape or a shape on another order is dropped', () => {
    const base = { type: 'fleet_order', shipIds: ['a', 'b'] } as const;
    for (const shape of FLEET_FORMATION_SHAPES) {
      expect(FleetOrderSchema.safeParse({ ...base, kind: 'move', x: 0, y: 0, shape }).success, shape).toBe(true);
    }
    expect(FleetOrderSchema.safeParse({ ...base, kind: 'move', x: 0, y: 0 }).success, 'old client').toBe(true);
    expect(FleetOrderSchema.safeParse({ ...base, kind: 'move', x: 0, y: 0, shape: 'blob' }).success).toBe(false);
    expect(FleetOrderSchema.safeParse({ ...base, kind: 'stop', shape: 'column' }).success).toBe(false);
  });
});

describe('FleetCommandSubsystem: a group Move flies the asked shape (formations F4)', () => {
  it.each(FLEET_FORMATION_SHAPES)('%s: the ships get that shape\'s slots', (shape) => {
    expect(movePoints(shape)).toEqual(expectedPoints(shape));
  });

  it('no shape = the default Wedge; a column differs from it', () => {
    expect(movePoints()).toEqual(expectedPoints(DEFAULT_GROUP_MOVE_SHAPE));
    expect(movePoints('column')).not.toEqual(movePoints());
  });
});

describe('fleet_order handler passes the shape through', () => {
  function send(raw: Record<string, unknown>) {
    const applyOrder = vi.fn(() => [] as string[]);
    const handlers = new Map<string, (client: Client, raw: unknown) => void>();
    const record = vi.fn();
    registerFleetMessages({
      onMessage: (type: string, fn: (client: Client, raw: unknown) => void) => { handlers.set(type, fn); },
      malformed: { record },
      sessionToPlayer: () => new Map([['sess-1', 'p1']]),
      fleetMsgAllowed: () => true,
      fleet: { applyOrder },
      fleetTransit: () => null,
      fleetStatusSoon: { request: () => {} },
      serverTick: () => 0,
    } as unknown as FleetMessageHost);
    handlers.get('fleet_order')!({ sessionId: 'sess-1' } as Client, { type: 'fleet_order', shipIds: ['a', 'b'], ...raw });
    return { applyOrder, record };
  }

  it('a move with a shape reaches applyOrder with it; without one, none is added', () => {
    expect(send({ kind: 'move', x: 1, y: 2, shape: 'lineAbreast' }).applyOrder)
      .toHaveBeenCalledWith('p1', ['a', 'b'], { kind: 'move', x: 1, y: 2, shape: 'lineAbreast' });
    expect(send({ kind: 'move', x: 1, y: 2, speed: 0.5 }).applyOrder)
      .toHaveBeenCalledWith('p1', ['a', 'b'], { kind: 'move', x: 1, y: 2, speed: 0.5 });
  });

  it('a bad shape is a malformed packet and never reaches the fleet', () => {
    const r = send({ kind: 'move', x: 1, y: 2, shape: 'blob' });
    expect(r.applyOrder).not.toHaveBeenCalled();
    expect(r.record).toHaveBeenCalledWith('sess-1', 'fleet_order');
  });
});
