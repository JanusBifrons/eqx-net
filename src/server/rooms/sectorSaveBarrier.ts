/**
 * Cold sectors C6 — a rebuilt sector reads its last save only after that
 * save has landed. A disposing room hands its final save (`SectorPersistence
 * .persistFinal`, which lands after every write queued before it: wreck
 * lineages, terrain records, holds) to `trackSectorSave`; the next room of
 * that key awaits `sectorSaveLanded` before it reads anything.
 *
 * One promise per sector key, dropped once it settles. Never rejects; a write
 * that fails or times out (the sink's awaitable timeout) just lets the
 * rebuild go ahead with what landed.
 */
const pending = new Map<string, Promise<void>>();

export function trackSectorSave(sectorKey: string, landed: Promise<unknown>): void {
  const done = landed.then(() => undefined, () => undefined);
  pending.set(sectorKey, done);
  void done.then(() => {
    if (pending.get(sectorKey) === done) pending.delete(sectorKey);
  });
}

const building: Array<(sectorKey: string) => void> = [];

/** C10a — `fn` runs when a room of a sector key starts to build (the cold
 *  stand-in retires there, before the new room reads the rows). */
export function onSectorBuildStarting(fn: (sectorKey: string) => void): void {
  building.push(fn);
}

/** A room of `sectorKey` starts to build: tell the listeners, then wait for
 *  the last room's save (`sectorSaveLanded`). */
export function sectorBuildStarting(sectorKey: string | null | undefined): Promise<void> {
  if (sectorKey != null) for (const fn of building) fn(sectorKey);
  return sectorSaveLanded(sectorKey);
}

export function sectorSaveLanded(sectorKey: string | null | undefined): Promise<void> {
  return (sectorKey == null ? undefined : pending.get(sectorKey)) ?? Promise.resolve();
}
