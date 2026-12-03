/**
 * Sensors B2.3: a side's remembered enemy structures on the wire. ONE shared
 * format for the server encoder (`src/server/sensors/sideMemoryWireCache.ts`)
 * and the client (`adoptStructureMemory`, filling `SensorContactTable.memory`)
 * (#15). Guide: docs/architecture/sensors.md "B2.3 remembered list on the wire".
 *
 * Shape (`SnapshotMessage.snsMem`, `WelcomeMessage.snsMem`): a flat array
 * `[stamp, id, kind, x, y, angle, radius, built, buildPct, hpPct, seenStamp, ...]`:
 * the server memory's beat stamp, then `STRUCTURE_MEMORY_STRIDE` values per
 * remembered structure: swarm entityId, structure-kind id, pose, built flag
 * (1/0), the B2.1 memo's build fraction (float32) and hull fraction (0.01
 * steps), and the stamp of the beat it was last SEEN on (0 = first met FADING).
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

/** The wire list (see the file comment). */
export type StructureMemoryWire = Array<number | string>;

/** Append one remembered structure to `out` (no allocation beyond growth). */
export function pushMemoryEntry(out: StructureMemoryWire, id: number, m: Readonly<StructureMemo>): void {
  out.push(id, m.kind, m.x, m.y, m.angle, m.radius, m.built ? 1 : 0, m.buildPct, m.hpPct, m.seenStamp);
}

/** Per-memory scratch for `adoptStructureMemory`: id → adoption number it was
 *  listed on. Off the instance (the table rides the worker clone). */
const LISTED = new WeakMap<StructureMemory, { gen: number; ids: Map<number, number> }>();

/**
 * Replace `mem` with a received list: every listed structure is written
 * (pooled memos), every other one is dropped. Returns false (and changes
 * nothing) when `wire` is absent or malformed. No allocation once warm.
 */
export function adoptStructureMemory(mem: StructureMemory, wire: unknown): boolean {
  if (!Array.isArray(wire) || wire.length === 0 || typeof wire[0] !== 'number') return false;
  if ((wire.length - 1) % STRUCTURE_MEMORY_STRIDE !== 0) return false;
  let s = LISTED.get(mem);
  if (s === undefined) { s = { gen: 0, ids: new Map() }; LISTED.set(mem, s); }
  const gen = ++s.gen;
  mem.stamp = wire[0];
  for (let i = 1; i < wire.length; i += STRUCTURE_MEMORY_STRIDE) {
    const id = wire[i], kind = wire[i + 1];
    if (typeof id !== 'number' || typeof kind !== 'string') continue;
    const m = mem.take(id);
    m.kind = kind;
    m.x = num(wire[i + 2]); m.y = num(wire[i + 3]); m.angle = num(wire[i + 4]); m.radius = num(wire[i + 5]);
    m.built = wire[i + 6] === 1;
    m.buildPct = num(wire[i + 7]); m.hpPct = num(wire[i + 8]); m.seenStamp = num(wire[i + 9]);
    s.ids.set(id, gen);
  }
  _ids = s.ids; _gen = gen; _mem = mem;
  mem.structures.forEach(dropUnlisted);
  _ids = null; _mem = null;
  if (s.ids.size > 2 * mem.structures.size + 64) s.ids.forEach(pruneListed);
  return true;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

let _ids: Map<number, number> | null = null;
let _gen = 0;
let _mem: StructureMemory | null = null;

const dropUnlisted = (_m: StructureMemo, id: number): void => {
  if (_ids!.get(id) !== _gen) _mem!.drop(id); // deleting the current key mid-forEach is safe
};

const pruneListed = (gen: number, id: number, ids: Map<number, number>): void => {
  if (gen !== _gen) ids.delete(id);
};
