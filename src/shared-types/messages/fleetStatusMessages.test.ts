import { describe, it, expect } from 'vitest';
import {
  FLEET_STATUS_ACTIVITIES,
  FLEET_STATUS_MODES,
  FLEET_STATUS_ORDERS,
  FLEET_STATUS_STANCES,
  FLEET_STATUS_MAX_LOCKS,
  FLEET_STATUS_MAX_GROUPS,
  FLEET_TARGET_LOST_FADE_SECS,
  fleetGroupSecsNow,
  FleetStatusMessageSchema,
  decodeFleetStatusRow,
  fleetLocksSlot,
  pickIdForLockKey,
  encodeFleetStatusRow,
  type FleetStatusRowWire,
} from './fleetStatusMessages.js';

describe('fleet_status wire format', () => {
  it('round-trips a full row through encode → schema → decode', () => {
    const row: FleetStatusRowWire = {
      id: 'ship-1',
      mode: 'patrol',
      stance: 'holdFire',
      activity: 'patrolling',
      targetId: 's:42',
      shieldPct: 40,
      squadId: 'sq-1',
      orderKind: 'move',
      orderX: 120.5,
      orderY: -40,
      escortId: 'ship-2',
      route: [[0, 0], [100, 0], [100, 100]],
    };
    const msg = { type: 'fleet_status' as const, s: [encodeFleetStatusRow(row)] };
    const parsed = FleetStatusMessageSchema.parse(JSON.parse(JSON.stringify(msg)));
    expect(decodeFleetStatusRow(parsed.s[0]!)).toEqual(row);
  });

  it('round-trips a salvage order (appended order index)', () => {
    expect(FLEET_STATUS_ORDERS.indexOf('salvage')).toBe(3);
    const row: FleetStatusRowWire = { id: 'h', mode: 'defend', stance: 'defensive', activity: 'idle', targetId: 'swarm-9', orderKind: 'salvage' };
    const parsed = FleetStatusMessageSchema.parse(JSON.parse(JSON.stringify({ type: 'fleet_status', s: [encodeFleetStatusRow(row)] })));
    expect(parsed.s[0]![8]).toBe(3);
    expect(decodeFleetStatusRow(parsed.s[0]!)).toEqual(row);
  });

  it('round-trips a minimal row (no optional fields)', () => {
    const row: FleetStatusRowWire = { id: 'h', mode: 'defend', stance: 'defensive', activity: 'guarding', targetId: null };
    const parsed = FleetStatusMessageSchema.parse({ type: 'fleet_status', s: [encodeFleetStatusRow(row)] });
    expect(decodeFleetStatusRow(parsed.s[0]!)).toEqual(row);
  });

  it('hull and morale slots are retired (RTS Part A): never filled, and an older sender still parses', () => {
    const t = encodeFleetStatusRow({ id: 'h', mode: 'defend', stance: 'defensive', activity: 'idle', targetId: null });
    expect(t[5]).toBeNull();
    expect(t[6]).toBe(-1);
    // An older sender filled them: still valid, and the decoder ignores them.
    const old = [...t] as unknown[];
    old[5] = 63;
    old[6] = 1;
    const parsed = FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [old] });
    expect(parsed.success).toBe(true);
    const row = decodeFleetStatusRow(parsed.success ? parsed.data.s[0]! : t);
    expect('hullPct' in row).toBe(false);
    expect('moraleOutcome' in row).toBe(false);
  });

  it('rejects out-of-range indices and extra keys', () => {
    const t = encodeFleetStatusRow({ id: 'h', mode: 'defend', stance: 'defensive', activity: 'idle', targetId: null });
    const bad = [...t] as unknown[];
    bad[1] = FLEET_STATUS_MODES.length;
    expect(FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [bad] }).success).toBe(false);
    expect(FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [], x: 1 }).success).toBe(false);
  });

  it('enum tables are wire indices: order locked (append-only)', () => {
    expect([...FLEET_STATUS_MODES]).toEqual(['patrol', 'defend', 'hunt', 'escort', 'retreat']);
    expect([...FLEET_STATUS_STANCES]).toEqual(['aggressive', 'defensive', 'holdFire']);
    expect(FLEET_STATUS_ACTIVITIES.slice(0, 8)).toEqual(
      ['idle', 'moving', 'patrolling', 'chasing', 'attacking', 'retreating', 'formingUp', 'guarding'],
    );
    expect(FLEET_STATUS_ACTIVITIES.length).toBe(10); // + searching (RTS Part B slice 9), blocked (navigation slice 9)
    expect(FLEET_STATUS_ACTIVITIES[9]).toBe('blocked');
  });
});

describe('fleet_status lock slot (14)', () => {
  const rt = (row: FleetStatusRowWire): FleetStatusRowWire =>
    decodeFleetStatusRow(FleetStatusMessageSchema.parse(JSON.parse(JSON.stringify({ type: 'fleet_status', s: [encodeFleetStatusRow(row)] }))).s[0]!);

  it('round-trips locks (acquiring and locked) with a shield', () => {
    const row: FleetStatusRowWire = {
      id: 'h1', mode: 'defend', stance: 'aggressive', activity: 'attacking', targetId: 'swarm-3', shieldPct: 70,
      locks: [{ targetId: 'swarm-3', locked: true }, { targetId: 'pilot-9', locked: false }],
    };
    expect(rt(row)).toEqual(row);
  });

  it('sends a null shield to reach slot 14, and decodes it as no shield', () => {
    const row: FleetStatusRowWire = { id: 'h1', mode: 'defend', stance: 'defensive', activity: 'idle', targetId: null, locks: [{ targetId: 'swarm-1', locked: false }] };
    const t = encodeFleetStatusRow(row);
    expect(t[13]).toBeNull();
    expect(rt(row)).toEqual(row);
  });

  it('an older sender (no slot 14) parses with no locks', () => {
    const row: FleetStatusRowWire = { id: 'h1', mode: 'defend', stance: 'defensive', activity: 'idle', targetId: null, shieldPct: 10 };
    expect(encodeFleetStatusRow(row).length).toBe(14);
    expect(rt(row).locks).toBeUndefined();
  });

  it('rejects more than FLEET_STATUS_MAX_LOCKS locks or a bad stage', () => {
    const base = encodeFleetStatusRow({ id: 'h', mode: 'defend', stance: 'defensive', activity: 'idle', targetId: null, shieldPct: 0 });
    const many = Array.from({ length: FLEET_STATUS_MAX_LOCKS + 1 }, (_, i) => [`swarm-${i}`, 2]);
    expect(FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [[...base, many]] }).success).toBe(false);
    expect(FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [[...base, [['swarm-1', 3]]]] }).success).toBe(false);
  });

  it('pickIdForLockKey maps fire-control keys to pick ids', () => {
    expect(pickIdForLockKey('s:42')).toBe('swarm-42');
    expect(pickIdForLockKey('p:player-1')).toBe('player-1');
    expect(pickIdForLockKey('x:1')).toBeNull();
    expect(pickIdForLockKey('s')).toBeNull();
  });

  it('fleetLocksSlot: one entry per target at its best stage, released skipped, capped', () => {
    const groups = [
      { l: [{ t: 's:1', s: 1 }, { t: 's:2', s: 2, r: 1 as const }, { t: '', s: 0 }] },
      { l: [{ t: 's:1', s: 2 }, { t: 'p:pilot', s: 0 }] },
      { l: [{ t: 's:5', s: 1 }, { t: 's:6', s: 1 }, { t: 's:7', s: 1 }] },
    ];
    expect(fleetLocksSlot(groups)).toEqual([['swarm-1', 2], ['pilot', 0], ['swarm-5', 1], ['swarm-6', 1]]);
    expect(fleetLocksSlot(undefined)).toBeNull();
    expect(fleetLocksSlot([{ l: [{ t: 's:2', s: 2, r: 1 as const }] }])).toBeNull();
    expect(fleetLocksSlot([{ l: [{ t: 'p:sid', s: 2 }] }], (id) => `w-${id}`)).toEqual([['w-sid', 2]]);
  });

  it('slot 15 (ship intent S2b): per-group lock / hold / reload round-trips, even with no shield or locks', () => {
    const row: FleetStatusRowWire = {
      id: 'h', mode: 'hunt', stance: 'aggressive', activity: 'attacking', targetId: 'swarm-3',
      groups: [{ id: 'g1', lockSecs: 2.5, hold: 'reloading', readySecs: 1.2 }, { id: 'g2' }, { id: 'g3', lockSecs: 0, hold: 'line_blocked' }],
    };
    const t = encodeFleetStatusRow(row);
    expect(t[13]).toBeNull();
    expect(t[14]).toBeNull();
    const parsed = FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [t] });
    expect(parsed.success).toBe(true);
    expect(decodeFleetStatusRow(parsed.data!.s[0]!)).toEqual(row);
  });

  it('slot 15 rejects an unknown hold code, too many groups; a row without it still parses', () => {
    const base = encodeFleetStatusRow({ id: 'h', mode: 'defend', stance: 'defensive', activity: 'idle', targetId: null, shieldPct: 0, locks: [] });
    expect(FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [base] }).success).toBe(true);
    expect(FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [[...base, [['g', null, 99, null]]]] }).success).toBe(false);
    const many = Array.from({ length: FLEET_STATUS_MAX_GROUPS + 1 }, (_, i) => [`g${i}`, null, null, null]);
    expect(FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [[...base, many]] }).success).toBe(false);
  });

  it('fleetGroupSecsNow counts a sent time down and stops at 0', () => {
    expect(fleetGroupSecsNow(3, 1)).toBe(2);
    expect(fleetGroupSecsNow(3, 5)).toBe(0);
  });
});

describe('fleet_status target-gone slot (16)', () => {
  it('round-trips a gone Target mark, null-filling slots 13–15', () => {
    const row: FleetStatusRowWire = {
      id: 'h', mode: 'defend', stance: 'defensive', activity: 'idle', targetId: null,
      targetLost: { x: 120, y: -40, ageSecs: 0.5 },
    };
    const t = encodeFleetStatusRow(row);
    expect(t.slice(13, 16)).toEqual([null, null, null]);
    const parsed = FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [t] });
    expect(parsed.success).toBe(true);
    expect(decodeFleetStatusRow(parsed.data!.s[0]!)).toEqual(row);
  });

  it('rejects an age past the fade window; a row without slot 16 has no mark', () => {
    const base = encodeFleetStatusRow({ id: 'h', mode: 'defend', stance: 'defensive', activity: 'idle', targetId: null, shieldPct: 0, locks: [], groups: [] });
    const late = [...base, [0, 0, FLEET_TARGET_LOST_FADE_SECS + 0.1]];
    expect(FleetStatusMessageSchema.safeParse({ type: 'fleet_status', s: [late] }).success).toBe(false);
    expect(decodeFleetStatusRow(base).targetLost).toBeUndefined();
  });
});
