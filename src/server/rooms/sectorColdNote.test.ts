/**
 * Lazy sectors S2 — every sector save carries the sector's unloaded note, and
 * a sector known only from its save (never loaded this run) is on the map,
 * keeps its teleporters and trades through a stand-in, exactly as if its room
 * had just left the list.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { Logger } from 'pino';
import { coldNoteOf, coldTradeOfNote, readColdNote, parseColdNote } from './sectorColdNote.js';
import { SectorPersistence, type PersistableStructure } from './SectorPersistence.js';
import { CURRENT_SCHEMA_VERSION, type SectorSnapshotPayload } from './SectorSnapshot.js';
import { STRUCTURE_KIND_CATALOGUE_VERSION } from '../../shared-types/structureKinds.js';
import { SectorRoomList } from './SectorRoomList.js';
import { getSectorRooms, type ListedSectorRoom } from './sectorRooms.js';
import { ColdSectorSummary } from '../livingworld/director/coldSectorSummary.js';
import { TeleportBroker } from '../teleport/TeleportBroker.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import type { ColdTradeRecord } from '../cargo/tradeNetwork.js';
import type { HoldStore } from '../cargo/HoldStore.js';
import type { TeleportRoom } from '../teleport/teleportRoom.js';

const KEY = GALAXY_SECTORS[2]!.key;

function rec(uid: string, owner: string, kind: string, over: Partial<StructureRecord> = {}): StructureRecord {
  return { id: `s-${uid}`, uid, owner, kind, isConstructed: true, x: 10, y: 20, ...over } as unknown as StructureRecord;
}

const STRUCTS = [
  rec('st-1', 'alice', 'storage', { hold: { goods: { ore: 5 }, blueprints: [] } }),
  rec('tp-1', 'alice', 'teleporter', { padHold: { goods: { ore: 1 }, blueprints: [] } }),
  rec('tp-2', 'bob', 'teleporter_large', { isConstructed: false }),
  rec('c-1', 'npc:pirates:b1', 'connector'),
];
const TRADE: ColdTradeRecord = {
  structures: [{ ...STRUCTS[0]! }, { ...STRUCTS[1]! }],
  nets: new Map([['st-1', ['st-1']], ['tp-1', ['st-1']]]),
};

/** A saved row as the DB hands it back. */
function row(over: Partial<SectorSnapshotPayload> = {}): { snapshot: string } {
  const payload = {
    schemaVersion: CURRENT_SCHEMA_VERSION, structureCatalogueVersion: STRUCTURE_KIND_CATALOGUE_VERSION,
    sectorKey: KEY, savedAtMs: 0, swarm: [], coldNote: coldNoteOf(STRUCTS, TRADE), ...over,
  };
  return { snapshot: JSON.stringify(payload) };
}

describe('lazy sectors S2: the unloaded note', () => {
  it('counts structures per owner, lists teleporters and leaves holds out', () => {
    const note = coldNoteOf(STRUCTS, TRADE);
    expect(new Map(note.owners)).toEqual(new Map([['alice', 2], ['bob', 1], ['npc:pirates:b1', 1]]));
    expect(note.teleporters).toEqual([
      { uid: 'tp-1', kind: 'teleporter', owner: 'alice', isConstructed: true },
      { uid: 'tp-2', kind: 'teleporter_large', owner: 'bob', isConstructed: false },
    ]);
    const saved = note.trade!.structures as StructureRecord[];
    expect(saved.map((r) => r.uid)).toEqual(['st-1', 'tp-1']);
    expect(saved.every((r) => r.hold === undefined && r.padHold === undefined)).toBe(true);
    expect(STRUCTS[0]!.hold).toBeDefined(); // the room's own records are untouched
  });

  it('survives the save: read back, it gives the same trade record', () => {
    const note = readColdNote(row());
    expect(note).not.toBeNull();
    const trade = coldTradeOfNote(note!)!;
    expect(trade.nets).toEqual(TRADE.nets);
    expect(trade.structures.map((r) => [r.uid, r.owner, r.kind, r.x])).toEqual([['st-1', 'alice', 'storage', 10], ['tp-1', 'alice', 'teleporter', 10]]);
  });

  it('a save from another schema or structure catalogue, or with no or a bad note, gives none', () => {
    expect(readColdNote(undefined)).toBeNull();
    expect(readColdNote({ snapshot: '{not json' })).toBeNull();
    expect(readColdNote(row({ schemaVersion: CURRENT_SCHEMA_VERSION - 1 }))).toBeNull();
    expect(readColdNote(row({ structureCatalogueVersion: STRUCTURE_KIND_CATALOGUE_VERSION + 1 }))).toBeNull();
    expect(readColdNote(row({ coldNote: undefined }))).toBeNull();
    expect(parseColdNote({ owners: [['a', 'x']], teleporters: [] })).toBeNull();
    expect(parseColdNote({ owners: [], teleporters: [{ uid: 'u', kind: 'storage', owner: 'a', isConstructed: true }] })).toBeNull();
    expect(parseColdNote({ owners: [], teleporters: [], trade: { structures: [{}], nets: [] } })).toBeNull();
    expect(parseColdNote({ owners: [], teleporters: [] })).toEqual({ owners: [], teleporters: [] });
  });

  it('every sector save writes the note', () => {
    let saved: SectorSnapshotPayload | undefined;
    const p = new SectorPersistence({
      sectorKey: () => KEY,
      sabF32: new Float32Array(64),
      swarmRegistry: { all: () => [], has: () => false },
      swarmHealth: new Map(),
      structures: () => STRUCTS as unknown as PersistableStructure[],
      restoreStructures: () => undefined,
      scrapEntities: () => [],
      restoreScrap: () => undefined,
      lingeringHulls: () => [],
      restoreLingeringHulls: () => undefined,
      saveRow: (_k, payload) => { saved = JSON.parse(JSON.stringify(payload)) as SectorSnapshotPayload; },
      loadRow: () => undefined,
      logger: { info: () => undefined, warn: () => undefined } as unknown as Logger,
      coldTrade: () => TRADE,
    });
    p.persist();
    expect(saved?.coldNote).toEqual(JSON.parse(JSON.stringify(coldNoteOf(STRUCTS, TRADE))));
    expect(readColdNote({ snapshot: JSON.stringify(saved) })).not.toBeNull();
  });
});

describe('lazy sectors S2: a sector known only from its save', () => {
  beforeEach(() => { getSectorRooms().clear(); });

  it('is on the map with a trade stand-in, the same as a room that just left', () => {
    const holds = { get: () => undefined } as unknown as HoldStore;
    const fromSave = new ColdSectorSummary(new SectorRoomList<ListedSectorRoom>(), () => undefined);
    fromSave.tradeWith(() => holds, () => {});
    fromSave.recordNote(KEY, readColdNote(row())!);

    const list = new SectorRoomList<ListedSectorRoom>();
    const fromUnload = new ColdSectorSummary(list, () => undefined);
    fromUnload.tradeWith(() => holds, () => {});
    const room = { teleportRoom: { structures: () => STRUCTS } as unknown as TeleportRoom, coldTrade: () => TRADE };
    list.add(KEY, room);
    list.remove(KEY, room);

    expect(fromSave.sectors().get(KEY)).toEqual(fromUnload.sectors().get(KEY));
    expect(fromSave.sectors().get(KEY)?.structures).toBe(4);
    expect(fromSave.room(KEY)).toBeDefined();
    expect(fromSave.room(KEY)?.coldPad('tp-1')?.rec.owner).toBe('alice');
    // A non-galaxy key is never kept.
    fromSave.recordNote('test-room-x', readColdNote(row())!);
    expect(fromSave.sectors().has('test-room-x')).toBe(false);
  });

  it('keeps its teleporters with the broker', () => {
    const broker = new TeleportBroker();
    broker.recordNote(KEY, readColdNote(row())!);
    expect(broker.hasColdTeleporter(KEY, 'tp-1')).toBe(true);
    expect(broker.coldTeleporter(KEY, 'tp-2')?.owner).toBe('bob');
    expect(broker.ownTeleporters('alice')).toEqual([{ sectorKey: KEY, uid: 'tp-1', kind: 'teleporter' }]);
    getSectorRooms().add(KEY, { teleportRoom: { structures: () => [] } as unknown as TeleportRoom });
    expect(broker.hasColdTeleporter(KEY, 'tp-1')).toBe(false);
  });
});
