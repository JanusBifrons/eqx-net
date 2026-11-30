/**
 * Cold-sectors C1b: a director's bus subscriptions follow the room the sector
 * room list holds, so a dev reset that re-creates a sector leaves the
 * directors listening to the NEW room's bus, not the disposed one's.
 */
import { describe, it, expect, vi } from 'vitest';
import { Bus } from '../../core/events/Bus.js';
import { RoomBusSubs } from './RoomBusSubs.js';
import { SectorRoomList } from './SectorRoomList.js';
import { EventDirector } from '../livingworld/EventDirector.js';
import type { LivingWorldRoom } from '../livingworld/LivingWorldRoom.js';

const room = (): { bus: Bus; eventBus(): Bus } => {
  const bus = new Bus();
  return { bus, eventBus: () => bus };
};

function counter(): { subs: RoomBusSubs; heard: string[] } {
  const heard: string[] = [];
  const subs = new RoomBusSubs((bus) => {
    const fn = (e: { entityId: string }): void => { heard.push(e.entityId); };
    bus.on('ENTITY_DESTROYED', fn);
    return () => { bus.off('ENTITY_DESTROYED', fn); };
  });
  return { subs, heard };
}

describe('RoomBusSubs', () => {
  it('moves onto a re-created room and stops hearing the old one', () => {
    const { subs, heard } = counter();
    const old = room();
    subs.start(new Map([['a', old]]));
    const fresh = room();
    subs.add('a', fresh);
    old.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: 'old' });
    fresh.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: 'fresh' });
    expect(heard).toEqual(['fresh']);
    expect(subs.size).toBe(1);
  });

  it('subscribes a bus once, however often it is added', () => {
    const { subs, heard } = counter();
    const r = room();
    subs.start(new Map([['a', r]]));
    subs.add('a', r);
    r.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: 'x' });
    expect(heard).toEqual(['x']);
  });

  it('adds nothing before start or after stop', () => {
    const { subs, heard } = counter();
    const r = room();
    subs.add('a', r);
    expect(subs.size).toBe(0);
    subs.start(new Map());
    subs.add('a', r);
    subs.stop();
    subs.add('a', r);
    r.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: 'x' });
    expect(heard).toEqual([]);
    expect(subs.size).toBe(0);
  });

  it('remove with a stale room keeps the newer subscription', () => {
    const { subs, heard } = counter();
    const old = room();
    const fresh = room();
    subs.start(new Map([['a', old]]));
    subs.add('a', fresh);
    subs.remove('a', old);
    fresh.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: 'fresh' });
    expect(heard).toEqual(['fresh']);
  });

  it('a dev reset leaves a director on the re-created room', () => {
    const list = new SectorRoomList<ReturnType<typeof room>>();
    const old = room();
    list.add('alpha', old);
    const director = new EventDirector(list.viewOf(new Set(['alpha'])) as unknown as ReadonlyMap<string, LivingWorldRoom>);
    const stop = list.onAdd((key) => director.roomChanged(key));
    director.start();
    const oldOff = vi.spyOn(old.bus, 'off');
    // The dev reset: dispose, then re-create under the same key.
    list.remove('alpha', old);
    const fresh = room();
    const freshOn = vi.spyOn(fresh.bus, 'on');
    list.add('alpha', fresh);
    expect(oldOff).toHaveBeenCalledWith('ENTITY_DESTROYED', expect.any(Function));
    expect(oldOff).toHaveBeenCalledWith('BOT_DESPAWNED', expect.any(Function));
    expect(freshOn).toHaveBeenCalledWith('ENTITY_DESTROYED', expect.any(Function));
    expect(freshOn).toHaveBeenCalledWith('BOT_DESPAWNED', expect.any(Function));
    director.stop();
    stop();
  });

  it('a room that leaves the list drops its subscription (cold sector)', () => {
    const list = new SectorRoomList<ReturnType<typeof room>>();
    const old = room();
    list.add('alpha', old);
    const director = new EventDirector(list.viewOf(new Set(['alpha'])) as unknown as ReadonlyMap<string, LivingWorldRoom>);
    const stop = list.onRemove((key) => director.roomChanged(key));
    director.start();
    const oldOff = vi.spyOn(old.bus, 'off');
    list.remove('alpha', old);
    // The listener closures held the disposed room alive (found measuring C9).
    expect(oldOff).toHaveBeenCalledWith('ENTITY_DESTROYED', expect.any(Function));
    expect(oldOff).toHaveBeenCalledWith('BOT_DESPAWNED', expect.any(Function));
    director.stop();
    stop();
  });
});
