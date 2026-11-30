import { describe, expect, it } from 'vitest';
import { galaxySectorsToBoot, isLazyGalaxyBoot } from './galaxyBoot';

describe('galaxySectorsToBoot (EQX_GALAXY_SECTORS)', () => {
  const all = ['sol-prime', 'vega-reach', 'lyra-fringe'];
  it('builds no sector by default (lazy sectors S3)', () => {
    // Lazy sectors S3: unset builds none at boot; every sector starts unloaded.
    expect(galaxySectorsToBoot(all, {})).toEqual([]);
    expect(galaxySectorsToBoot(all, { EQX_GALAXY_SECTORS: '' })).toEqual([]);
    expect(isLazyGalaxyBoot({})).toBe(true);
    expect(isLazyGalaxyBoot({ EQX_GALAXY_SECTORS: ' ' })).toBe(true);
    expect(isLazyGalaxyBoot({ EQX_GALAXY_SECTORS: 'none' })).toBe(false);
    expect(isLazyGalaxyBoot({ EQX_GALAXY_SECTORS: 'sol-prime' })).toBe(false);
  });
  it('boots none for a test-room-only server', () => {
    expect(galaxySectorsToBoot(all, { EQX_GALAXY_SECTORS: 'none' })).toEqual([]);
  });
  it('boots a listed subset, in galaxy order, ignoring unknown keys', () => {
    expect(galaxySectorsToBoot(all, { EQX_GALAXY_SECTORS: 'lyra-fringe, sol-prime,nope' })).toEqual(['sol-prime', 'lyra-fringe']);
  });
  it('boots every sector of an N-copy test galaxy (xN)', () => {
    expect(galaxySectorsToBoot(all, { EQX_GALAXY_SECTORS: 'x5' })).toEqual(all);
  });
});
