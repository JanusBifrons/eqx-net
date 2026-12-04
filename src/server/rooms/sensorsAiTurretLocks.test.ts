/**
 * Sensors S3b (#19): AI pilots and turrets lock only what their SIDE sees.
 * The predicate is `SensorSubsystem.trackableOn` (the shared `canLockState`);
 * here it is a fake set of GONE ids, so each machine's use of it is tested
 * on its own: the AI pilots' lock machine (`NpcLockSubsystem`), a capital's
 * turrets (`WeaponMountTicker`), a structure's turrets
 * (`StructureMountTicker`) and the AI target pick (`TargetPick`, an attack
 * order included). With no predicate (switch off) every existing suite runs
 * unchanged.
 */
import { describe, expect, it } from 'vitest';
import { NpcLockSubsystem, type NpcPose } from './NpcLockSubsystem.js';
import { WeaponMountTicker, type SwarmRecord } from './WeaponMountTicker.js';
import { turretSees, visitTurretLocks } from './turretSight.js';
import { StructureMountTicker, type TurretTargetView } from '../structures/StructureMountTicker.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { newLock, stepLock, unseenLockFails } from '../../core/combat/lockState.js';
import { SAB_TOTAL_BYTES, SLOT_ANGLE_OFF, SLOT_X_OFF, SLOT_Y_OFF, slotBase } from '../../shared-types/sabLayout.js';
import type { ShipState } from './schema/SectorState.js';
import { HostileDroneBehaviour } from '../../core/ai/HostileDroneBehaviour.js';
import type { AiEntity, AiWorldView } from '../../core/contracts/IAiBehaviour.js';

type Visit = { lockedOn(lockerId: string, targetId: string): void };
const collect = (out: string[]): Visit => ({ lockedOn: (a, b) => { out.push(`${a}>${b}`); } });

describe('the one rule (unseenLockFails): stepLock and the AI lock machine share it', () => {
  it('only an unfinished lock on an untrackable target fails', () => {
    expect(unseenLockFails(false, false)).toBe(true);
    expect(unseenLockFails(true, false)).toBe(false);
    expect(unseenLockFails(false, true)).toBe(false);
    const e = newLock('s:1', true);
    expect(stepLock(e, 0.1, 1, 1, 1, 1.5, false)).toBe('dropped');
  });
});

describe('NpcLockSubsystem — an AI pilot locks only a pilot its side sees', () => {
  function rig(gone: Set<string> | null) {
    const write = (x: number, kind: string, out: NpcPose) => { out.x = x; out.y = 0; out.vx = 0; out.vy = 0; out.angle = 0; return getShipKind(kind); };
    return new NpcLockSubsystem({
      pilots: () => ['p1'],
      pilotPose: (_id, out) => write(0, 'interceptor', out),
      forEachHostileNpc: (_pid, visit) => visit('n1', 1),
      npcPose: (_id, out) => write(160, 'fighter', out),
      trackable: gone === null ? undefined : (_npc, pid) => !gone.has(pid),
    });
  }
  const stepUntilLocked = (s: NpcLockSubsystem) => { for (let i = 0; i < 200 && !s.isLocked('n1', 'p1'); i++) s.step(); };

  it('cannot start a lock on a GONE pilot', () => {
    const s = rig(new Set(['p1']));
    for (let i = 0; i < 50; i++) s.step();
    expect(s.totalFor('p1')).toBe(0);
    expect(s.isLocked('n1', 'p1')).toBe(false);
    expect(s.fireBlocked('n1', 'p1')).toBe(true);
  });

  it('a lock still building fails the moment the pilot goes GONE', () => {
    const gone = new Set<string>();
    const s = rig(gone);
    s.step();
    expect(s.totalFor('p1')).toBe(1);
    expect(s.isLocked('n1', 'p1')).toBe(false);
    gone.add('p1');
    s.step();
    expect(s.totalFor('p1')).toBe(0);
    expect(s.wireFor('p1')).toBeUndefined();
  });

  it('a completed lock holds through GONE, and is visited as a sensor for the NPC', () => {
    const gone = new Set<string>();
    const s = rig(gone);
    stepUntilLocked(s);
    expect(s.isLocked('n1', 'p1')).toBe(true);
    gone.add('p1');
    for (let i = 0; i < 20; i++) s.step();
    expect(s.isLocked('n1', 'p1')).toBe(true);
    const seen: string[] = [];
    s.forEachLocked(collect(seen));
    expect(seen).toEqual(['n1>p1']);
  });

  it('switch off (no predicate): locks as before', () => {
    const s = rig(null);
    stepUntilLocked(s);
    expect(s.isLocked('n1', 'p1')).toBe(true);
  });
});

/** A battleship at the origin with a slow pilot abeam on each side (capitalLockGate's rig). */
function capitalRig(gone: Set<string> | null) {
  const sab = new Float32Array(new ArrayBuffer(SAB_TOTAL_BYTES));
  const b = slotBase(10);
  sab[b + SLOT_X_OFF] = 0; sab[b + SLOT_Y_OFF] = 0; sab[b + SLOT_ANGLE_OFF] = 0;
  const recs: SwarmRecord[] = [{ id: 'bs', slot: 10, kind: 1, shipKind: 'battleship' }];
  const poses = new Map([
    ['p1', { x: 1200, y: 0, vx: 0, vy: 10, angle: 0 }],
    ['p2', { x: -1200, y: 0, vx: 0, vy: 10, angle: 0 }],
  ]);
  const ship = { alive: true, isActive: true, kind: 'battleship' } as unknown as ShipState;
  let tick = 0;
  const t: WeaponMountTicker = new WeaponMountTicker({
    sabF32: sab,
    playerToSlot: new Map([['p1', 0], ['p2', 1]]),
    swarmRegistry: { all: () => recs, size: () => 1 },
    shipPoseCache: poses,
    getActiveShip: () => ship,
    aiController: { getBehaviour: () => ({ hostileTo: new Set(['p1', 'p2']) }) },
    swarmHealth: () => new Map(),
    resolveSlotMounts: (k) => k.mounts,
    resolveInstanceMounts: () => getShipKind('fighter').mounts,
    resolveInstanceFireMounts: () => getShipKind('fighter').mounts,
    currentTick: () => tick,
    fireBlocked: () => true,
    fireDroneMount: () => {},
    trackable: gone === null ? undefined : (_id, target) => !gone.has(target),
  });
  const picked = new Set<string>();
  const run = (ticks: number) => {
    const end = tick + ticks;
    for (; tick < end; tick++) {
      t.tickDrone();
      for (const id of t.droneMountTargetIds.get('bs') ?? []) if (id) picked.add(id);
    }
  };
  return { t, picked, run };
}

describe('turrets — a ship turret and a structure turret are gated the same way', () => {
  it('a capital turret never picks a GONE pilot; with the switch off it picks both', () => {
    const on = capitalRig(new Set(['p2']));
    on.run(600);
    expect([...on.picked]).toEqual(['p1']);
    const off = capitalRig(null);
    off.run(600);
    expect([...off.picked].sort()).toEqual(['p1', 'p2']);
  });

  it('a capital turret lets go of a held pilot that goes GONE', () => {
    const gone = new Set<string>();
    const r = capitalRig(gone);
    r.run(600);
    expect(r.picked.has('p2')).toBe(true);
    gone.add('p2');
    r.run(5);
    expect(r.t.droneMountTargetIds.get('bs')!.includes('p2')).toBe(false);
  });

  it('turretSees: missiles are no contacts; absent predicate = always', () => {
    const no = () => false;
    expect(turretSees(no, 'bs', 'm1', 'ordnance')).toBe(true);
    expect(turretSees(no, 'bs', 'p1', 'capital')).toBe(false);
    expect(turretSees(undefined, 'bs', 'p1', 'capital')).toBe(true);
  });

  it('visitTurretLocks visits only completed locks', () => {
    const a = newLock('s1', true); a.stage = 'locked';
    const b = newLock('s2', true);
    const c = newLock('', true); c.stage = 'locked';
    const seen: string[] = [];
    visitTurretLocks(new Map([['bs', [a, b, c]]]), collect(seen));
    expect(seen).toEqual(['bs>s1']);
  });

  function structureRig(gone: Set<string> | null) {
    let cands: TurretTargetView[] = [];
    const shots: string[] = [];
    const ticker = new StructureMountTicker({
      targets: (x, y, range, _owner, out) => { let n = 0; for (const c of cands) if (Math.hypot(c.x - x, c.y - y) <= range) out[n++] = c; return n; },
      fire: (_r, _k, _i, _m, _d, _x, _y, target) => { shots.push(target.id); return true; },
      trackable: gone === null ? undefined : (_owner, id) => !gone.has(id),
    });
    const kind = getStructureKind('coastal_casemate_8in');
    const rec = { id: 'g', kind: 'coastal_casemate_8in', owner: 'npc:red', x: 0, y: 0, rot: 0, level: 1, isConstructed: true } as unknown as StructureRecord;
    let now = 0;
    const step = (n: number) => { for (let i = 0; i < n; i++) { now += 100; ticker.tick(rec, kind, kind.mounts!, now, ticker.beginTick(now, 0.1)); } };
    const set = (ids: string[]) => { cands = ids.map((id) => ({ id, entityId: 1, x: 0, y: 2000, vx: 0, vy: 0, cls: 'capital', signature: 200 })); };
    return { ticker, shots, step, set };
  }

  it('a structure turret never picks or locks a GONE contact', () => {
    const h = structureRig(new Set(['c1']));
    h.set(['c1']);
    h.step(200);
    expect(h.shots).toEqual([]);
    expect(h.ticker.lockOf('g', 0)!.target).toBe('');
  });

  it('a structure turret lock still building fails at GONE; a completed one holds and is visited', () => {
    const gone = new Set<string>();
    const h = structureRig(gone);
    h.set(['c1']);
    h.step(1);
    expect(h.ticker.lockOf('g', 0)!.target).toBe('c1');
    expect(h.ticker.lockOf('g', 0)!.stage).not.toBe('locked');
    gone.add('c1');
    h.step(1);
    expect(h.ticker.lockOf('g', 0)!.target).toBe(''); // let go: no churn on a target it can't see
    gone.delete('c1');
    for (let i = 0; i < 400 && h.ticker.lockOf('g', 0)!.stage !== 'locked'; i++) h.step(1);
    expect(h.ticker.lockOf('g', 0)!.stage).toBe('locked');
    gone.add('c1');
    h.step(20);
    expect(h.ticker.lockOf('g', 0)!.stage).toBe('locked');
    const seen: string[] = [];
    h.ticker.forEachLocked(collect(seen));
    expect(seen).toEqual(['npc:red>c1']);
  });
});

describe('AI target pick — never a GONE contact, an attack order included', () => {
  const KIND = getShipKind('fighter');
  function run(b: HostileDroneBehaviour, v: AiWorldView & { tick: number }, ticks = 10): void {
    const e: AiEntity = { id: 'own-1', x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
    for (let t = 100; t < 100 + ticks; t++) { v.tick = t; b.tick(e, v); }
  }
  const view = (gone: Set<string> | null) => ({
    players: [], tick: 0, dtSec: 1 / 60,
    swarms: [{ id: 'foe', x: 0, y: 400, vx: 0, vy: 0, angle: 0, allegiance: 'pirates', kindId: 'fighter' }],
    sees: gone === null ? undefined : (_o: string, t: string) => !gone.has(t),
  }) as unknown as AiWorldView & { tick: number };

  it('an attack order on a GONE contact never picks it (so no lock starts); seen again, it does', () => {
    const b = new HostileDroneBehaviour(KIND, { side: 'players', ownerId: 'owner-1' });
    b.setOrderedTarget('foe', 100);
    b.markHostile('foe');
    const gone = new Set(['foe']);
    const v = view(gone);
    run(b, v);
    expect(b.getTargetId()).toBeNull();
    gone.delete('foe');
    run(b, v);
    expect(b.getTargetId()).toBe('foe');
  });

  it('switch off (no view.sees): the ordered contact is picked', () => {
    const b = new HostileDroneBehaviour(KIND, { side: 'players', ownerId: 'owner-1' });
    b.setOrderedTarget('foe', 100);
    b.markHostile('foe');
    run(b, view(null));
    expect(b.getTargetId()).toBe('foe');
  });
});
