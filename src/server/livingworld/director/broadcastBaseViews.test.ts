/**
 * Sensors S9b: broadcasting bases ride the galaxy feed (`SectorLiveState.bases`)
 * for loaded and unloaded sectors alike, whatever a room's sensors switch: a
 * broadcast is KNOWN to everyone. Every entry the server builds parses with
 * the client's schema, so the feed never blanks the map.
 * Guide: docs/architecture/sensors.md "S9b".
 */
import { describe, expect, it } from 'vitest';
import { GALAXY_SECTORS } from '../../../core/galaxy/galaxy.js';
import { GalaxySnapshotResponseSchema } from '../../../shared-types/galaxySnapshot.js';
import { BROADCAST_NAME_MAX, BROADCAST_OWNER_MAX, MAX_BROADCAST_BASES, broadcastBaseLabel } from '../../../shared-types/sensors/baseBroadcast.js';
import { SectorRoomList } from '../../rooms/SectorRoomList.js';
import { sectorLiveCounts, type SectorLiveCountsHost } from '../../rooms/sectorLiveCounts.js';
import { coldNoteOf, parseColdNote } from '../../rooms/sectorColdNote.js';
import type { ListedSectorRoom } from '../../rooms/sectorRooms.js';
import type { StructureRegistry } from '../../structures/StructureRegistry.js';
import type { LivingWorldRoom } from '../LivingWorldRoom.js';
import { broadcastBaseViews, UNKNOWN_BASE_NAME } from './broadcastBaseViews.js';
import { ColdSectorSummary } from './coldSectorSummary.js';
import { GalaxyStatsView } from './GalaxyStatsView.js';
import type { HunterBotPool } from './HunterBotPool.js';
import type { SquadPool } from './SquadPool.js';

const LIVE = GALAXY_SECTORS[3]!.key;
const COLD = GALAXY_SECTORS[4]!.key;

type Rec = { id: string; owner: string; kind: string; isConstructed: boolean; broadcastOff?: boolean };
const rec = (id: string, owner: string, kind: string, broadcastOff?: boolean): Rec =>
  ({ id, owner, kind, isConstructed: true, ...(broadcastOff ? { broadcastOff } : {}) });

/** alice: a broadcasting capital + 9 buildings (10: a "base"); bob: Broadcast off; a traders base: 3 (an outpost). */
function structures(): Rec[] {
  const out: Rec[] = [rec('a0', 'alice', 'capital'), rec('b0', 'bob', 'capital', true), rec('p0', 'npc:traders:b1', 'capital')];
  for (let i = 1; i < 10; i++) out.push(rec(`a${i}`, 'alice', 'cargo_bay'));
  out.push(rec('p1', 'npc:traders:b1', 'cargo_bay'), rec('p2', 'npc:traders:b1', 'cargo_bay'));
  return out;
}

function countsHost(recs: Rec[]): SectorLiveCountsHost {
  return {
    playerToSlot: () => new Map(),
    getActiveShip: () => undefined,
    swarmRegistry: { all: () => [], version: 0 } as unknown as SectorLiveCountsHost['swarmRegistry'],
    structureRegistry: { all: () => recs.values(), size: recs.length } as unknown as Pick<StructureRegistry, 'all' | 'size'>,
    patrols: { count: 0, factionOf: () => undefined } as unknown as SectorLiveCountsHost['patrols'],
    npcHostileTo: () => false,
  };
}

const NAMES: Record<string, string> = { alice: 'Alice', 'npc:traders:b1': 'Traders base' };
const ownerName = (o: string): string | null => NAMES[o] ?? null;

describe('sensors S9b: the room counts list broadcasting bases', () => {
  it('only main buildings with Broadcast on, each with its owner\'s building count', () => {
    const c = sectorLiveCounts(countsHost(structures()));
    const bases = [...(c.broadcastBases ?? [])].sort((x, y) => x.owner.localeCompare(y.owner));
    expect(bases).toEqual([{ owner: 'alice', buildings: 10 }, { owner: 'npc:traders:b1', buildings: 3 }]);
    expect(sectorLiveCounts(countsHost([rec('b0', 'bob', 'capital', true)])).broadcastBases).toBeUndefined();
  });
});

describe('sensors S9b: feed entries', () => {
  it('named, sized, by side; one per owner; capped; unsendable owners left out', () => {
    const v = broadcastBaseViews([
      { owner: 'alice', buildings: 10 }, { owner: 'alice', buildings: 10 },
      { owner: 'npc:traders:b1', buildings: 3 }, { owner: 'zed', buildings: 50 },
      { owner: 'x'.repeat(BROADCAST_OWNER_MAX + 1), buildings: 1 },
    ], ownerName)!;
    expect(v).toEqual([
      { name: 'Alice', owner: 'alice', size: 'base' },
      { name: 'Traders base', owner: 'traders', size: 'outpost' },
      { name: UNKNOWN_BASE_NAME, owner: 'zed', size: 'citadel' },
    ]);
    const many = Array.from({ length: MAX_BROADCAST_BASES + 3 }, (_, i) => ({ owner: `p${i}`, buildings: 1 }));
    expect(broadcastBaseViews(many, ownerName)!.length).toBe(MAX_BROADCAST_BASES);
    expect(broadcastBaseViews(undefined, ownerName)).toBeUndefined();
    expect(broadcastBaseViews([], ownerName)).toBeUndefined();
  });
});

describe('sensors S9c: each base has its own name', () => {
  const sol = (o: string): string | null => (o.startsWith('npc:core:') ? 'Sol Dominion base' : NAMES[o] ?? null);

  it('two bases of one faction: two distinct numbered lines, in base-id order', () => {
    const v = broadcastBaseViews([
      { owner: 'npc:core:b10', buildings: 50 }, { owner: 'npc:core:b2', buildings: 3 },
      { owner: 'npc:traders:b1', buildings: 3 },
    ], sol)!;
    expect(v).toEqual([
      { name: 'Sol Dominion base 1', owner: 'core', size: 'outpost' },
      { name: 'Sol Dominion base 2', owner: 'core', size: 'citadel' },
      { name: 'Traders base', owner: 'traders', size: 'outpost' },
    ]);
    expect(new Set(v.map((b) => broadcastBaseLabel(b, false))).size).toBe(3);
  });

  it('a base keeps its number whatever order the sector lists them in', () => {
    const a = broadcastBaseViews([{ owner: 'npc:core:b0', buildings: 1 }, { owner: 'npc:core:b1', buildings: 50 }], sol)!;
    const b = broadcastBaseViews([{ owner: 'npc:core:b1', buildings: 50 }, { owner: 'npc:core:b0', buildings: 1 }], sol)!;
    expect(b).toEqual(a);
    expect(a.find((x) => x.size === 'citadel')!.name).toBe('Sol Dominion base 2');
  });

  it('a faction with one base keeps the plain name', () => {
    const v = broadcastBaseViews([{ owner: 'npc:core:b3', buildings: 50 }], sol)!;
    expect(v).toEqual([{ name: 'Sol Dominion base', owner: 'core', size: 'citadel' }]);
    expect(broadcastBaseLabel(v[0]!, false)).toBe('Sol Dominion base · citadel');
  });

  it('a long name keeps its number inside the schema cap', () => {
    const long = (o: string): string => (o.startsWith('npc:core:') ? 'S'.repeat(BROADCAST_NAME_MAX + 5) : 'x');
    const v = broadcastBaseViews([{ owner: 'npc:core:b0', buildings: 1 }, { owner: 'npc:core:b1', buildings: 1 }], long)!;
    expect(v.map((b) => b.name.length)).toEqual([BROADCAST_NAME_MAX, BROADCAST_NAME_MAX]);
    expect(v.map((b) => b.name.slice(-2))).toEqual([' 1', ' 2']);
  });
});

describe('sensors S9b: the galaxy snapshot carries the marker', () => {
  function setup() {
    const list = new SectorRoomList<ListedSectorRoom>();
    const cold = new ColdSectorSummary(list);
    const rooms = new Map<string, LivingWorldRoom>();
    const view = new GalaxyStatsView({
      rooms,
      pool: { get: () => undefined } as unknown as HunterBotPool,
      squadPool: { all: () => [] } as unknown as SquadPool,
      hooks: { ownerName },
      cold,
    });
    return { list, rooms, view };
  }

  it('a loaded sector and an unloaded one both list their broadcasting bases; the feed parses', () => {
    const { list, rooms, view } = setup();
    const recs = structures();
    rooms.set(LIVE, { playerCount: () => 0, liveCounts: () => sectorLiveCounts(countsHost(recs)) } as unknown as LivingWorldRoom);
    const room = { teleportRoom: { structures: () => recs } } as unknown as ListedSectorRoom;
    list.add(COLD, room);
    list.remove(COLD, room);
    view.recompute();
    const snap = view.galaxySnapshot();
    for (const key of [LIVE, COLD]) {
      const bases = snap.find((s) => s.key === key)!.bases!;
      expect(bases.map((b) => b.name).sort()).toEqual(['Alice', 'Traders base']);
    }
    const parsed = GalaxySnapshotResponseSchema.safeParse(JSON.parse(JSON.stringify({ sectors: snap })));
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.sectors.filter((s) => (s.bases?.length ?? 0) > 0).length).toBe(2);
  });

  it('no broadcasting base: no key on the wire', () => {
    const { rooms, view } = setup();
    rooms.set(LIVE, { playerCount: () => 0, liveCounts: () => sectorLiveCounts(countsHost([rec('b0', 'bob', 'capital', true)])) } as unknown as LivingWorldRoom);
    view.recompute();
    expect('bases' in view.galaxySnapshot().find((s) => s.key === LIVE)!).toBe(false);
  });
});

describe('sensors S9b: an unloaded sector\'s note keeps its broadcasting owners', () => {
  it('saved in the note; an older note without it still parses; a bad one is refused', () => {
    const note = coldNoteOf(structures(), undefined);
    expect(note.broadcast).toEqual(['alice', 'npc:traders:b1']);
    expect(parseColdNote(JSON.parse(JSON.stringify(note)))?.broadcast).toEqual(['alice', 'npc:traders:b1']);
    const { broadcast: _b, ...older } = note;
    expect(parseColdNote(older)).not.toBeNull();
    expect(parseColdNote({ ...note, broadcast: [1] })).toBeNull();
    expect(coldNoteOf([rec('b0', 'bob', 'capital', true)], undefined).broadcast).toBeUndefined();
  });
});
