/**
 * Cold sectors C9: trade's copy of the room map follows the sector room list,
 * so a sector that goes cold frees its room (it held every cold room alive).
 */
import { describe, it, expect } from 'vitest';
import { SectorRoomList } from '../rooms/SectorRoomList.js';
import { followSectorRooms } from './tradeRoomFollow.js';
import type { TradeRoom } from './TradeDirector.js';

function fakeTrade() {
  const rooms = new Map<string, TradeRoom>();
  return {
    rooms,
    registerRoom: (k: string, r: TradeRoom) => { rooms.set(k, r); },
    unregisterRoom: (k: string, r: TradeRoom) => { if (rooms.get(k) === r) rooms.delete(k); },
  };
}

const room = () => ({}) as unknown as TradeRoom;

describe('cold sectors C9: trade follows the sector room list', () => {
  it('a room that leaves (goes cold) leaves trade too', () => {
    const list = new SectorRoomList<TradeRoom>();
    const trade = fakeTrade();
    const galaxy = new Map<string, TradeRoom>();
    followSectorRooms(list, () => trade, (k) => galaxy.get(k));
    const a = room();
    galaxy.set('a', a);
    list.add('a', a);
    expect(trade.rooms.get('a')).toBe(a);
    list.remove('a', a);
    expect(trade.rooms.has('a')).toBe(false);
  });

  it('a rebuilt room replaces the old one; a late dispose of the old one keeps it', () => {
    const list = new SectorRoomList<TradeRoom>();
    const trade = fakeTrade();
    const galaxy = new Map<string, TradeRoom>();
    followSectorRooms(list, () => trade, (k) => galaxy.get(k));
    const a1 = room(); const a2 = room();
    galaxy.set('a', a1); list.add('a', a1);
    galaxy.set('a', a2); list.add('a', a2);
    list.remove('a', a1);
    expect(trade.rooms.get('a')).toBe(a2);
  });

  it('a non-galaxy room never joins trade; no trade director is fine', () => {
    const list = new SectorRoomList<TradeRoom>();
    const trade = fakeTrade();
    followSectorRooms(list, () => trade, () => undefined);
    list.add('test-x', room());
    expect(trade.rooms.size).toBe(0);
    const bare = new SectorRoomList<TradeRoom>();
    followSectorRooms(bare, () => null, () => room());
    expect(() => { const r = room(); bare.add('a', r); bare.remove('a', r); }).not.toThrow();
  });
});
