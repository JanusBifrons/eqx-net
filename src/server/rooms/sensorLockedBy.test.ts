/**
 * Sensors S4: the "locked by" warning in a sensors room (owner 2026-12-01).
 * No row while a lock builds; a completed lock by a locker the pilot's side
 * sees is named; one by an unseen locker sends only a bearing (no id);
 * player lockers count; a room with the switch off is unchanged.
 */
import { describe, it, expect } from 'vitest';
import { NpcLockSubsystem, type NpcPose } from './NpcLockSubsystem.js';
import { SensorLockedBy } from './sensorLockedBy.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { decodeLockedByBearing, LOCKED_BY_BEARING_STEPS } from '../../shared-types/sensors/lockedByBearing.js';

interface Body { x: number; y: number; kind: string }

const pos: Record<string, Body> = {
  me: { x: 0, y: 0, kind: 'interceptor' },
  n1: { x: 0, y: 160, kind: 'fighter' }, // north of me
  rival: { x: -500, y: 0, kind: 'fighter' }, // a player, west of me
};

function rig(opts: { enabled: boolean; seen: Set<string>; playerLocks?: Array<[string, string]> }) {
  const write = (b: Body, out: NpcPose) => { out.x = b.x; out.y = b.y; out.vx = 0; out.vy = 0; out.angle = 0; return getShipKind(b.kind); };
  const npc = new NpcLockSubsystem({
    pilots: () => ['me'],
    pilotPose: (id, out) => (pos[id] ? write(pos[id]!, out) : null),
    forEachHostileNpc: (_pid, visit) => visit('n1', 7),
    npcPose: (id, out) => (pos[id] ? write(pos[id]!, out) : null),
  });
  let tick = 0;
  const sensors = {
    enabled: opts.enabled,
    sideOf: (id: string) => (id === 'n1' ? 'robots' : `player:${id}`),
    sideSees: (_side: string, id: string) => opts.seen.has(id),
    positionOf: (id: string, out: { x: number; y: number }) => {
      const b = pos[id]; if (!b) return false; out.x = b.x; out.y = b.y; return true;
    },
  };
  const locks = {
    enabledPlayers: () => ['me', 'rival'][Symbol.iterator](),
    forEachLocked: (v: { locked(lockerId: string, key: string): void }) => { for (const [l, k] of opts.playerLocks ?? []) v.locked(l, k); },
  };
  const lb = new SensorLockedBy({ sensors: () => sensors, npcLocks: () => npc, locks: () => locks, stamp: () => tick });
  return { npc, lb, step: () => { npc.step(); tick++; } };
}

describe('SensorLockedBy (sensors S4)', () => {
  it('a lock still building sends no row in a sensors room', () => {
    const r = rig({ enabled: true, seen: new Set(['n1']) });
    r.step();
    expect(r.npc.isLocked('n1', 'me')).toBe(false);
    expect(r.npc.wireFor('me')).toBeDefined(); // the NPC machine has its acquiring row...
    expect(r.lb.rowsFor('me')).toBeUndefined(); // ...but nothing is warned
    expect(r.lb.bearingsFor('me')).toBeUndefined();
    expect(r.lb.totalFor('me')).toBe(0);
  });

  it('a completed lock by a SEEN locker is named', () => {
    const r = rig({ enabled: true, seen: new Set(['n1']) });
    for (let i = 0; i < 200 && !r.npc.isLocked('n1', 'me'); i++) r.step();
    expect(r.lb.rowsFor('me')).toEqual([{ t: 's:7', s: 2, p: 100 }]);
    expect(r.lb.bearingsFor('me')).toBeUndefined();
    expect(r.lb.totalFor('me')).toBe(1);
    expect(r.lb.lockedTotalFor('me')).toBe(1);
  });

  it('a completed lock by an UNSEEN locker sends a bearing and no id', () => {
    const r = rig({ enabled: true, seen: new Set() });
    for (let i = 0; i < 200 && !r.npc.isLocked('n1', 'me'); i++) r.step();
    expect(r.lb.rowsFor('me')).toBeUndefined();
    const b = r.lb.bearingsFor('me')!;
    expect(b).toHaveLength(1);
    expect(Number.isInteger(b[0])).toBe(true);
    expect(b[0]).toBeGreaterThanOrEqual(0);
    expect(b[0]).toBeLessThan(LOCKED_BY_BEARING_STEPS);
    // North of me (+y): π/2.
    expect(decodeLockedByBearing(b[0]!)).toBeCloseTo(Math.PI / 2, 5);
    expect(JSON.stringify(b)).not.toContain('n1');
  });

  it('player lockers count: seen → named `p:<id>`, unseen → bearing (west)', () => {
    const seen = rig({ enabled: true, seen: new Set(['rival']), playerLocks: [['rival', 'p:me']] });
    seen.step();
    expect(seen.lb.rowsFor('me')).toEqual([{ t: 'p:rival', s: 2, p: 100 }]);
    const unseen = rig({ enabled: true, seen: new Set(), playerLocks: [['rival', 'p:me'], ['me', 'p:rival']] });
    unseen.step();
    expect(unseen.lb.rowsFor('me')).toBeUndefined();
    expect(decodeLockedByBearing(unseen.lb.bearingsFor('me')![0]!)).toBeCloseTo(Math.PI, 5);
    // The rival's own warning: my lock on them, from the east.
    expect(decodeLockedByBearing(unseen.lb.bearingsFor('rival')![0]!)).toBeCloseTo(0, 5);
  });

  it('switch off: unchanged (the NPC rows, acquiring included; no bearings; players not listed)', () => {
    const r = rig({ enabled: false, seen: new Set(), playerLocks: [['rival', 'p:me']] });
    r.step();
    expect(r.lb.rowsFor('me')).toBe(r.npc.wireFor('me'));
    expect(r.lb.rowsFor('me')![0]!.s).toBe(1);
    expect(r.lb.totalFor('me')).toBe(r.npc.totalFor('me'));
    expect(r.lb.lockedTotalFor('me')).toBe(r.npc.lockedTotalFor('me'));
    expect(r.lb.bearingsFor('me')).toBeUndefined();
  });

  it('steady state reuses the same rows and arrays (#14)', () => {
    const r = rig({ enabled: true, seen: new Set(['rival']), playerLocks: [['rival', 'p:me']] });
    r.step();
    const a = r.lb.rowsFor('me')!;
    const row = a[0];
    r.step();
    const b = r.lb.rowsFor('me')!;
    expect(b).toBe(a);
    expect(b[0]).toBe(row);
  });
});
