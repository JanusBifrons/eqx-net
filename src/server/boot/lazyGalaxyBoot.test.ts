import { describe, expect, it, vi } from 'vitest';

vi.mock('../rooms/sectorColdNote.js', () => ({
  readColdNote: (row: { snapshot: string } | undefined) => {
    if (row === undefined) return null;
    if (row.snapshot === 'throw') throw new Error('bad json');
    if (row.snapshot === 'old') return null;
    return { key: row.snapshot };
  },
}));

import { FIRST_BUILD_GAP_MS, runFirstBuilds, seedColdNotes } from './lazyGalaxyBoot.js';

describe('lazyGalaxyBoot (lazy sectors S3)', () => {
  it('seeds a note for each usable save and lists the rest for a first build', () => {
    const rows: Record<string, { snapshot: string } | undefined> = {
      a: { snapshot: 'a' }, b: undefined, c: { snapshot: 'old' }, d: { snapshot: 'throw' }, e: { snapshot: 'e' },
    };
    const recorded: string[] = [];
    const unbuilt = seedColdNotes(['a', 'b', 'c', 'd', 'e'], {
      loadRow: (k) => rows[k],
      recordNote: (k) => { recorded.push(k); },
    });
    expect(recorded).toEqual(['a', 'e']);
    expect(unbuilt).toEqual(['b', 'c', 'd']);
  });

  it('builds one at a time with the gap between builds, and keeps going after a failure', async () => {
    const log: string[] = [];
    const failed: string[] = [];
    const built = await runFirstBuilds(['x', 'y', 'z'], {
      build: async (k) => {
        log.push(`build:${k}`);
        if (k === 'y') throw new Error('boom');
      },
      wait: async (ms) => { log.push(`wait:${ms}`); },
      failed: (k) => { failed.push(k); },
    });
    expect(log).toEqual(['build:x', `wait:${FIRST_BUILD_GAP_MS}`, 'build:y', `wait:${FIRST_BUILD_GAP_MS}`, 'build:z']);
    expect(failed).toEqual(['y']);
    expect(built).toBe(2);
  });
});
