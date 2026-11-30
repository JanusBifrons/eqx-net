/**
 * Lazy sectors S3 — boot builds no galaxy sector (owner, 2026-11-30: "None").
 * Each sector starts unloaded, known from the note in its last save
 * (`readColdNote`): the same state as a sector that just unloaded, so the map,
 * convoys, AI hops, cargo pad jumps and off-screen fights run through the
 * paths they use after an unload. A sector loads when something needs it
 * (a join, a warp or teleporter arrival, a hop: `liveRoomListing`).
 *
 * A save with no usable note (no save yet, or one from another schema or
 * structure catalogue) needs one full build to seed or migrate it and write
 * its note. Those builds run one at a time, `FIRST_BUILD_GAP_MS` apart, so
 * they never stall the tick together; each room goes cold again when it is
 * empty (`sectorCold.ts`), which records its note.
 */
import type { SectorColdNote } from '../rooms/sectorColdNote.js';
import { readColdNote } from '../rooms/sectorColdNote.js';

/** Game ms between two first builds (docs/architecture/server-thresholds.md). */
export const FIRST_BUILD_GAP_MS = 2000;

export interface LazyGalaxyBootDeps {
  /** A sector's last save row, if any. */
  loadRow: (sectorKey: string) => { snapshot: string } | undefined;
  /** Know the sector as unloaded (the cold summary and the teleport broker). */
  recordNote: (sectorKey: string, note: SectorColdNote) => void;
}

/** Seed every sector's note from its save. Returns the sectors with no usable
 *  note, in order: each needs a first build. */
export function seedColdNotes(keys: readonly string[], deps: LazyGalaxyBootDeps): string[] {
  const unbuilt: string[] = [];
  for (const key of keys) {
    let note: SectorColdNote | null = null;
    try {
      note = readColdNote(deps.loadRow(key));
    } catch {
      note = null;
    }
    if (note === null) unbuilt.push(key);
    else deps.recordNote(key, note);
  }
  return unbuilt;
}

export interface FirstBuildDeps {
  /** Build the sector (or join the build already running): `liveRoomListing`. */
  build: (sectorKey: string) => Promise<unknown>;
  /** Wait game ms. */
  wait: (ms: number) => Promise<void>;
  /** A build failed (logged; the sector still loads on demand). */
  failed?: (sectorKey: string, err: unknown) => void;
}

/** Build each sector once, one at a time with a gap between them. */
export async function runFirstBuilds(keys: readonly string[], deps: FirstBuildDeps, gapMs = FIRST_BUILD_GAP_MS): Promise<number> {
  let built = 0;
  for (let i = 0; i < keys.length; i++) {
    if (i > 0) await deps.wait(gapMs);
    try {
      await deps.build(keys[i]!);
      built++;
    } catch (err) {
      deps.failed?.(keys[i]!, err);
    }
  }
  return built;
}
