/**
 * Sensors B2.2 (StateView trial): the room state of a `sensors` room. The same
 * fields as `SectorState`, but the `structures` map (and, since B1c, the
 * `ships` map; since B1d the `mines` map) is tagged `@view()`, so a client
 * receives only the rows its `StateView` holds (`StructureViews`).
 * Guide: docs/architecture/sensors.md "B2.2 StateView trial".
 *
 * Why a subclass and not `@view()` on `SectorState` itself: Colyseus 0.16
 * filters per class. Once ANY field of the state tree is view-tagged the
 * encoder runs its filtered path for the whole room (`TypeContext.hasFilters`):
 * a client with no view then gets NO row of the tagged map, and every patch is
 * encoded once per client view. Tagging only this subclass keeps every room
 * with the switch off on the unfiltered path, byte for byte
 * (`structureViews.test.ts`).
 *
 * The tag is applied by hand: the `view()` decorator writes into the field
 * record it finds, and an inherited record is the PARENT's (it would tag
 * `SectorState` too). `Metadata.initialize` gives the subclass its own
 * metadata object; the `structures` record is copied onto it before tagging.
 * The subclass is never passed to `TypeContext.register`, so discovering
 * `SectorState`'s types never pulls it (and its filter) in.
 *
 * Sensors B1d: the owner tables. `structureOwners` / `structureOwnerNames`
 * are maps of STRINGS, and Colyseus filters a map entry only when it is a
 * Schema instance (`MapSchema[$filter]` passes every primitive entry), so a
 * view cannot hide one owner. A sensors room therefore leaves those two maps
 * empty and interns into `structureOwnerRows` instead: one
 * `StructureOwnerState { id, name }` per owner index (the same index the rows'
 * `ownerIdx` carries), view-tagged, so a client holds only the owners of rows
 * it holds (`StructureViews`). The field is added by hand too: the `type()`
 * decorator registers the subclass as an inherited type of `SectorState`
 * (which would pull it into every room's type discovery), so that entry is
 * removed again right after.
 */
import { MapSchema, Metadata, Schema, type, TypeContext, view } from '@colyseus/schema';
import { SectorState } from './SectorState.js';

/** Sensors B1d: one interned structure owner (index = the map key, as `ownerIdx`). */
export class StructureOwnerState extends Schema {
  /** The owner id (a playerId or `npc:<allegiance>:<baseId>`), as `structureOwners` carries it. */
  @type('string') id: string = '';
  /** Display name ('' = unresolved; the client shows "Unknown"), as `structureOwnerNames`. */
  @type('string') name: string = '';
}

export class SensorsSectorState extends SectorState {
  /** B1d: interned owners, index → row (view-tagged; the string tables stay empty here). */
  declare structureOwnerRows: MapSchema<StructureOwnerState>;
  constructor() {
    super();
    this.structureOwnerRows = new MapSchema<StructureOwnerState>();
  }
}

{
  const meta = Metadata.initialize(SensorsSectorState) as unknown as Record<string | number, unknown>;
  for (const field of ['structures', 'ships', 'mines'] as const) { // B2.2 structure rows; B1c ship rows; B1d mine rows
    const index = meta[field] as number;
    meta[index] = { ...(meta[index] as object) }; // own copy: never tag SectorState's record
    view()(SensorsSectorState.prototype, field);
  }
  type({ map: StructureOwnerState })(SensorsSectorState.prototype, 'structureOwnerRows');
  view()(SensorsSectorState.prototype, 'structureOwnerRows');
  TypeContext.inheritedTypes.get(SectorState)?.delete(SensorsSectorState); // never discovered from SectorState
}

/** The room state for a room with the `sensors` switch `on` (`sensorsOnFor`). */
export function newSectorState(on: boolean): SectorState {
  return on ? new SensorsSectorState() : new SectorState();
}
