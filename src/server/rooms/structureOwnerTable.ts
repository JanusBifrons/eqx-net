/**
 * A2: the room's interned structure owners (owner id → index, the `ownerIdx`
 * every structure and mine row carries; a turret's player target too). Moved
 * out of `SectorRoom.internStructureOwner`; owners are few and the table only
 * grows. The display name is refreshed on each intern.
 *
 * Where the entries go:
 *  - every room but a sensors room: the string maps `structureOwners` /
 *    `structureOwnerNames` (unchanged, byte for byte);
 *  - a sensors room (B1d): one `StructureOwnerState { id, name }` per index in
 *    `structureOwnerRows`, view-tagged, so each client holds only the owners
 *    of rows it holds (`StructureViews`); the string maps stay empty. Why a row
 *    and not the string maps: `sensorsSectorState.ts`.
 * Guide: docs/architecture/sensors.md "B1d leftovers per side".
 */
import type { SectorState } from './schema/SectorState.js';
import { SensorsSectorState, StructureOwnerState } from './schema/sensorsSectorState.js';

/** The owner table as the view bookkeeping reads it. */
export interface ViewOwners {
  /** Owners interned so far (indexes 0..count-1). */
  count(): number;
  /** Index `i`'s row in a sensors room; undefined elsewhere. */
  rowAt(i: number): StructureOwnerState | undefined;
  /** Owner id → its index; undefined when never interned. */
  indexOf(owner: string): number | undefined;
}

/** The two string tables as `structureRowsForTests` reads them. */
interface OwnerLookup { get(key: string): string | undefined }

export class StructureOwnerTable implements ViewOwners {
  private readonly idx = new Map<string, number>();
  /** Interned index keys ("0", "1", …), cached so syncing never allocates. */
  private readonly keys: string[] = [];
  private readonly rows: StructureOwnerState[] = [];
  /** Test view of the tables (`_internals.getStructuresSlice`), either room kind. */
  readonly ownersView: OwnerLookup = { get: (k) => this.lookup(k, true) };
  readonly namesView: OwnerLookup = { get: (k) => this.lookup(k, false) };

  constructor(
    private readonly state: () => SectorState,
    private readonly nameOf: (owner: string) => string | null | undefined,
  ) {}

  /** Intern `owner`; returns its index. Refreshes its display name. */
  intern(owner: string): number {
    const st = this.state();
    let i = this.idx.get(owner);
    if (i === undefined) {
      i = this.idx.size;
      this.idx.set(owner, i);
      this.keys[i] = String(i);
      if (st instanceof SensorsSectorState) {
        const row = new StructureOwnerState();
        row.id = owner;
        this.rows[i] = row;
        st.structureOwnerRows.set(this.keys[i]!, row);
      } else {
        st.structureOwners.set(this.keys[i]!, owner);
      }
    }
    const name = this.nameOf(owner) ?? '';
    const row = this.rows[i];
    if (row !== undefined) { if (row.name !== name) row.name = name; }
    else if (st.structureOwnerNames.get(this.keys[i]!) !== name) st.structureOwnerNames.set(this.keys[i]!, name);
    return i;
  }

  indexOf(owner: string): number | undefined { return this.idx.get(owner); }
  count(): number { return this.idx.size; }
  rowAt(i: number): StructureOwnerState | undefined { return this.rows[i]; }

  /** `state` with the owner tables read through this table (either room kind). */
  testState<S extends SectorState>(state: S): { structures: S['structures']; structureOwners: OwnerLookup; structureOwnerNames: OwnerLookup } {
    return { structures: state.structures, structureOwners: this.ownersView, structureOwnerNames: this.namesView };
  }

  private lookup(key: string, owner: boolean): string | undefined {
    const row = this.rows[Number(key)];
    if (row !== undefined) return owner ? row.id : row.name;
    const st = this.state();
    return owner ? st.structureOwners.get(key) : st.structureOwnerNames.get(key);
  }
}
