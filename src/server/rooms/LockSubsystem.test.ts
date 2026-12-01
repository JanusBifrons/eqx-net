import { describe, it, expect } from 'vitest';
import { LockSubsystem, type LockSubsystemDeps, type LockTargetView } from './LockSubsystem.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipLockRange } from '../../core/combat/mountReach.js';

/**
 * exp/fire-control P2 — the server lock rules, hand-rolled mocks (no server).
 * One player 'p1' in a fighter at the origin; targets are a map of key → view.
 */
function harness(kindId = 'fighter'): {
  locks: LockSubsystem;
  targets: Map<string, LockTargetView>;
  commits: string[];
  /** Every `refreshHostility` key, in order. */
  refreshes: string[];
  setAuto: (key: string | null) => void;
  /** The `anyTarget` flag of every `autoPick` call, in order. */
  anyTargetArgs: boolean[];
  /** Dep call counts (`shipOf`, `resolveTarget`). */
  calls: { shipOf: number; resolve: number };
  /** Keys `salvageOf` calls salvage (never haulable). */
  salvage: Set<string>;
} {
  const targets = new Map<string, LockTargetView>();
  const commits: string[] = [];
  const refreshes: string[] = [];
  let auto: string | null = null;
  const anyTargetArgs: boolean[] = [];
  const calls = { shipOf: 0, resolve: 0 };
  const salvage = new Set<string>();
  const deps: LockSubsystemDeps = {
    resolveTarget: (_p, key, out) => {
      calls.resolve++;
      const t = targets.get(key);
      if (!t) return false;
      Object.assign(out, t);
      return true;
    },
    shooterPose: (_p, out) => {
      out.x = 0; out.y = 0; out.vx = 0; out.vy = 0; out.angle = 0;
      return true;
    },
    shipOf: () => { calls.shipOf++; return { kind: getShipKind(kindId), activated: [] }; },
    salvageOf: (_p, key, out) => {
      if (!salvage.has(key)) return false;
      out.mass = Infinity; out.holdWeight = Infinity; out.freeHold = 0;
      return true;
    },
    autoPick: (_p, _r, _x, _y, bears, anyTarget) => {
      anyTargetArgs.push(anyTarget);
      if (auto === null) return null;
      const t = targets.get(auto);
      return t && bears(t) ? auto : null;
    },
    commitHostileAct: (_p, key) => commits.push(key),
    refreshHostility: (_p, key) => refreshes.push(key),
  };
  const locks = new LockSubsystem(deps);
  locks.enable('p1');
  return { locks, targets, commits, refreshes, setAuto: (k) => { auto = k; }, anyTargetArgs, calls, salvage };
}

const still = (x: number, hostile: boolean): LockTargetView => ({ x, y: 0, vx: 0, vy: 0, angle: 0, ship: false, kindId: null, shieldUp: false, radius: 30, hostile, terrain: false });
/** Neutral terrain (asteroid / scrap / wreck piece): `resolveLockTarget` fills `terrain`. */
const rock = (x: number): LockTargetView => ({ ...still(x, false), terrain: true });
/** Crossing far too fast for a fighter's guns to track (past `maxSeconds`). */
const crossing = (x: number, hostile: boolean): LockTargetView => ({ ...still(x, hostile), vy: 5000 });
/** Lock-line bearing straight ahead (+y; ship-angle convention: forward = (-sin b, cos b)). */
const AHEAD = 0;
const steps = (l: LockSubsystem, n: number): void => { for (let i = 0; i < n; i++) l.step(); };

describe('LockSubsystem', () => {
  it('an untracked player has no locks, so it may not fire (lock-to-fire is universal)', () => {
    const h = harness();
    expect(h.locks.hasLocked('someone-else', 'primary')).toBe(false);
  });

  it('a hostile target locks after its lock time, then the group may fire', () => {
    const h = harness();
    h.targets.set('s:1', still(200, true));
    expect(h.locks.requestLock('p1', 'primary', 's:1')).toBe(true);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(false);
    steps(h.locks, 40); // 4 s
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    expect(h.commits).toEqual([]);
  });

  it('a neutral target runs the failsafe; finishing it commits a hostile act once', () => {
    const h = harness();
    h.targets.set('s:2', still(200, false));
    h.locks.requestLock('p1', 'primary', 's:2');
    steps(h.locks, 80);
    expect(h.commits).toEqual(['s:2']);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
  });

  it('locks keep it hostile: a live lock on a hostile target refreshes hostility every step; a failsafe or a cancelled lock does not', () => {
    const h = harness();
    h.targets.set('s:9', still(200, true));
    h.targets.set('s:8', still(200, false));
    h.locks.requestLock('p1', 'primary', 's:9');
    steps(h.locks, 5); // acquiring counts
    expect(h.refreshes.length).toBe(5);
    steps(h.locks, 40); // locked counts
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    expect(h.refreshes.length).toBe(45);
    expect(new Set(h.refreshes)).toEqual(new Set(['s:9']));
    h.locks.cancelLock('p1', 'primary');
    h.locks.requestLock('p1', 'primary', 's:8'); // neutral: failsafe, no refresh
    h.refreshes.length = 0;
    steps(h.locks, 3);
    expect(h.refreshes).toEqual([]);
  });

  it('cancelling during the failsafe is harmless', () => {
    const h = harness();
    h.targets.set('s:3', still(200, false));
    h.locks.requestLock('p1', 'primary', 's:3');
    steps(h.locks, 3);
    h.locks.cancelLock('p1', 'primary', 's:3');
    steps(h.locks, 80);
    expect(h.commits).toEqual([]);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(false);
  });

  it('auto groups acquire their own hostile target; manual groups do not', () => {
    const h = harness();
    h.targets.set('s:4', { x: 0, y: 200, vx: 0, vy: 0, angle: 0, ship: false, kindId: null, shieldUp: false, radius: 30, hostile: true } /* ahead: inside the fixed guns' window */);
    h.setAuto('s:4');
    steps(h.locks, 40);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);

    const m = harness();
    m.targets.set('s:4', { x: 0, y: 200, vx: 0, vy: 0, angle: 0, ship: false, kindId: null, shieldUp: false, radius: 30, hostile: true } /* ahead: inside the fixed guns' window */);
    m.setAuto('s:4');
    m.locks.setMode('p1', 'primary', 'manual');
    steps(m.locks, 40);
    expect(m.locks.hasLocked('p1', 'primary')).toBe(false);
  });

  it('switching to MAN cancels the lock AUTO was still building, keeps a manual one', () => {
    // User report (1v3 clip, 2026-11-08): both groups ended up on the same
    // fighter because their AUTO locks were already building when the pilot
    // flipped them to MAN.
    const h = harness();
    h.targets.set('s:4', { x: 0, y: 200, vx: 0, vy: 0, angle: 0, ship: false, kindId: null, shieldUp: false, radius: 30, hostile: true });
    h.setAuto('s:4');
    steps(h.locks, 1); // AUTO picks s:4 and starts acquiring
    expect(h.locks.wireFor('p1')?.find((g) => g.id === 'primary')?.l.length).toBe(1);
    h.setAuto(null);
    h.locks.setMode('p1', 'primary', 'manual');
    expect(h.locks.wireFor('p1')?.find((g) => g.id === 'primary')?.l.length ?? 0).toBe(0);
    steps(h.locks, 40);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(false);

    // A lock the pilot asked for themselves survives the switch.
    const m = harness();
    m.targets.set('s:5', still(200, true));
    m.locks.requestLock('p1', 'primary', 's:5');
    steps(m.locks, 1);
    m.locks.setMode('p1', 'primary', 'manual');
    steps(m.locks, 40);
    expect(m.locks.hasLocked('p1', 'primary')).toBe(true);
  });

  it('a target that disappears is dropped; one that cannot be tracked drops after grace', () => {
    const h = harness();
    h.targets.set('s:5', still(200, true));
    h.locks.requestLock('p1', 'primary', 's:5');
    steps(h.locks, 40);
    h.targets.delete('s:5');
    h.locks.step();
    expect(h.locks.wireFor('p1')![0]!.l).toHaveLength(0);

    h.targets.set('s:6', still(200, true));
    h.locks.requestLock('p1', 'primary', 's:6');
    steps(h.locks, 40);
    h.targets.set('s:6', crossing(200, true)); // too fast to track
    steps(h.locks, 20); // 2 s > 1.5 s grace
    expect(h.locks.hasLocked('p1', 'primary')).toBe(false);
  });

  it('an untrackable lock is marked blocked on the wire (c=1) until it can be tracked again', () => {
    // User report (1v3 clip, 2026-11-08): LOCK in the info box "did nothing".
    // The lock sat at 0 % and dropped after the grace with no feedback. The
    // wire must say "can't lock" so the HUD can. Since locks work at any
    // distance (owner 2026-11-14) only an untrackable target sets it.
    const h = harness();
    h.targets.set('s:9', crossing(200, true));
    h.locks.requestLock('p1', 'primary', 's:9');
    steps(h.locks, 1);
    const wire = () => h.locks.wireFor('p1')?.find((g) => g.id === 'primary')?.l[0];
    expect(wire()?.c).toBe(1);
    h.targets.set('s:9', still(200, true)); // trackable again
    steps(h.locks, 1);
    expect(wire()?.c).toBeUndefined();
  });

  // Owner 2026-11-21 (reverses "any distance", 2026-11-14): a ship's lock
  // range is its own longest weapon's reach (`shipLockRange`), hull to hull.
  const lockEdge = (kindId: string, targetRadius = 30): number => getShipKind(kindId).radius + shipLockRange(getShipKind(kindId)) + targetRadius;
  const lockWithin = (h: ReturnType<typeof harness>, group: string, n = 600): boolean => {
    for (let i = 0; i < n && !h.locks.hasLocked('p1', group); i++) h.locks.step();
    return h.locks.hasLocked('p1', group);
  };

  it('a fighter (short guns) can not lock past its longest weapon reach', () => {
    const edge = lockEdge('fighter');
    const inside = harness();
    inside.targets.set('s:1', still(edge - 20, true));
    inside.locks.requestLock('p1', 'primary', 's:1');
    expect(lockWithin(inside, 'primary')).toBe(true);

    const h = harness();
    h.targets.set('s:1', still(edge + 20, true));
    h.locks.requestLock('p1', 'primary', 's:1');
    h.locks.step();
    expect(h.locks.wireFor('p1')![0]!.l[0]?.c).toBe(1); // CAN'T TRACK
    expect(lockWithin(h, 'primary')).toBe(false);
  });

  it('a railgun battleship locks far past a fighter range, with every group, out to its own lock range only', () => {
    const fighterEdge = lockEdge('fighter');
    const h = harness('battleship-rail');
    h.locks.step();
    const groups = h.locks.wireFor('p1')!;
    // Every group (even the short AA) locks out to the ship's longest gun.
    const d = getShipKind('battleship-rail').radius + 30 + 20_000;
    expect(d - getShipKind('battleship-rail').radius).toBeGreaterThan(fighterEdge * 10);
    h.targets.set('s:1', still(d, true));
    for (const g of groups) { h.locks.setMode('p1', g.id, 'manual'); h.locks.requestLock('p1', g.id, 's:1'); }
    for (let i = 0; i < 6000 && groups.some((g) => !h.locks.hasLocked('p1', g.id)); i++) h.locks.step();
    for (const g of groups) expect(h.locks.hasLocked('p1', g.id)).toBe(true);
    // ...but not past its own lock range.
    const far = harness('battleship-rail');
    far.locks.step();
    const g0 = far.locks.wireFor('p1')![0]!.id;
    far.targets.set('s:1', still(lockEdge('battleship-rail') + 50, true));
    far.locks.requestLock('p1', g0, 's:1');
    expect(lockWithin(far, g0)).toBe(false);
  });

  it('a manual lock breaks once its target leaves lock range (after the grace)', () => {
    const h = harness();
    h.locks.setMode('p1', 'primary', 'manual');
    h.targets.set('s:6', still(200, true));
    h.locks.requestLock('p1', 'primary', 's:6');
    steps(h.locks, 40);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    // Out to the edge of lock range, past fire range: still held.
    h.targets.set('s:6', still(lockEdge('fighter') - 20, true));
    steps(h.locks, 50);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    // Past lock range: held through the 1.5 s grace, then dropped.
    h.targets.set('s:6', still(lockEdge('fighter') + 200, true));
    steps(h.locks, 5);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    steps(h.locks, 50);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(false);
  });

  it('AUTO releases its lock once the target leaves fire range, then re-picks', () => {
    const h = harness();
    h.targets.set('s:4', { ...still(0, true), y: 200 }); // ahead: in the fixed guns' window
    h.setAuto('s:4');
    steps(h.locks, 40);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    // s:4 runs far out of fire range; s:5 is now the nearest hostile in reach.
    h.targets.set('s:4', { ...still(0, true), y: 50_000 });
    h.targets.set('s:5', { ...still(0, true), y: 250 });
    h.setAuto('s:5');
    steps(h.locks, 2);
    const keys = h.locks.wireFor('p1')!.find((g) => g.id === 'primary')!.l.map((l) => l.t);
    expect(keys).toEqual(['s:5']);
    steps(h.locks, 40);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
  });

  it('a full queue drops the oldest lock (fighter capacity 1)', () => {
    const h = harness();
    h.targets.set('s:7', still(200, true));
    h.targets.set('s:8', still(220, true));
    h.locks.requestLock('p1', 'primary', 's:7');
    h.locks.requestLock('p1', 'primary', 's:8');
    const wire = h.locks.wireFor('p1')!;
    expect(wire[0]!.l.map((l) => l.t)).toEqual(['s:8']);
  });

  it('aims each mount at its group target and writes the wire in place', () => {
    const h = harness();
    h.targets.set('s:9', still(200, true));
    h.locks.requestLock('p1', 'primary', 's:9');
    const mountId = getShipKind('fighter').mounts![0]!.id;
    expect(h.locks.aimKeyFor('p1', mountId)).toBe('s:9');
    const wire = h.locks.wireFor('p1')!;
    const ref = wire[0]!.l[0]!;
    steps(h.locks, 5);
    expect(h.locks.wireFor('p1')![0]!.l[0]).toBe(ref); // same object, progress updated
    expect(ref.p).toBeGreaterThan(0);
  });

  it('testMode instantLock: a lock completes on the next step (a failsafe still commits)', () => {
    const h = harness();
    h.locks.enable('p1', true);
    h.targets.set('s:1', still(200, false));
    h.locks.requestLock('p1', 'primary', 's:1');
    steps(h.locks, 1);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    expect(h.commits).toEqual(['s:1']);
  });

  it('testMode instantLock alone does NOT widen AUTO targeting; anyTarget does', () => {
    const instantOnly = harness();
    instantOnly.locks.enable('p1', true);
    steps(instantOnly.locks, 3);
    expect(instantOnly.anyTargetArgs.length).toBeGreaterThan(0);
    expect(instantOnly.anyTargetArgs.every((a) => a === false)).toBe(true);

    const wide = harness();
    wide.locks.enable('p1', false, null, true);
    steps(wide.locks, 3);
    expect(wide.anyTargetArgs.length).toBeGreaterThan(0);
    expect(wide.anyTargetArgs.every((a) => a === true)).toBe(true);

    // Both together: AUTO wide AND the picked (neutral) target locks at once.
    const both = harness();
    both.locks.enable('p1', true, null, true);
    both.targets.set('s:1', { x: 0, y: 200, vx: 0, vy: 0, angle: 0, ship: false, kindId: null, shieldUp: false, radius: 30, hostile: false });
    both.setAuto('s:1');
    steps(both.locks, 2);
    expect(both.anyTargetArgs.every((a) => a === true)).toBe(true);
    expect(both.locks.hasLocked('p1', 'primary')).toBe(true);
  });

  it('testMode groupMode=manual: every group starts in MAN and AUTO never self-picks', () => {
    const h = harness('missile-frigate');
    h.locks.enable('p1', true, 'manual');
    h.targets.set('s:1', { x: 0, y: 200, vx: 0, vy: 0, angle: 0, ship: false, kindId: null, shieldUp: false, radius: 30, hostile: true }); // dead ahead
    h.setAuto('s:1');
    steps(h.locks, 5);
    const wire = h.locks.wireFor('p1')!;
    // Point defence is automatic: its group is never a lock group (no HUD button).
    expect(wire.map((g) => g.id)).toEqual(['missiles']);
    for (const g of wire) {
      expect(g.m).toBe(1);
      expect(g.l).toEqual([]);
      expect(h.locks.hasLocked('p1', g.id)).toBe(false);
    }
    // A group switched to AUTO afterwards picks + locks as usual.
    h.locks.setMode('p1', 'missiles', 'auto');
    steps(h.locks, 2);
    expect(h.locks.hasLocked('p1', 'missiles')).toBe(true);
    expect(h.locks.hasLocked('p1', 'pd')).toBe(false);
  });

  it('forceLock (integration test hook) locks every group at once, or one group', () => {
    const h = harness();
    h.targets.set('s:1', still(200, true));
    expect(h.locks.forceLock('p1', 's:1', 'nope')).toBe(0);
    expect(h.locks.forceLock('p1', 's:9')).toBe(0);
    expect(h.locks.forceLock('p1', 's:1')).toBeGreaterThan(0);
    expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    expect(h.locks.forceLock('nobody', 's:1')).toBe(0);
  });

  it('shipKeyMoved: locks on the ship follow its new key, and its own groups move to the sibling machine', () => {
    // p1 holds a lock on ship `p:hull`; the ship's own groups (key `hull`, in
    // the sibling machine) hold a lock on `s:1`. Its owner `p2` takes it.
    const h = harness();
    const sib = harness();
    h.targets.set('p:hull', still(200, true));
    h.targets.set('p:p2', still(200, true));
    sib.targets.set('s:1', still(200, true));
    expect(h.locks.forceLock('p1', 'p:hull', 'primary')).toBe(1);
    sib.locks.enable('hull', false, 'manual');
    expect(sib.locks.forceLock('hull', 's:1')).toBeGreaterThan(0);
    h.locks.enable('p2');

    sib.locks.shipKeyMoved('hull', 'p2', h.locks);
    expect(h.locks.wireFor('p1')![0]!.l.map((l) => l.t), 'the lock on the ship, re-keyed').toEqual(['p:p2']);
    expect(h.locks.hasLocked('p1', 'primary'), 'still LOCKED, no restart').toBe(true);
    expect(h.locks.wireFor('p2')?.[0]?.l[0]?.t, 'the ship\'s own lock is now its pilot\'s').toBe('s:1');
    expect(h.locks.hasLocked('p2', 'primary')).toBe(true);
    expect(h.locks.wireFor('p2')![0]!.m, 'the pilot gets the slot start mode (AUTO), not the AI pilot\'s MAN').toBe(0);
    expect(sib.locks.wireFor('hull'), 'nothing left behind').toBeUndefined();

    // And back: the owner lets go; with no AI pilot (`into` null) its locks drop.
    h.locks.shipKeyMoved('p2', 'hull', null);
    expect(h.locks.wireFor('p1')![0]!.l[0]!.t).toBe('p:hull');
    expect(h.locks.wireFor('p2')).toBeUndefined();
  });

  describe('targetSplit (a locked rock / wreck piece breaks)', () => {
    // A capital group holds 3 locks. Pieces come biggest first.
    const setup = (): { h: ReturnType<typeof harness>; gid: string } => {
      const h = harness('destroyer');
      for (const k of ['s:1', 's:9', 's:11', 's:12', 's:13']) h.targets.set(k, rock(200));
      expect(h.locks.forceLock('p1', 's:1')).toBeGreaterThan(0);
      const gid = h.locks.wireFor('p1')![0]!.id;
      return { h, gid };
    };
    const keys = (h: ReturnType<typeof harness>, gid: string): string[] =>
      h.locks.wireFor('p1')!.find((g) => g.id === gid)!.l.map((l) => l.t);

    it('a locked target splitting into 3 pieces with 2 free slots: the two biggest pieces, both LOCKED at once', () => {
      const { h, gid } = setup();
      h.locks.cancelLock('p1', gid);
      h.locks.forceLock('p1', 's:9', gid); // an unrelated lock takes one of the 3 slots
      h.locks.forceLock('p1', 's:1', gid);
      h.locks.targetSplit('s:1', ['s:11', 's:12', 's:13']);
      expect(keys(h, gid)).toEqual(['s:9', 's:11', 's:12']);
      for (const l of h.locks.wireFor('p1')!.find((g) => g.id === gid)!.l) expect(l.s, l.t).toBe(2);
      expect(h.locks.hasLocked('p1', gid)).toBe(true);
      expect(h.commits, 'a split is not a hostile act').toEqual([]);
    });

    it('a group with no lock on the target is untouched', () => {
      const { h, gid } = setup();
      h.locks.cancelLock('p1', gid);
      h.locks.forceLock('p1', 's:9', gid);
      h.locks.targetSplit('s:1', ['s:11', 's:12', 's:13']);
      expect(keys(h, gid)).toEqual(['s:9']);
    });

    it('a piece the group already locks is not doubled', () => {
      const { h, gid } = setup();
      h.locks.cancelLock('p1', gid);
      h.locks.forceLock('p1', 's:11', gid);
      h.locks.forceLock('p1', 's:1', gid);
      h.locks.targetSplit('s:1', ['s:11', 's:12', 's:13']);
      expect(keys(h, gid)).toEqual(['s:11', 's:12', 's:13']);
    });
  });

  describe('held locks (the lock line)', () => {
    const pct = (h: ReturnType<typeof harness>): number => h.locks.wireFor('p1')![0]!.l[0]?.p ?? -1;
    const ahead = (y: number): LockTargetView => ({ x: 0, y, vx: 0, vy: 0, angle: 0, ship: false, kindId: null, shieldUp: false, radius: 30, hostile: true, terrain: false });

    it('builds only while held: let go part-way and it drains back to 0, then drops', () => {
      const h = harness();
      h.targets.set('s:1', ahead(200));
      h.locks.trackLock('p1', 'primary', 's:1', AHEAD);
      steps(h.locks, 6);
      const built = pct(h);
      expect(built).toBeGreaterThan(10);
      expect(h.locks.hasLocked('p1', 'primary')).toBe(false);
      h.locks.trackLock('p1', 'primary', null); // let go
      steps(h.locks, 1);
      expect(pct(h)).toBeLessThan(built);
      expect(h.locks.wireFor('p1')![0]!.l[0]!.r).toBe(1);
      steps(h.locks, 40);
      expect(h.locks.wireFor('p1')![0]!.l.length).toBe(0);
    });

    it('the line coming back onto a draining target resumes it; held to the end it locks', () => {
      const h = harness();
      h.targets.set('s:1', ahead(200));
      h.locks.trackLock('p1', 'primary', 's:1', AHEAD);
      steps(h.locks, 5);
      h.locks.trackLock('p1', 'primary', null);
      steps(h.locks, 2);
      const low = pct(h);
      h.locks.trackLock('p1', 'primary', 's:1', AHEAD); // back on it
      steps(h.locks, 2);
      expect(pct(h)).toBeGreaterThan(low);
      expect(h.locks.wireFor('p1')![0]!.l[0]!.r).toBeUndefined();
      steps(h.locks, 40);
      expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
      // Once locked, letting go keeps the lock.
      h.locks.trackLock('p1', 'primary', null);
      steps(h.locks, 30);
      expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    });

    it('lock_track is verified: a target off the claimed line (or with no bearing) is not held', () => {
      const h = harness();
      h.targets.set('s:1', ahead(200));
      h.locks.trackLock('p1', 'primary', 's:1', Math.PI / 2); // line points the other way
      steps(h.locks, 6);
      expect(h.locks.wireFor('p1')![0]!.l.length).toBe(0);
      h.locks.trackLock('p1', 'primary', 's:1'); // no bearing
      steps(h.locks, 6);
      expect(h.locks.wireFor('p1')![0]!.l.length).toBe(0);
      h.locks.trackLock('p1', 'primary', 's:1', AHEAD); // on the line: held
      steps(h.locks, 1);
      expect(h.locks.wireFor('p1')![0]!.l[0]!.t).toBe('s:1');
    });

    it('lock_track holds a target on the line out to lock range, not past it', () => {
      const edge = getShipKind('fighter').radius + shipLockRange(getShipKind('fighter')) + 30;
      const h = harness();
      h.targets.set('s:2', ahead(edge - 20));
      h.locks.trackLock('p1', 'primary', 's:2', AHEAD);
      steps(h.locks, 1);
      expect(h.locks.wireFor('p1')![0]!.l[0]?.t).toBe('s:2');
      const far = harness();
      far.targets.set('s:2', ahead(edge + 20));
      far.locks.trackLock('p1', 'primary', 's:2', AHEAD);
      steps(far.locks, 1);
      expect(far.locks.wireFor('p1')![0]!.l.length).toBe(0);
    });

    it('a claim that leaves the line releases the held lock', () => {
      const h = harness();
      h.targets.set('s:1', ahead(200));
      h.locks.trackLock('p1', 'primary', 's:1', AHEAD);
      steps(h.locks, 4);
      h.locks.trackLock('p1', 'primary', 's:1', Math.PI); // same key, line now behind
      steps(h.locks, 1);
      expect(h.locks.wireFor('p1')![0]!.l[0]!.r).toBe(1);
    });

    it('a draining held lock pressed with Lock (requestLock) now runs to completion', () => {
      const h = harness();
      h.targets.set('s:1', ahead(200));
      h.locks.trackLock('p1', 'primary', 's:1', AHEAD);
      steps(h.locks, 4);
      h.locks.trackLock('p1', 'primary', null);
      h.locks.requestLock('p1', 'primary', 's:1');
      steps(h.locks, 40);
      expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
    });
  });

  describe('neutral terrain locks (asteroids, scrap / loot pods, wreck pieces)', () => {
    it('locks with no failsafe and never commits a hostile act or refreshes hostility', () => {
      const h = harness();
      h.targets.set('s:40', rock(200));
      expect(h.locks.requestLock('p1', 'primary', 's:40')).toBe(true);
      expect(h.locks.wireFor('p1')![0]!.l[0]!.s).toBe(1); // straight to acquiring
      steps(h.locks, 80);
      expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
      expect(h.commits).toEqual([]);
      expect(h.refreshes).toEqual([]);
    });

    it('testMode instantLock: a terrain lock completes at once with no hostile act', () => {
      const h = harness();
      h.locks.enable('p1', true);
      h.targets.set('s:41', rock(200));
      h.locks.requestLock('p1', 'primary', 's:41');
      steps(h.locks, 1);
      expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
      expect(h.commits).toEqual([]);
    });

    it('testMode instantLock: a requested lock is LOCKED on the wire at once, never one step at LOCKING 0%', () => {
      // Showcase review (wreck-resplit take 5): moving the lock to a new wreck
      // piece flashed a red "LOCKING 0%" ring for the ~0.1 s until the next
      // lock step, though `instantLock` locks complete at once.
      const h = harness();
      h.locks.enable('p1', true);
      h.targets.set('s:43', rock(200));
      h.locks.requestLock('p1', 'primary', 's:43');
      expect(h.locks.wireFor('p1')![0]!.l[0]!.s).toBe(2);
      expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
      expect(h.commits).toEqual([]);
    });

    it('a held lock-line terrain lock builds with no failsafe and no hostile act', () => {
      const h = harness();
      h.targets.set('s:42', { ...rock(0), y: 200 });
      h.locks.trackLock('p1', 'primary', 's:42', AHEAD);
      expect(h.locks.wireFor('p1')![0]!.l[0]!.s).toBe(1);
      steps(h.locks, 80);
      expect(h.locks.hasLocked('p1', 'primary')).toBe(true);
      expect(h.commits).toEqual([]);
      expect(h.refreshes).toEqual([]);
    });
  });

  it('AUTO only picks a target inside the group arc (gunship Aft ignores a ship dead ahead)', () => {
    const h = harness('gunship');
    h.targets.set('s:9', { x: 0, y: 300, vx: 0, vy: 0, angle: 0, ship: false, kindId: null, shieldUp: false, radius: 30, hostile: true });
    h.setAuto('s:9');
    steps(h.locks, 3);
    const wire = h.locks.wireFor('p1')!;
    expect(wire.find((g) => g.id === 'fore')!.l.length).toBe(1);
    expect(wire.find((g) => g.id === 'aft')!.l.length).toBe(0);
    // Behind the ship: Aft takes it, Fore doesn't.
    h.targets.set('s:9', { x: 0, y: -300, vx: 0, vy: 0, angle: 0, ship: false, kindId: null, shieldUp: false, radius: 30, hostile: true });
    h.locks.cancelLock('p1', 'fore');
    steps(h.locks, 3);
    const w2 = h.locks.wireFor('p1')!;
    expect(w2.find((g) => g.id === 'aft')!.l.length).toBe(1);
  });
});

describe('LockSubsystem capital turret split (PR 1d slice 4)', () => {
  it('a 3-lock capital group spreads its turrets across the locked targets', () => {
    const h = harness('destroyer');
    // Three hostiles on the starboard beam, where every main turret bears.
    h.targets.set('s:1', { ...still(1500, true), y: 0 });
    h.targets.set('s:2', { ...still(1500, true), y: 400 });
    h.targets.set('s:3', { ...still(1500, true), y: -400 });
    for (const k of ['s:1', 's:2', 's:3']) expect(h.locks.forceLock('p1', k, 'main')).toBe(1);
    const aims = ['main-1', 'main-2', 'main-3'].map((m) => h.locks.aimKeyFor('p1', m));
    // Same rule as the client (shared pickTurretLock): turret i takes lock i % n.
    expect(aims).toEqual(['s:1', 's:2', 's:3']);
    expect(h.locks.aimKeyFor('p1', 'main-4')).toBe('s:1');
    expect(h.locks.aimKeyFor('p1', 'main-5')).toBe('s:2');
  });

  it('a one-lock group aims every turret at it (unchanged)', () => {
    const h = harness('destroyer');
    h.targets.set('s:1', { ...still(1500, true), y: 0 });
    h.locks.forceLock('p1', 's:1', 'main');
    for (const m of ['main-1', 'main-2', 'main-3', 'main-4', 'main-5']) expect(h.locks.aimKeyFor('p1', m)).toBe('s:1');
  });
});

describe('LockSubsystem hot-path cost (salvage PR 16 review, #14)', () => {
  it('one lock step asks for the ship once per player, not once per group', () => {
    const h = harness('destroyer');
    h.targets.set('s:1', { ...still(1500, true), y: 0 });
    h.locks.forceLock('p1', 's:1');
    h.calls.shipOf = 0;
    h.locks.step();
    expect(h.calls.shipOf).toBe(1);
  });

  it('a plain gun on one salvage lock keeps the one-lock fast path (no per-mount target resolve)', () => {
    const h = harness('destroyer');
    h.targets.set('s:1', { ...rock(1500), y: 0 });
    h.salvage.add('s:1');
    h.locks.forceLock('p1', 's:1', 'main');
    h.calls.resolve = 0;
    for (const m of ['main-1', 'main-2', 'main-3']) expect(h.locks.aimKeyFor('p1', m)).toBe('s:1');
    expect(h.calls.resolve).toBe(0);
  });
});
