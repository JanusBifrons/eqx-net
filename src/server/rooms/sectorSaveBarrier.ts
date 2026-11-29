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

export function sectorSaveLanded(sectorKey: string | null | undefined): Promise<void> {
  return (sectorKey == null ? undefined : pending.get(sectorKey)) ?? Promise.resolve();
}
