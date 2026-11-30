/**
 * Owner play test 2026-11-28 (battle-caps-vs-subcaps): owned AI-flown
 * capitals "were not locking the smaller ships or even attempting to". The
 * brain's ONE pick went into every group and each re-pick cancelled and
 * re-requested every lock, so the slow capital locks never finished. A
 * capital's groups now pick as its owner's AUTO groups do
 * (`wingmanCapitalLocks.ts`): own pick, kept while it is valid.
 * Real `LockSubsystem` (real lock times), mocked room.
 */
import { describe, expect, it } from 'vitest';
import { WingmanPilots, type WingmanPilotsHost } from './wingmanPilots.js';
import { LockSubsystem, type LockTargetView } from '../LockSubsystem.js';
import { getShipKind } from '../../../shared-types/shipKinds.js';

const HULL = 'hull-1';
const KIND = 'destroyer'; // main + AA groups

/** A hostile fighter `y` ahead of the hull (forward = +y at angle 0). */
const fighter = (x: number, y: number): LockTargetView => ({
  x, y, vx: 0, vy: 0, angle: 0, ship: true, kindId: 'fighter', shieldUp: false, radius: getShipKind('fighter').radius, hostile: true, terrain: false,
});

function setup() {
  const targets = new Map<string, LockTargetView>([['s:1', fighter(0, 400)], ['s:2', fighter(60, 420)]]);
  const cancels: string[] = [];
  const locks = new LockSubsystem({
    resolveTarget: (_s, key, out) => { const t = targets.get(key); if (!t) return false; Object.assign(out, t); return true; },
    shooterPose: (_s, out) => { out.x = 0; out.y = 0; out.vx = 0; out.vy = 0; out.angle = 0; return true; },
    shipOf: () => ({ kind: getShipKind(KIND), activated: [] }),
    // The room's pick (`FireControlLocks.autoPickFor`): `prefer` first, else the first that bears.
    autoPick: (_s, _r, _x, _y, bears, _any, _size, prefer) => {
      const p = targets.get(`s:${prefer}`);
      if (p && bears(p)) return `s:${prefer}`;
      for (const [k, t] of targets) if (bears(t)) return k;
      return null;
    },
    salvageOf: () => false,
    commitHostileAct: () => {},
    refreshHostility: () => {},
  });
  const cancel = locks.cancelLock.bind(locks);
  locks.cancelLock = (id, gid, key) => { cancels.push(gid); cancel(id, gid, key); };
  locks.enable(HULL, false, 'manual'); // as `attachWingman`
  const orders = { mode: 'defend', stance: 'defensive', order: null as null | { kind: 'move'; x: number; y: number }, target: null as string | null };
  const brain = { target: null as string | null, getTargetId(): string | null { return this.target; }, setKeptLockTarget(): void {} };
  const recs = new Map([['d1', { id: 'd1', kind: 1, entityId: 1 }], ['d2', { id: 'd2', kind: 1, entityId: 2 }]]);
  const host = {
    state: () => ({ ships: { get: (id: string) => (id === HULL ? { alive: true, playerId: 'owner', kind: KIND } : undefined) } }),
    fleet: { size: 1, idAt: () => HULL, ordersAt: () => orders, ownerAt: () => 'owner', squadFollowOf: () => null },
    lingeringSlots: new Map([[HULL, 0]]),
    lingeringPoseCache: new Map([[HULL, { x: 0, y: 0, vx: 0, vy: 0, angle: 0 }]]),
    playerToActiveShipInstance: new Map(),
    playerToSlot: () => new Map(),
    sabF32: () => new Float32Array(64 * 16),
    serverTick: () => 0,
    swarmEntityPoseInto: (id: string) => recs.has(id),
    swarmRegistry: { get: (id: string) => recs.get(id), getByEntityId: (n: number) => recs.get(`d${n}`) },
    aiController: () => ({ getBehaviour: () => brain }),
    wingmanLocks: () => locks,
    getActiveShip: () => undefined,
    resolveActiveShipKey: () => undefined,
    fleetStatusSoonFor: () => {},
  } as unknown as WingmanPilotsHost;
  const pilots = new WingmanPilots(host);
  /** One lock step: the target step then the lock step (both ~10 Hz in the room). */
  const step = (): void => { pilots.tickWingmanTargets(); locks.step(); };
  const aa = () => locks.wireFor(HULL)!.find((g) => g.id === 'aa')!;
  return { locks, orders, brain, step, aa, cancels };
}

describe('an AI-flown capital locks like its owner\'s AUTO groups (2026-11-28)', () => {
  it('its AA group LOCKS a fighter while the brain re-picks between two every step', () => {
    const t = setup();
    let locked = false;
    for (let i = 0; i < 300 && !locked; i++) { // 30 s of game time
      t.brain.target = i % 2 === 0 ? 'd1' : 'd2';
      t.step();
      locked = t.locks.hasLocked(HULL, 'aa');
    }
    expect(locked, 'AA locked despite the brain re-picking').toBe(true);
  });

  it('a lock in progress is never cancelled by a brain re-pick', () => {
    const t = setup();
    t.brain.target = 'd1';
    t.step();
    expect(t.aa().l.map((l) => l.t)).toEqual(['s:1']); // the brain's pick is preferred
    t.cancels.length = 0;
    for (let i = 0; i < 20; i++) { t.brain.target = i % 2 === 0 ? 'd2' : 'd1'; t.step(); }
    expect(t.cancels, 'no group cancelled on a re-pick').toEqual([]);
    expect(t.aa().l.map((l) => l.t)).toEqual(['s:1']);
  });

  it('Hold fire: no self-picked lock; back to Defensive, the groups pick again', () => {
    const t = setup();
    t.orders.stance = 'holdFire';
    t.brain.target = 'd1';
    for (let i = 0; i < 5; i++) t.step();
    expect(t.aa().l).toEqual([]);
    t.orders.stance = 'defensive';
    t.step();
    expect(t.aa().l.length).toBe(1);
  });

  it('an attack order retargets every group to the ordered ship', () => {
    const t = setup();
    t.brain.target = 'd1';
    t.step();
    t.orders.target = 'd2';
    t.brain.target = 'd2';
    t.step();
    for (const g of t.locks.wireFor(HULL)!) expect(g.l.map((l) => l.t)).toEqual(['s:2']);
  });
});
