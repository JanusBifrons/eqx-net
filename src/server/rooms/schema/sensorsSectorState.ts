/**
 * Sensors B2.2 (StateView trial): the room state of a `sensors` room. The same
 * fields as `SectorState`, but the `structures` map (and, since B1c, the
 * `ships` map) is tagged `@view()`, so a client receives only the rows its
 * `StateView` holds (`StructureViews`).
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
 */
import { Metadata, view } from '@colyseus/schema';
import { SectorState } from './SectorState.js';

export class SensorsSectorState extends SectorState {}

{
  const meta = Metadata.initialize(SensorsSectorState) as unknown as Record<string | number, unknown>;
  for (const field of ['structures', 'ships'] as const) { // B2.2 structure rows; B1c ship rows
    const index = meta[field] as number;
    meta[index] = { ...(meta[index] as object) }; // own copy: never tag SectorState's record
    view()(SensorsSectorState.prototype, field);
  }
}

/** The room state for a room with the `sensors` switch `on` (`sensorsOnFor`). */
export function newSectorState(on: boolean): SectorState {
  return on ? new SensorsSectorState() : new SectorState();
}
