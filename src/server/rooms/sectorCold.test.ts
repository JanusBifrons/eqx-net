/**
 * Cold sectors C8: an empty sleeping sector goes cold (its room is disposed)
 * once nothing needs it, and only then.
 */
import { describe, it, expect, vi } from 'vitest';
import { SectorSleepDriver, type SectorColdOptions } from './SectorSleep.js';
import { SANDBOX_SECTOR_KEY } from './sealedSectors.js';
import { isSectorColdEnabled, roomCanGoCold, sectorColdOptions, type ColdRoom } from './sectorCold.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';

const KEY = GALAXY_SECTORS[0]!.key;

interface FakeRoom extends ColdRoom {
  asleepWanted: boolean;
  disposed: number;
  setSectorAsleep(asleep: boolean): boolean;
  reservedSeats: Record<string, unknown>;
}

function room(clients = 0): FakeRoom {
  const r: FakeRoom = {
    asleepWanted: false,
    disposed: 0,
    clients: { length: clients },
    reservedSeats: {},
    setSectorAsleep: (a) => (r.asleepWanted = a),
    disconnect: async () => { r.disposed++; },
  };
  return r;
}

function driver(rooms: Map<string, FakeRoom>, cold: Partial<SectorColdOptions<FakeRoom>> = {}) {
  const sent: string[] = [];
  const opts: SectorColdOptions<FakeRoom> = {
    afterMs: 0,
    canGoCold: () => true,
    goCold: (k) => { sent.push(k); },
    ...cold,
  };
  return { d: new SectorSleepDriver(rooms, undefined, opts), sent };
}

describe('cold sectors C8: the sleep driver turns a sector cold', () => {
  it('an asleep room goes cold at once with afterMs 0, and only once', () => {
    const rooms = new Map([[KEY, room()]]);
    const { d, sent } = driver(rooms);
    d.apply(() => false, 1000);
    expect(sent).toEqual([KEY]);
    d.apply(() => false, 2000); // still listed while its dispose lands
    expect(sent).toEqual([KEY]);
  });

  it('an awake room never goes cold', () => {
    const { d, sent } = driver(new Map([[KEY, room()]]));
    d.apply(() => true, 1000);
    expect(sent).toEqual([]);
  });

  it('waits afterMs of game time asleep; a wake restarts the wait', () => {
    const { d, sent } = driver(new Map([[KEY, room()]]), { afterMs: 500 });
    d.apply(() => false, 1000);
    d.apply(() => false, 1400);
    expect(sent).toEqual([]);
    d.apply(() => true, 1450);
    d.apply(() => false, 1500);
    d.apply(() => false, 1900);
    expect(sent).toEqual([]);
    d.apply(() => false, 2000);
    expect(sent).toEqual([KEY]);
  });

  it('a refused room stays and is asked again next tick', () => {
    let ok = false;
    const { d, sent } = driver(new Map([[KEY, room()]]), { canGoCold: () => ok });
    d.apply(() => false, 1000);
    expect(sent).toEqual([]);
    ok = true;
    d.apply(() => false, 1100);
    expect(sent).toEqual([KEY]);
  });

  it('a rebuilt room under the same key can go cold again', () => {
    const rooms = new Map([[KEY, room()]]);
    const { d, sent } = driver(rooms);
    d.apply(() => false, 1000);
    rooms.set(KEY, room());
    d.apply(() => false, 2000);
    expect(sent).toEqual([KEY, KEY]);
  });
});

describe('cold sectors C8: what keeps a sector warm', () => {
  it('an empty galaxy room with nothing heading there may go cold', () => {
    expect(roomCanGoCold(KEY, room())).toBe(true);
  });

  it('a connected client, a reserved seat, a sealed or unknown key keep it', () => {
    expect(roomCanGoCold(KEY, room(1))).toBe(false);
    const r = room();
    r.reservedSeats['s1'] = {};
    expect(roomCanGoCold(KEY, r)).toBe(false);
    expect(roomCanGoCold(SANDBOX_SECTOR_KEY, room())).toBe(false);
    expect(roomCanGoCold('test-room-x', room())).toBe(false);
  });

  it('ships never keep it: a logged-off hull parks with the AI ships (lazy sectors S4)', () => {
    // The room is asked about clients only; the hull's park and save are
    // locked in coldPlayerHulls.test.ts.
    expect(roomCanGoCold(KEY, room(0))).toBe(true);
  });

  it('a running deal there never keeps it: only a player does (owner, 2026-11-29)', () => {
    // The deal runs to the end on the stand-in (C10b, coldTradeDeal.test.ts).
    expect(roomCanGoCold(KEY, room())).toBe(true);
  });

  it('going cold disposes the room and tells the log', async () => {
    const onCold = vi.fn();
    const r = room();
    sectorColdOptions<FakeRoom>({ onCold }).goCold(KEY, r);
    await Promise.resolve();
    expect(r.disposed).toBe(1);
    expect(onCold).toHaveBeenCalledWith(KEY);
  });

  it('EQX_SECTOR_COLD=0 turns it off; default on', () => {
    expect(isSectorColdEnabled({})).toBe(true);
    expect(isSectorColdEnabled({ EQX_SECTOR_COLD: '0' })).toBe(false);
    expect(isSectorColdEnabled({ EQX_SECTOR_COLD: 'false' })).toBe(false);
  });
});
