/**
 * Sensors B2.3: each recipient side's remembered enemy structures on the
 * snapshot (`snsMem`) and in the welcome. Guide: docs/architecture/sensors.md
 * "B2.3 remembered list on the wire"; format:
 * `src/shared-types/sensors/structureMemoryWire.ts` (#15).
 *
 * The `sns` pattern (`SensorWireCache`): FULL list, once per sensor beat, on
 * the recipient's first snapshot after the beat (the two caches mark the same
 * beat on the same snapshot, so `sns` and `snsMem` always ride together).
 * Each side's list is built once per beat (lazily, by its first recipient)
 * into a reused array and attached by reference to every recipient on that
 * side (#14: the only growth is a new side's array, or a longer list).
 * In a sensors room the list is sent even when empty (`[stamp]`): its
 * absence of an entry is how a forgotten structure leaves the client.
 * B2.6: a non-empty list ends with its owner table (one owner / name pair
 * per distinct owner, an index per entry), in its own reused array per side.
 */
import { parseOwner } from '../../shared-types/relations.js';
import type { StructureMemo } from '../../shared-types/sensors/structureMemory.js';
import { OwnerTableBuilder, pushMemoryEntry, type StructureMemoryWire } from '../../shared-types/sensors/structureMemoryWire.js';

/** What the cache reads: the picture's beat and the side memory (`SensorSubsystem` / `SideStructureMemory`). */
export interface SideMemorySource {
  /** The sensor beat number (0 before the first). */
  beat(): number;
  stampOf(side: string): number;
  forEachRemembered(side: string, visitor: (memo: Readonly<StructureMemo>, entityId: number) => void): void;
}

interface SideList { beat: number; wire: StructureMemoryWire; owners: OwnerTableBuilder }

export class SideMemoryWireCache {
  private readonly sides = new Map<string, SideList>();
  /** Beat each recipient (by client object) was last sent. */
  private readonly sentBeat = new WeakMap<object, number>();
  private building: StructureMemoryWire | null = null;
  private owners: OwnerTableBuilder | null = null;
  /** Side lists built (a test counts them: once per side per beat). */
  builds = 0;

  constructor(private readonly src: SideMemorySource) {}

  /** The list for `client` (playing as `playerId`) when it has not had this
   *  beat's yet, else undefined (absent = no change). Marks the beat sent. */
  wireFor(client: object, playerId: string): StructureMemoryWire | undefined {
    const beat = this.src.beat();
    if (beat === 0 || this.sentBeat.get(client) === beat) return undefined;
    this.sentBeat.set(client, beat);
    return this.listFor(parseOwner(playerId).faction, beat);
  }

  /** The join payload (#16): `playerId`'s side list as of now, a fresh array
   *  (the welcome is sent once; nothing shared). Undefined before the first beat. */
  welcomeFor(playerId: string): StructureMemoryWire | undefined {
    const beat = this.src.beat();
    if (beat === 0) return undefined;
    const w = this.listFor(parseOwner(playerId).faction, beat).slice();
    const last = w[w.length - 1];
    if (Array.isArray(last)) w[w.length - 1] = last.slice(); // nothing shared with the per-beat list
    return w;
  }

  private listFor(side: string, beat: number): StructureMemoryWire {
    let list = this.sides.get(side);
    if (list === undefined) { list = { beat: -1, wire: [], owners: new OwnerTableBuilder() }; this.sides.set(side, list); } // once per new side
    if (list.beat !== beat) {
      list.beat = beat;
      this.builds++;
      const w = list.wire;
      w.length = 0;
      w.push(this.src.stampOf(side));
      this.building = w;
      this.owners = list.owners;
      list.owners.begin();
      this.src.forEachRemembered(side, this.add);
      const table = list.owners.finish();
      if (table !== null) w.push(table);
      this.building = null;
      this.owners = null;
    }
    return list.wire;
  }

  private readonly add = (memo: Readonly<StructureMemo>, id: number): void => {
    pushMemoryEntry(this.building!, id, memo);
    this.owners!.add(memo.owner, memo.ownerName);
  };
}
