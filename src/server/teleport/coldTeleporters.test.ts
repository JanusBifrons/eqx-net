/**
 * Cold sectors C7: a teleporter in a cold sector keeps its place in the
 * owner's list and its pairs; using one builds the sector.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const built: string[] = [];
vi.mock('../rooms/sectorWarmup.js', () => ({
  liveRoomListing: async (roomName: string) => {
    built.push(roomName);
    const key = roomName.replace(/^galaxy-/, '');
    const { getSectorRooms } = await import('../rooms/sectorRooms.js');
    getSectorRooms().add(key, { teleportRoom: fakeRoom(key, [pad('far-1', 'alice')]) });
    return { roomId: 'r', name: roomName };
  },
}));

import { TeleportBroker } from './TeleportBroker.js';
import { getSectorRooms } from '../rooms/sectorRooms.js';
import { SectorRoomList } from '../rooms/SectorRoomList.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import type { TeleportRoom } from './teleportRoom.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';

const FAR = GALAXY_SECTORS[1]!.key;

function pad(uid: string, owner: string, isConstructed = true): StructureRecord {
  return { id: `s-${uid}`, uid, owner, kind: 'teleporter', isConstructed, x: 0, y: 0 } as unknown as StructureRecord;
}

function fakeRoom(sectorKey: string, recs: StructureRecord[]): TeleportRoom {
  return {
    sectorKey,
    teleporterByUid: (uid: string) => recs.find((r) => r.uid === uid) ?? null,
    ownTeleporters: (owner: string) => recs.filter((r) => r.owner === owner && r.isConstructed),
    structures: () => recs,
  } as unknown as TeleportRoom;
}

describe('cold sectors C7: teleporters in a cold sector', () => {
  beforeEach(() => { getSectorRooms().clear(); built.length = 0; });

  it('a room that leaves keeps its built teleporters in the owner list', () => {
    const broker = new TeleportBroker();
    const room = { teleportRoom: fakeRoom(FAR, [pad('far-1', 'alice'), pad('far-2', 'alice', false), pad('far-3', 'bob')]) };
    getSectorRooms().add(FAR, room);
    getSectorRooms().remove(FAR, room);
    expect(broker.room(FAR)).toBeNull();
    expect(broker.ownTeleporters('alice')).toEqual([{ sectorKey: FAR, uid: 'far-1', kind: 'teleporter' }]);
    expect(broker.coldTeleporter(FAR, 'far-3')?.owner).toBe('bob');
  });

  it('pairing with a cold teleporter builds its sector once, then finds it', async () => {
    const broker = new TeleportBroker();
    const room = { teleportRoom: fakeRoom(FAR, [pad('far-1', 'alice')]) };
    getSectorRooms().add(FAR, room);
    getSectorRooms().remove(FAR, room);
    const f = await broker.findOrWarm(FAR, 'far-1');
    expect(built).toEqual([`galaxy-${FAR}`]);
    expect(f?.rec.uid).toBe('far-1');
    // Back live: the cold record is gone, the list reads the room.
    expect(broker.coldTeleporter(FAR, 'far-1')).toBeNull();
    expect(broker.ownTeleporters('alice')).toEqual([{ sectorKey: FAR, uid: 'far-1', kind: 'teleporter' }]);
  });

  it('an unknown teleporter or a non-galaxy key never builds a room', async () => {
    const broker = new TeleportBroker();
    expect(await broker.findOrWarm(FAR, 'nope')).toBeNull();
    broker.warm('test-room-x');
    await Promise.resolve();
    expect(built).toEqual([]);
  });

  it('warm builds a cold galaxy sector, and never a live one', async () => {
    const broker = new TeleportBroker();
    broker.warm(FAR);
    await vi.waitFor(() => expect(broker.room(FAR)).not.toBeNull());
    expect(built).toEqual([`galaxy-${FAR}`]);
    broker.warm(FAR);
    await Promise.resolve();
    expect(built).toHaveLength(1);
  });
});

describe('cold sectors C7: the room list tells readers who left', () => {
  it('onRemove fires on a real leave only, never for a late dispose', () => {
    const list = new SectorRoomList<string>();
    const left: string[] = [];
    list.onRemove((k, r) => left.push(`${k}:${r}`));
    list.add('a', 'old');
    list.add('a', 'new');
    list.remove('a', 'old');
    expect(left).toEqual([]);
    list.remove('a', 'new');
    expect(left).toEqual(['a:new']);
  });
});
