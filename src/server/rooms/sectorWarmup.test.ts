/**
 * Cold sectors C7: a warp into a cold sector builds its room once, and two
 * arrivals at the same moment share that one build.
 */
import { describe, it, expect } from 'vitest';
import { liveRoomListing, type RoomListing, type WarmupMatchMaker } from './sectorWarmup.js';

function fakeMatchMaker() {
  const live = new Map<string, RoomListing>();
  let builds = 0;
  let release: () => void = () => {};
  const mm: WarmupMatchMaker = {
    query: async ({ name }) => (live.has(name) ? [live.get(name)!] : []),
    createRoom: (name) => {
      builds++;
      return new Promise((res) => {
        release = () => {
          const listing = { roomId: `r${builds}`, name } as unknown as RoomListing;
          live.set(name, listing);
          res(listing);
        };
      });
    },
  };
  return { mm, live, builds: () => builds, release: () => release() };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('cold sectors C7: reaching a sector room', () => {
  it('a live room is used as it is (no build)', async () => {
    const f = fakeMatchMaker();
    f.live.set('galaxy-a', { roomId: 'live', name: 'galaxy-a' } as unknown as RoomListing);
    expect((await liveRoomListing('galaxy-a', f.mm)).roomId).toBe('live');
    expect(f.builds()).toBe(0);
  });

  it('a cold sector is built once, even for two arrivals at once', async () => {
    const f = fakeMatchMaker();
    const first = liveRoomListing('galaxy-cold', f.mm);
    const second = liveRoomListing('galaxy-cold', f.mm);
    await flush();
    const third = liveRoomListing('galaxy-cold', f.mm);
    f.release();
    const ids = (await Promise.all([first, second, third])).map((l) => l.roomId);
    expect(ids).toEqual(['r1', 'r1', 'r1']);
    expect(f.builds()).toBe(1);
    // Built: the next warp finds it live.
    expect((await liveRoomListing('galaxy-cold', f.mm)).roomId).toBe('r1');
    expect(f.builds()).toBe(1);
  });

  it('a failed build is not remembered: the next warp tries again', async () => {
    let calls = 0;
    const mm: WarmupMatchMaker = {
      query: async () => [],
      createRoom: async (name) => {
        calls++;
        if (calls === 1) throw new Error('boom');
        return { roomId: 'ok', name } as unknown as RoomListing;
      },
    };
    await expect(liveRoomListing('galaxy-f', mm)).rejects.toThrow('boom');
    expect((await liveRoomListing('galaxy-f', mm)).roomId).toBe('ok');
  });
});
