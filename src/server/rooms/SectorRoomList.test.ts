/**
 * The one sector room list (cold-sectors plan C1): rooms join and leave it
 * themselves; readers hold live views, so a room re-created after a dispose
 * (the dev reset, later a cold sector warming) replaces the old one in every
 * view taken earlier.
 */
import { describe, it, expect, vi } from 'vitest';
import { SectorRoomList, roomKeysOf } from './SectorRoomList.js';
import { withColdRooms } from './coldSectorRoom.js';

interface Room { id: string }

describe('SectorRoomList', () => {
  it('a view taken at boot sees a room re-created later (the dev reset bug)', () => {
    const list = new SectorRoomList<Room>();
    const old = { id: 'old' };
    list.add('a', old);
    const directors = list.viewOf(new Set(['a']));
    list.remove('a', old);
    expect(directors.get('a')).toBeUndefined();
    const fresh = { id: 'fresh' };
    list.add('a', fresh);
    expect(directors.get('a')).toBe(fresh);
    expect([...directors.values()]).toEqual([fresh]);
  });

  it('a late dispose of the old room never drops the new one', () => {
    const list = new SectorRoomList<Room>();
    const old = { id: 'old' };
    const fresh = { id: 'fresh' };
    list.add('a', old);
    list.add('a', fresh);
    list.remove('a', old);
    expect(list.get('a')).toBe(fresh);
  });

  it('viewOf keeps its own order after a room re-joins at the end of the list', () => {
    const list = new SectorRoomList<Room>();
    const rooms = ['a', 'b', 'c'].map((id) => ({ id }));
    for (const r of rooms) list.add(r.id, r);
    const view = list.viewOf(new Set(['a', 'b', 'c']));
    list.remove('a', rooms[0]!);
    const a2 = { id: 'a2' };
    list.add('a', a2);
    expect([...view.keys()]).toEqual(['a', 'b', 'c']);
    expect(view.size).toBe(3);
  });

  it('a filtered view holds only the keys it admits', () => {
    const list = new SectorRoomList<Room>();
    list.add('open', { id: 'open' });
    list.add('sealed', { id: 'sealed' });
    const view = list.view((k) => k !== 'sealed');
    expect(view.has('sealed')).toBe(false);
    expect(view.get('sealed')).toBeUndefined();
    expect([...view.keys()]).toEqual(['open']);
    expect(view.size).toBe(1);
    const seen: string[] = [];
    view.forEach((_r, k) => seen.push(k));
    expect(seen).toEqual(['open']);
  });

  it('tells listeners when a room joins, until they stop listening', () => {
    const list = new SectorRoomList<Room>();
    const fn = vi.fn();
    const stop = list.onAdd(fn);
    const r = { id: 'r' };
    list.add('a', r);
    expect(fn).toHaveBeenCalledWith('a', r);
    stop();
    list.add('b', { id: 'b' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('roomKeysOf lists every sector a viewOf view stands for, loaded or not (lazy sectors)', () => {
    const list = new SectorRoomList<Room>();
    list.add('b', { id: 'b' });
    const view = list.viewOf(new Set(['a', 'b', 'c']));
    expect([...view.keys()]).toEqual(['b']);
    expect(roomKeysOf(view)).toEqual(['a', 'b', 'c']);
    // A plain map stands for the keys it holds.
    expect(roomKeysOf(new Map([['x', 1]]))).toEqual(['x']);
  });

  it('roomKeysOf on a withColdRooms map: the live side covers, cold stand-ins add theirs', () => {
    const list = new SectorRoomList<Room>();
    const live = list.viewOf(new Set(['a', 'b']));
    const cold = new Map([['b', { id: 'cold-b' }], ['z', { id: 'cold-z' }]]);
    expect(roomKeysOf(withColdRooms(live, cold))).toEqual(['a', 'b', 'z']);
  });
});
