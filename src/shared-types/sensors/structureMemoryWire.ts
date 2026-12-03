/**
 * Sensors B2.3: a side's remembered enemy structures on the wire. ONE shared
 * format for the server encoder (`src/server/sensors/sideMemoryWireCache.ts`)
 * and the client (`adoptStructureMemory`, filling `SensorContactTable.memory`)
 * (#15). Guide: docs/architecture/sensors.md "B2.3 remembered list on the wire".
 *
 * Shape (`SnapshotMessage.snsMem`, `WelcomeMessage.snsMem`): a flat array
 * `[stamp, id, kind, x, y, angle, radius, built, buildPct, hpPct, seenStamp, ..., owners?]`:
 * the server memory's beat stamp, then `STRUCTURE_MEMORY_STRIDE` values per
 * remembered structure: swarm entityId, structure-kind id, pose, built flag
 * (1/0), the B2.1 memo's build fraction (float32) and hull fraction (0.01
 * steps), and the stamp of the beat it was last SEEN on (0 = first met FADING).
 *
 * B2.6 owner table (optional trailing element, reader-first: a list without
 * it is still read, its memos get owner ''): `owners = [i0, ..., iN-1,
 * owner0, name0, owner1, name1, ...]`: for each of the N entries, in order,
 * the index k of its owner pair, then the pairs (owner string as the
 * structure row carries it, display name as `structureOwnerNames` carries
 * it). One pair per distinct owner: a base's buildings share one owner, so
 * this beats repeating the strings per entry.
 *
 * FULL list (like `sns`), once per sensor beat on the recipient's first
 * snapshot after it: absent = no change; present = the WHOLE memory, so a
 * structure missing from it is forgotten (a death the side has learned of,
 * B2.1's `noteGone`, or a capture). A lost snapshot is repaired a beat later.
 */
import type { StructureMemo, StructureMemory } from './structureMemory.js';

/** Values per remembered structure (after the one-value header). */
export const STRUCTURE_MEMORY_STRIDE = 10;
/** Welcome bound: remembered structures in one list. */
export const MAX_STRUCTURE_MEMORY_ENTRIES = 2048;

/** B2.6 trailing owner table (see the file comment). */
export type StructureOwnerTable = Array<number | string>;

/** The wire list (see the file comment). */
export type StructureMemoryWire = Array<number | string | StructureOwnerTable>;

/** Append one remembered structure to `out` (no allocation beyond growth). */
export function pushMemoryEntry(out: StructureMemoryWire, id: number, m: Readonly<StructureMemo>): void {
  out.push(id, m.kind, m.x, m.y, m.angle, m.radius, m.built ? 1 : 0, m.buildPct, m.hpPct, m.seenStamp);
}

/**
 * B2.6: builds a list's owner table into a reused array. `begin`, then
 * `add` once per entry in list order, then `finish` (returns the table, or
 * null for an empty list). No allocation once warm (#14).
 */
export class OwnerTableBuilder {
  private readonly idx = new Map<string, number>();
  private readonly pairs: string[] = [];
  private n = 0;

  constructor(readonly table: StructureOwnerTable = []) {}

  begin(): void {
    this.idx.clear();
    this.pairs.length = 0;
    this.n = 0;
    this.table.length = 0;
  }

  add(owner: string, name: string): void {
    let k = this.idx.get(owner);
    if (k === undefined) {
      k = this.pairs.length / 2;
      this.idx.set(owner, k);
      this.pairs.push(owner, name);
    }
    this.table[this.n++] = k;
  }

  finish(): StructureOwnerTable | null {
    if (this.n === 0) return null;
    for (let i = 0; i < this.pairs.length; i++) this.table[this.n + i] = this.pairs[i]!;
    this.table.length = this.n + this.pairs.length;
    return this.table;
  }
}

/** Per-memory scratch for `adoptStructureMemory`: id → adoption number it was
 *  listed on. Off the instance (the table rides the worker clone). */
const LISTED = new WeakMap<StructureMemory, { gen: number; ids: Map<number, number> }>();

/**
 * Replace `mem` with a received list: every listed structure is written
 * (pooled memos), every other one is dropped. Returns false (and changes
 * nothing) when `wire` is absent or malformed. Reader-first: with or
 * without the B2.6 owner table. No allocation once warm.
 */
export function adoptStructureMemory(mem: StructureMemory, wire: unknown): boolean {
  if (!Array.isArray(wire) || wire.length === 0 || typeof wire[0] !== 'number') return false;
  const tail: unknown = wire[wire.length - 1];
  const owners = Array.isArray(tail) ? (tail as unknown[]) : null;
  const end = owners === null ? wire.length : wire.length - 1;
  if ((end - 1) % STRUCTURE_MEMORY_STRIDE !== 0) return false;
  const n = (end - 1) / STRUCTURE_MEMORY_STRIDE;
  let s = LISTED.get(mem);
  if (s === undefined) { s = { gen: 0, ids: new Map() }; LISTED.set(mem, s); }
  const gen = ++s.gen;
  mem.stamp = wire[0];
  for (let i = 1, j = 0; i < end; i += STRUCTURE_MEMORY_STRIDE, j++) {
    const id = wire[i], kind = wire[i + 1];
    if (typeof id !== 'number' || typeof kind !== 'string') continue;
    const m = mem.take(id);
    m.kind = kind;
    m.x = num(wire[i + 2]); m.y = num(wire[i + 3]); m.angle = num(wire[i + 4]); m.radius = num(wire[i + 5]);
    m.built = wire[i + 6] === 1;
    m.buildPct = num(wire[i + 7]); m.hpPct = num(wire[i + 8]); m.seenStamp = num(wire[i + 9]);
    const k = owners === null ? -1 : owners[j];
    const at = typeof k === 'number' && k >= 0 ? n + 2 * k : -1;
    m.owner = at >= 0 ? str(owners![at]) : '';
    m.ownerName = at >= 0 ? str(owners![at + 1]) : '';
    s.ids.set(id, gen);
  }
  _ids = s.ids; _gen = gen; _mem = mem;
  mem.structures.forEach(dropUnlisted);
  _ids = null; _mem = null;
  if (s.ids.size > 2 * mem.structures.size + 64) s.ids.forEach(pruneListed);
  return true;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

let _ids: Map<number, number> | null = null;
let _gen = 0;
let _mem: StructureMemory | null = null;

const dropUnlisted = (_m: StructureMemo, id: number): void => {
  if (_ids!.get(id) !== _gen) _mem!.drop(id); // deleting the current key mid-forEach is safe
};

const pruneListed = (gen: number, id: number, ids: Map<number, number>): void => {
  if (gen !== _gen) ids.delete(id);
};
