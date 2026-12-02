import { describe, it, expect } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { summariseOwnLock, summariseThreats, threatTotalText } from './LockStatusBand';

function mirror(over: Partial<RenderMirror>): RenderMirror {
  return {
    ships: new Map(),
    swarm: new Map([
      [4, { kind: 1, shipKind: 'fighter', x: 0, y: 0 }],
      [5, { kind: 1, shipKind: 'fighter', x: 0, y: 0 }],
      [6, { kind: 1, shipKind: 'heavy', x: 0, y: 0 }],
    ]),
    ...over,
  } as unknown as RenderMirror;
}

describe('summariseThreats', () => {
  it('null when nobody is locking you', () => {
    expect(summariseThreats(mirror({ localLockedBy: [] }))).toBeNull();
  });
  it('mixed kinds read as a count of ships, not a kind', () => {
    const t = summariseThreats(mirror({ localLockedBy: [{ t: 's:4', s: 2, p: 100 }, { t: 's:6', s: 2, p: 100 }, { t: 's:5', s: 2, p: 100 }] }))!;
    expect(t.lockedName).toBe('3 ships');
  });
  it('counts locked vs acquiring, names by ship kind, picks the furthest-along lock', () => {
    const t = summariseThreats(mirror({
      localLockedBy: [{ t: 's:4', s: 2, p: 100 }, { t: 's:5', s: 2, p: 100 }, { t: 's:6', s: 1, p: 60 }],
    }))!;
    expect(t.locked).toBe(2);
    expect(t.lockedName).toMatch(/fighter/i); // one kind ⇒ its name (the view adds ×2)
    expect(t.acquiring).toBe(1);
    expect(t.acquiringPct).toBe(60);
    expect(t.lockedName).not.toMatch(/s:\d/); // never an id
  });
});

// Owner 2026-11-14: the server sends rows only for the nearest lockers
// (completed first) plus `lockedByN`, the TOTAL; the banner shows the total.
describe('summariseThreats — capped rows + total', () => {
  const locked8 = [4, 5, 4, 5, 4, 5, 4, 5].map((e) => ({ t: `s:${e}`, s: 2 as const, p: 100 }));
  it('every row locked and more completed locks off the list: the exact locked count', () => {
    const t = summariseThreats(mirror({ localLockedBy: locked8, localLockedByTotal: 20, localLockedByLocked: 14 }))!;
    expect(t.total).toBe(20);
    expect(t.locked).toBe(14);
    expect(t.lockedName).toBe('14 ships');
    expect(t.acquiring).toBe(6);
    expect(threatTotalText(t)).toBe('20 ON YOU');
  });
  it('every row locked, no locked count on the wire: the rows are every completed lock', () => {
    const t = summariseThreats(mirror({ localLockedBy: locked8, localLockedByTotal: 20 }))!;
    expect(t.locked).toBe(8);
    expect(t.lockedName).toMatch(/fighter/i); // one kind on the rows ⇒ its name (the view adds ×8)
    expect(t.acquiring).toBe(12);
  });
  it('an acquiring row means every completed lock is listed: the rest of the total is acquiring', () => {
    const rows = [...locked8.slice(0, 3), ...[4, 5, 4, 5, 4].map((e) => ({ t: `s:${e}`, s: 1 as const, p: 30 }))];
    const t = summariseThreats(mirror({ localLockedBy: rows, localLockedByTotal: 20 }))!;
    expect(t.locked).toBe(3);
    expect(t.lockedName).toMatch(/3 ships|fighter/i);
    expect(t.acquiring).toBe(17);
    expect(threatTotalText(t)).toBe('20 ON YOU');
  });
  it('no total on the wire: the rows are everyone, no total chip', () => {
    const t = summariseThreats(mirror({ localLockedBy: locked8.slice(0, 2) }))!;
    expect(t.total).toBe(2);
    expect(threatTotalText(t)).toBeNull();
  });
});

describe('summariseOwnLock', () => {
  it('reports the most advanced lock still building, with its group name', () => {
    const o = summariseOwnLock(mirror({
      localGroups: [
        { id: 'fore', m: 0, l: [{ t: 's:4', s: 2, p: 100 }] },
        { id: 'aft', m: 0, l: [{ t: 's:6', s: 1, p: 40 }] },
      ],
    }), ['Fore', 'Aft'])!;
    expect(o.group).toBe('Aft');
    expect(o.groupIndex).toBe(1);
    expect(o.pct).toBe(40);
    expect(o.failsafe).toBe(false);
  });
  it('agrees with the in-world tag: a building lock beats a draining one (fight-clip review 2026-11-13)', () => {
    const o = summariseOwnLock(mirror({
      localGroups: [
        { id: 'fore', m: 0, l: [{ t: 's:4', s: 1, p: 70, r: 1 }] },
        { id: 'aft', m: 0, l: [{ t: 's:4', s: 1, p: 20 }] },
      ],
    }), ['Fore', 'Aft'])!;
    expect(o.group).toBe('Aft');
    expect(o.losing).toBe(false);
    expect(o.pct).toBe(20);
  });
  it('null when every lock is complete', () => {
    expect(summariseOwnLock(mirror({ localGroups: [{ id: 'fore', m: 0, l: [{ t: 's:4', s: 2, p: 100 }] }] }), ['Fore'])).toBeNull();
  });
});

// Phone film: a Mining Skiff's tractors on a rock piece read "TRACTORS →
// Fighter". A wreck / scrap piece's shipKind byte is its parent (or junk for
// a rock cut), never what the piece is: name it by its swarm kind.
describe('own lock names a non-ship swarm target by what it is', () => {
  const target = (id: number) => summariseOwnLock(mirror({
    swarm: new Map([
      [9, { kind: 4, shipKind: 'fighter', wreckId: 1, x: 0, y: 0 }],
      [10, { kind: 4, shipKind: 'fighter', wreckId: 2, x: 0, y: 0 }],
      [11, { kind: 3, shipKind: 'fighter', x: 0, y: 0 }],
    ]) as unknown as RenderMirror['swarm'],
    wrecks: new Map([[1, { parentKind: 'asteroid' }], [2, { parentKind: 'fighter' }]]) as unknown as RenderMirror['wrecks'],
    localGroups: [{ id: 'tractor', m: 0, l: [{ t: `s:${id}`, s: 1, p: 35 }] }],
  }), ['Tractors'])!.target;
  it('a rock piece reads "Rock", not its junk ship kind', () => {
    expect(target(9)).toBe('Rock');
  });
  it('a ship wreck piece reads "Wreck"', () => {
    expect(target(10)).toBe('Wreck');
  });
  it('a scrap piece reads "Scrap"', () => {
    expect(target(11)).toBe('Scrap');
  });
});

// Frame review 2026-11-10: "Gunship LOCKING ON YOU 100%" while still acquiring.
describe('acquiring readouts never show 100 % before LOCKED', () => {
  it('threat banner caps a 100 % acquiring lock at 99', () => {
    const t = summariseThreats(mirror({ localLockedBy: [{ t: 's:4', s: 1, p: 100 }] }))!;
    expect(t.acquiringPct).toBe(99);
  });
  it('own lock caps a 100 % acquiring lock at 99', () => {
    const o = summariseOwnLock(mirror({ localGroups: [{ id: 'fore', m: 0, l: [{ t: 's:4', s: 1, p: 100 }] }] }), ['Fore'])!;
    expect(o.pct).toBe(99);
  });
});

// Sensors S4: a completed lock by a ship your side can't see has no row, only a bearing.
describe('summariseThreats — unseen lockers (sensors S4)', () => {
  it('a bearing alone reads LOCKED by "Unknown"', () => {
    const t = summariseThreats(mirror({ localLockedByBearings: [16] }))!;
    expect(t).toMatchObject({ total: 1, rows: 1, locked: 1, acquiring: 0, lockedName: 'Unknown' });
  });
  it('a named locker plus an unseen one counts both as locked ships', () => {
    const t = summariseThreats(mirror({ localLockedBy: [{ t: 's:4', s: 2, p: 100 }], localLockedByTotal: 1, localLockedByLocked: 1, localLockedByBearings: [3] }))!;
    expect(t).toMatchObject({ total: 2, locked: 2, acquiring: 0, lockedName: '2 ships' });
    expect(threatTotalText(t)).toBeNull();
  });
});
