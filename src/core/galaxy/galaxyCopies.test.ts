/**
 * Cold-sectors C3: the test-only N-copy galaxy. Each copy is a closed island
 * with its own keys, so getSector / neighbours resolve inside the copy, and an
 * unset env leaves the baked galaxy untouched.
 */
import { describe, it, expect } from 'vitest';
import { GALAXY_SECTORS, ENTRY_SECTOR_KEYS } from './galaxy.js';
import {
  COPY_HEX_STRIDE,
  bakedSectorKey,
  copyHexStride,
  copyKey,
  galaxyCopiesFrom,
  withCopyKeys,
  withGalaxyCopies,
} from './galaxyCopies.js';

describe('galaxyCopies (EQX_GALAXY_SECTORS=xN)', () => {
  it('reads xN, and treats anything else as one copy', () => {
    expect(galaxyCopiesFrom('x5')).toBe(5);
    expect(galaxyCopiesFrom(' x14 ')).toBe(14);
    expect(galaxyCopiesFrom(undefined)).toBe(1);
    expect(galaxyCopiesFrom('sol-prime,vega-reach')).toBe(1);
    expect(galaxyCopiesFrom('x0')).toBe(1);
    expect(galaxyCopiesFrom('x9999')).toBe(50);
  });

  it('the default galaxy is the baked one', () => {
    expect(withGalaxyCopies(GALAXY_SECTORS, 1)).toBe(GALAXY_SECTORS);
    expect(GALAXY_SECTORS.some((s) => s.key !== bakedSectorKey(s.key))).toBe(false);
  });

  it('copies are closed islands with unique keys and hexes', () => {
    const n = 3;
    const all = withGalaxyCopies(GALAXY_SECTORS, n);
    expect(all).toHaveLength(GALAXY_SECTORS.length * n);
    const keys = new Set(all.map((s) => s.key));
    expect(keys.size).toBe(all.length);
    expect(new Set(all.map((s) => `${s.hex.q},${s.hex.r}`)).size).toBe(all.length);
    for (const s of all) {
      for (const nb of s.neighbours) {
        expect(keys.has(nb)).toBe(true);
        expect(nb.endsWith('-x2')).toBe(s.key.endsWith('-x2'));
      }
    }
    const copy = all.find((s) => s.key === copyKey('sol-prime', 2))!;
    expect(bakedSectorKey(copy.key)).toBe('sol-prime');
  });

  it('the stride is sized from the map width: copies never overlap on screen', () => {
    const stride = copyHexStride(GALAXY_SECTORS);
    expect(stride).toBeGreaterThanOrEqual(COPY_HEX_STRIDE);
    const all = withGalaxyCopies(GALAXY_SECTORS, 3);
    const span = (suffix: (k: string) => boolean): [number, number] => {
      const cols = all.filter((s) => suffix(s.key)).map((s) => s.hex.q + s.hex.r / 2);
      return [Math.min(...cols), Math.max(...cols)];
    };
    const one = span((k) => bakedSectorKey(k) === k);
    const two = span((k) => k.endsWith('-x2'));
    const three = span((k) => k.endsWith('-x3'));
    expect(two[0]).toBeGreaterThan(one[1] + 1);
    expect(three[0]).toBeGreaterThan(two[1] + 1);
    // A tiny map keeps the old stride.
    expect(copyHexStride(GALAXY_SECTORS.slice(0, 1))).toBe(COPY_HEX_STRIDE);
  });

  it('entry sectors are copied with their sectors', () => {
    const entry = withCopyKeys(ENTRY_SECTOR_KEYS, 2);
    expect(entry.size).toBe(ENTRY_SECTOR_KEYS.size * 2);
    for (const k of ENTRY_SECTOR_KEYS) expect(entry.has(copyKey(k, 2))).toBe(true);
  });
});
