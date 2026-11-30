import { describe, it, expect } from 'vitest';
import { FleetStatusStream, FLEET_STATUS_EVERY_N_FIRES } from './FleetStatusStream.js';
import type { FleetShipStatus } from './FleetCommandSubsystem.js';
import { makeFleetShipOrders, noteTargetLost, noteTargetSeen, setFleetMode, setFleetTarget, type FleetModeData, type FleetShipOrders } from './fleetShipOrders.js';
import { FleetStatusMessageSchema, decodeFleetStatusRow, type FleetStatusMessage } from '../../shared-types/messages/fleetStatusMessages.js';

function status(id: string, over: Partial<FleetShipStatus> = {}): FleetShipStatus {
  return { id, mode: 'defend', stance: 'defensive', activity: 'guarding', targetId: null, order: null, squadId: null, ...over };
}

/** A ship's orders record: Defend at the origin unless a mode is given. */
function shipOrders(mode?: FleetShipOrders['mode'], data?: FleetModeData): FleetShipOrders {
  const o = makeFleetShipOrders(100, 0, 0);
  if (mode !== undefined) setFleetMode(o, mode, data);
  return o;
}

function harness(owned: Record<string, FleetShipStatus[]>, orders: Record<string, FleetShipOrders> = {}) {
  const sent: { sessionId: string; msg: FleetStatusMessage }[] = [];
  const sessions: [string, string][] = Object.keys(owned).map((pid) => [`sess-${pid}`, pid]);
  const stream = new FleetStatusStream({
    fleet: {
      statusFor: (pid: string) => owned[pid] ?? [],
      ordersOf: (id: string) => orders[id] ?? null,
    },
    forEachSession: (cb) => { for (const [s, p] of sessions) cb(s, p); },
    send: (sessionId, msg) => sent.push({ sessionId, msg }),
  });
  return { stream, sent };
}

describe('FleetStatusStream', () => {
  it('sends on every Nth timer fire only', () => {
    const { stream, sent } = harness({ a: [status('h1')] });
    for (let i = 1; i < FLEET_STATUS_EVERY_N_FIRES; i++) stream.tick();
    expect(sent).toHaveLength(0);
    stream.tick();
    expect(sent).toHaveLength(1);
  });

  it('each owner gets only their own ships, encoded as valid tuples', () => {
    const { stream, sent } = harness({
      a: [status('h1', { order: { kind: 'move', x: 10, y: -5 }, squadId: 'sq-1' })],
      b: [status('h2', { mode: 'escort', activity: 'formingUp' })],
    }, {
      h1: shipOrders(),
      h2: shipOrders('escort', { escortId: 'a' }),
    });
    stream.sendAll();
    const forA = sent.find((s) => s.sessionId === 'sess-a')!.msg;
    const forB = sent.find((s) => s.sessionId === 'sess-b')!.msg;
    expect(FleetStatusMessageSchema.safeParse(forA).success).toBe(true);
    const ra = forA.s.map(decodeFleetStatusRow);
    expect(ra).toEqual([{
      id: 'h1', mode: 'defend', stance: 'defensive', activity: 'guarding', targetId: null,
      squadId: 'sq-1', orderKind: 'move', orderX: 10, orderY: -5,
    }]);
    // Hull and morale are retired (RTS Part A): never filled. Hull reaches
    // clients as room-state health.
    expect(forA.s[0]![5]).toBeNull();
    expect(forA.s[0]![6]).toBe(-1);
    const rb = forB.s.map(decodeFleetStatusRow);
    expect(rb.map((r) => r.id)).toEqual(['h2']);
    expect(rb[0]!.escortId).toBe('a');
  });

  it('appends the shield % (index 13) when the room reports it', () => {
    const sent: { sessionId: string; msg: FleetStatusMessage }[] = [];
    const stream = new FleetStatusStream({
      fleet: { statusFor: () => [status('h1')], ordersOf: () => null },
      forEachSession: (cb) => cb('s', 'a'),
      shieldPct: () => 39.6,
      send: (sessionId, msg) => sent.push({ sessionId, msg }),
    });
    stream.sendAll();
    const t = sent[0]!.msg.s[0]!;
    expect(t).toHaveLength(14);
    expect(FleetStatusMessageSchema.safeParse(sent[0]!.msg).success).toBe(true);
    expect(decodeFleetStatusRow(t).shieldPct).toBe(40);
  });

  it('carries the patrol route', () => {
    const route: [number, number][] = [[0, 0], [5, 6], [7, 8]];
    const { stream, sent } = harness({ a: [status('h1', { mode: 'patrol', activity: 'patrolling' })] }, {
      h1: shipOrders('patrol', { route }),
    });
    stream.sendAll();
    expect(decodeFleetStatusRow(sent[0]!.msg.s[0]!).route).toEqual(route);
  });

  it('sends one empty list, then skips repeat empty sends until it changes', () => {
    const owned: Record<string, FleetShipStatus[]> = { a: [] };
    const { stream, sent } = harness(owned);
    stream.sendAll();
    stream.sendAll();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.msg.s).toEqual([]);
    owned.a = [status('h1')];
    stream.sendAll();
    expect(sent).toHaveLength(2);
    owned.a = [];
    stream.sendAll();
    stream.sendAll();
    expect(sent).toHaveLength(3); // one empty after the fleet emptied
    stream.clearSession('sess-a');
    stream.sendAll();
    expect(sent).toHaveLength(4); // a fresh session gets its empty list again
  });
});

describe('FleetStatusStream fleet locks (index 14)', () => {
  const run = (groups: Record<string, { l: { t: string; s: number; r?: 1 }[] }[]>, shield: number | null) => {
    const sent: { sessionId: string; msg: FleetStatusMessage }[] = [];
    const stream = new FleetStatusStream({
      fleet: { statusFor: () => [status('h1'), status('h2')], ordersOf: () => null },
      forEachSession: (cb) => cb('sess-a', 'a'),
      shieldPct: () => shield,
      lockGroups: (id) => groups[id],
      send: (sessionId, msg) => sent.push({ sessionId, msg }),
      wireShipId: (_owner, id) => (id === 'flown-sid' ? 'a' : id),
    });
    stream.sendAll();
    const msg = sent[0]!.msg;
    expect(FleetStatusMessageSchema.safeParse(JSON.parse(JSON.stringify(msg))).success).toBe(true);
    return { msg, rows: msg.s.map(decodeFleetStatusRow) };
  };

  it('carries each hull locks from its lock groups as pick ids, acquiring vs locked', () => {
    const { rows } = run({ h1: [{ l: [{ t: 's:7', s: 2 }, { t: 'p:enemy', s: 1 }] }] }, 50);
    expect(rows[0]!.locks).toEqual([{ targetId: 'swarm-7', locked: true }, { targetId: 'enemy', locked: false }]);
    expect(rows[0]!.shieldPct).toBe(50);
    expect(rows[1]!.locks).toBeUndefined();
  });

  it('sends a null shield slot to reach the locks; no locks ⇒ no slot 14', () => {
    const { msg, rows } = run({ h1: [{ l: [{ t: 's:7', s: 1 }] }], h2: [{ l: [{ t: 's:9', s: 2, r: 1 }] }] }, null);
    expect(msg.s[0]![13]).toBeNull();
    expect(rows[0]!.shieldPct).toBeUndefined();
    expect(rows[0]!.locks).toEqual([{ targetId: 'swarm-7', locked: false }]);
    expect(msg.s[1]!.length, 'a released lock is not sent').toBe(13);
  });

  it("maps a target through wireShipId (the names the owner's client knows)", () => {
    const { rows } = run({ h1: [{ l: [{ t: 'p:flown-sid', s: 2 }] }] }, 0);
    expect(rows[0]!.locks).toEqual([{ targetId: 'a', locked: true }]);
  });
});

describe("FleetStatusStream target-gone slot (16)", () => {
  function lostHarness(tick: { now: number }, o: FleetShipOrders, withTick = true) {
    const sent: FleetStatusMessage[] = [];
    const stream = new FleetStatusStream({
      fleet: { statusFor: () => [status("h1")], ordersOf: () => o },
      forEachSession: (cb) => cb("sess-a", "a"),
      send: (_s, msg) => sent.push(msg),
      ...(withTick ? { serverTick: () => tick.now } : {}),
    });
    return { stream, sent };
  }

  it("sends where a seen Target vanished, aged in seconds, only inside the fade window", () => {
    const tick = { now: 600 };
    const o = shipOrders();
    setFleetTarget(o, "swarm-3");
    noteTargetSeen(o, 50.4, -20.6);
    noteTargetLost(o, 600);
    expect(o.target).toBeNull();
    const { stream, sent } = lostHarness(tick, o);
    tick.now = 630; // half a second later
    stream.sendAll();
    const t = sent[0]!.s[0]!;
    expect(t.slice(13, 16)).toEqual([null, null, null]);
    expect(FleetStatusMessageSchema.safeParse(sent[0]).success).toBe(true);
    expect(decodeFleetStatusRow(t).targetLost).toEqual({ x: 50, y: -21, ageSecs: 0.5 });
    tick.now = 600 + 60 * 2; // the fade window is over
    stream.sendAll();
    expect(sent[1]!.s[0]!.length).toBe(13);
  });

  it("no mark: a Target never seen, a Clear, or no server tick dep", () => {
    const tick = { now: 10 };
    const never = shipOrders();
    setFleetTarget(never, "swarm-3");
    noteTargetLost(never, 10);
    expect(never.targetLostTick).toBe(-1);
    const cleared = shipOrders();
    setFleetTarget(cleared, "swarm-3");
    noteTargetSeen(cleared, 1, 2);
    setFleetTarget(cleared, null);
    expect(cleared.targetLostTick).toBe(-1);
    const seen = shipOrders();
    noteTargetSeen(seen, 1, 2);
    noteTargetLost(seen, 10);
    const { stream, sent } = lostHarness(tick, seen, false);
    stream.sendAll();
    expect(sent[0]!.s[0]!.length).toBe(13);
  });

  it("a new Target ends the mark", () => {
    const o = shipOrders();
    noteTargetSeen(o, 1, 2);
    noteTargetLost(o, 10);
    expect(o.targetLostTick).toBe(10);
    setFleetTarget(o, "swarm-9");
    expect(o.targetLostTick).toBe(-1);
  });
});
