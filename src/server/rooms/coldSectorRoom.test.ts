/**
 * Cold sectors C10a — a convoy trades with an unloaded sector through its
 * stand-in exactly as it would with the live room: the same trade function
 * over the saved hold rows, the hauler a parked record, an overflow a pod row.
 */
import { describe, expect, it } from 'vitest';
import { ColdSectorRoom, withColdRooms } from './coldSectorRoom.js';
import { parkedBot, takeParkedBots } from './coldBotPark.js';
import { SectorRoomList } from './SectorRoomList.js';
import { StorageService } from '../cargo/StorageService.js';
import { structureUid } from '../cargo/storageHolds.js';
import { HoldStore } from '../cargo/HoldStore.js';
import { StructureRegistry, type StructureRecord } from '../structures/StructureRegistry.js';
import { structureKindToIndex, type StructureKindId } from '../../shared-types/structureKinds.js';
import type { IPersistenceSink } from '../../core/contracts/IPersistenceSink.js';
import { ColdSectorSummary } from '../livingworld/director/coldSectorSummary.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import type { ListedSectorRoom } from './sectorRooms.js';
import { npcBaseTrade } from '../economy/npcBaseTrade.js';

const KEY = GALAXY_SECTORS[3]!.key;
const OWNER = 'npc:traders:b1';

function rec(id: string, kind: StructureKindId, x: number, y: number): StructureRecord {
  return {
    id, owner: OWNER, kind, subtypeIndex: structureKindToIndex(kind), x, y, radius: 20,
    isConstructed: true, constructionProgress: 0, constructionCost: 0, isDeconstructing: false,
    minerals: 0, storedPower: 0, level: 1, uid: structureUid(KEY, OWNER, kind, x, y),
  };
}

const SINK: IPersistenceSink = {
  enqueueCritical: () => {}, enqueueVolatile: () => {},
  enqueueCriticalAwaitable: () => Promise.resolve({}), shutdown: () => Promise.resolve({ drained: 0 }),
};

/** A live base: a Capital and two bays in one network, stock saved to rows. */
function liveBase() {
  const holdStore = new HoldStore({ persistence: () => SINK });
  const registry = new StructureRegistry();
  const ids = ['c', 'b1', 'b2'];
  const svc = new StorageService({ holdStore, registry, sectorKey: () => KEY, componentOf: () => ids });
  const cap = rec('c', 'capital', 0, 0);
  const bay1 = rec('b1', 'cargo_bay', 100, 0);
  const bay2 = rec('b2', 'cargo_bay', 200, 0);
  for (const r of [cap, bay1, bay2]) registry.add(r);
  cap.minerals = 300;
  bay1.hold = { goods: { alloy: 40 }, blueprints: [] };
  bay2.hold = { goods: { alloy: 25, core: 5 }, blueprints: [] };
  svc.flushDirty();
  return { holdStore, registry, svc, cap, bay1, bay2 };
}

function rows(h: HoldStore, uids: string[]) {
  return uids.map((u) => h.get(u)?.hold.goods ?? null);
}

describe('cold sectors C10a: ColdSectorRoom', () => {
  it('a take moves exactly what the live room would, and saves the same rows', () => {
    const live = liveBase();
    const cold = liveBase();
    const record = cold.svc.coldTrade();
    const room = new ColdSectorRoom(KEY, record, cold.holdStore);
    const uids = [live.cap.uid!, live.bay1.uid!, live.bay2.uid!];
    const spec = { take: { want: { goods: { alloy: 50, minerals: 100 }, blueprints: [] }, intoUid: 'hauler-convoy-1' } };

    expect(room.tradeSnapshot(OWNER, cold.cap.uid!)).toEqual(live.svc.tradeSnapshot(OWNER, live.cap.uid!));
    const a = live.svc.tradeTransfer(OWNER, live.cap.uid!, spec);
    const b = room.tradeTransfer(OWNER, cold.cap.uid!, spec);
    expect(b).toEqual(a);
    expect(rows(cold.holdStore, uids)).toEqual(rows(live.holdStore, uids));
    expect(cold.holdStore.get('hauler-convoy-1')!.hold).toEqual(live.holdStore.get('hauler-convoy-1')!.hold);
  });

  it('no goods are made or lost: what leaves the base is what the hauler holds', () => {
    const t = liveBase();
    const room = new ColdSectorRoom(KEY, t.svc.coldTrade(), t.holdStore);
    const before = room.tradeSnapshot(OWNER, t.cap.uid!)!.goods;
    const res = room.tradeTransfer(OWNER, t.cap.uid!, { take: { want: { goods: { alloy: 1000 }, blueprints: [] }, intoUid: 'h1' } })!;
    const after = room.tradeSnapshot(OWNER, t.cap.uid!)!.goods;
    expect(res.taken.goods.alloy).toBe(65);
    expect((after.alloy ?? 0) + res.taken.goods.alloy!).toBe(before.alloy);
    expect(t.holdStore.get('h1')!.hold.goods.alloy).toBe(65);
  });

  it('a wrong owner or unknown network trades nothing', () => {
    const t = liveBase();
    const room = new ColdSectorRoom(KEY, t.svc.coldTrade(), t.holdStore);
    expect(room.tradeSnapshot('npc:robots:x', t.cap.uid!)).toBeNull();
    expect(room.tradeTransfer(OWNER, 'nope', {})).toBeNull();
  });

  it('an overflow drop becomes a pod row in the sector', () => {
    const t = liveBase();
    const room = new ColdSectorRoom(KEY, t.svc.coldTrade(), t.holdStore, () => 1000);
    room.tradeDropAt({ goods: { alloy: 7 }, blueprints: [] }, 12, 34);
    const pods = t.holdStore.inSector(KEY, 'pod');
    expect(pods).toHaveLength(1);
    expect(pods[0]).toMatchObject({ sectorKey: KEY, x: 12, y: 34, ownerId: null, hold: { goods: { alloy: 7 } } });
    expect(pods[0]!.expiresAt).toBeGreaterThan(1000);
  });

  it('a hauler spawned in the cold sector is parked, keeps its pose, and leaves on despawn', () => {
    const t = liveBase();
    const room = new ColdSectorRoom(KEY, t.svc.coldTrade(), t.holdStore);
    expect(room.spawnLivingWorldBot({ botId: 'hauler-convoy-9', kind: 'hauler', x: 5, y: 6 })).toBe(true);
    expect(room.getBotPose('hauler-convoy-9')).toEqual({ x: 5, y: 6, angle: 0 });
    expect(parkedBot(KEY, 'hauler-convoy-9')?.carry.kind).toBe('hauler');
    expect(room.despawnLivingWorldBot('hauler-convoy-9')).toMatchObject({ kind: 'hauler', x: 5, y: 6 });
    expect(room.getBotPose('hauler-convoy-9')).toBeNull();
    takeParkedBots(KEY);
  });
});

describe('cold sectors C10a-3: convoy planning sees a cold base', () => {
  it('the stand-in plans with the same base view as the live room, stock from the rows', () => {
    const t = liveBase();
    const room = new ColdSectorRoom(KEY, t.svc.coldTrade(), t.holdStore);
    const live = npcBaseTrade(t.registry, t.svc);
    expect(live).toHaveLength(1);
    expect(room.npcBaseTrade()).toEqual(live);
    room.tradeTransfer(OWNER, t.cap.uid!, { take: { want: { goods: { alloy: 10 }, blueprints: [] }, intoUid: 'h2' } });
    expect(room.npcBaseTrade()[0]!.view.stock.alloy).toBe(55);
  });

  it('a summary stand-in is in the merged map the convoy director plans over', () => {
    const t = liveBase();
    const cold = new Map([[KEY, new ColdSectorRoom(KEY, t.svc.coldTrade(), t.holdStore)]]);
    const keys: string[] = [];
    for (const [k, r] of withColdRooms(new Map<string, ColdSectorRoom>(), cold)) if (r.npcBaseTrade().length > 0) keys.push(k);
    expect(keys).toEqual([KEY]);
  });
});

describe('cold sectors C10a: the summary keeps a stand-in until a rebuild starts', () => {
  it('made at unload, retired when the build starts, gone while the room is back', () => {
    const t = liveBase();
    const list = new SectorRoomList<ListedSectorRoom>();
    let starting: ((key: string) => void) | null = null;
    const summary = new ColdSectorSummary(list, (fn) => { starting = fn; });
    summary.tradeWith(() => t.holdStore, () => {});
    const changes: string[] = [];
    summary.onColdRoom((k) => changes.push(k));
    const room = { teleportRoom: { structures: () => [] }, coldTrade: () => t.svc.coldTrade() } as unknown as ListedSectorRoom;
    list.add(KEY, room);
    list.remove(KEY, room);
    expect(summary.room(KEY)).toBeInstanceOf(ColdSectorRoom);
    starting!(KEY);
    expect(summary.room(KEY)).toBeUndefined();
    expect(changes).toEqual([KEY, KEY]);
  });

  it('withColdRooms reads the live room first, then the stand-in', () => {
    const live = new Map([['a', 1]]);
    const cold = new Map([['a', 9], ['b', 2]]);
    const m = withColdRooms(live, cold);
    expect(m.get('a')).toBe(1);
    expect(m.get('b')).toBe(2);
    expect(m.size).toBe(2);
    expect([...m.keys()]).toEqual(['a', 'b']);
    cold.set('c', 3);
    expect(m.has('c')).toBe(true);
  });
});
