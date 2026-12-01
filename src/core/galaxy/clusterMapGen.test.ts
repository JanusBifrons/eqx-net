import { describe, expect, it } from 'vitest';
import { HEX_DIRS } from '../hex/hex.js';
import { APPROVED_CLUSTER_MAP_OPTIONS, generateClusterMap, validateClusterMap, type ClusterMap } from './clusterMapGen.js';
import { GALAXY_SECTORS } from './galaxy.js';
import { bakedSectorKey } from './galaxyCopies.js';

const HOME = GALAXY_SECTORS.filter((s) => bakedSectorKey(s.key) === s.key);
const SEEDS = [11, 42, 2026];
const cache = new Map<number, ClusterMap>();
const mapFor = (seed: number): ClusterMap => {
  let m = cache.get(seed);
  if (!m) cache.set(seed, (m = generateClusterMap(seed, {}, HOME)));
  return m;
};

/**
 * Share of neck sectors with at most 2 occupied hex neighbours — a cell in a
 * one-sector-wide string has exactly 2 (the cells before and after it). The
 * brief's "≤ 1 neighbour" can never fire (a path cell always has 2), so the
 * test counts ≤ 2. Calibrated over seeds 1–60 (2026-12-01): approved settings
 * (neckWidth 1) give 0 for every seed; one-wide necks (neckWidth 0) give
 * 0.14–0.63 (mean 0.41). 0.05 sits well clear of both.
 */
const STRING_SHARE_MAX = 0.05;
function stringShare(map: ClusterMap): number {
  const occ = new Set(map.sectors.map((s) => `${s.hex.q},${s.hex.r}`));
  const necks = map.sectors.filter((s) => s.kind === 'neck');
  const thin = necks.filter((s) => HEX_DIRS.filter((d) => occ.has(`${s.hex.q + d.q},${s.hex.r + d.r}`)).length <= 2);
  return thin.length / Math.max(1, necks.length);
}

describe('generateClusterMap', () => {
  it('reads the 21 baked home sectors', () => {
    expect(HOME).toHaveLength(21);
  });

  it('is deterministic per seed', () => {
    const a = generateClusterMap(42, {}, HOME);
    expect(generateClusterMap(42, {}, HOME)).toEqual(a);
    expect(generateClusterMap(43, {}, HOME).routes).not.toEqual(a.routes);
  });

  it.each(SEEDS)('seed %i: valid, connected, 230–290 sectors, has choke sectors', (seed) => {
    const m = mapFor(seed);
    expect(() => validateClusterMap(m, HOME, APPROVED_CLUSTER_MAP_OPTIONS.maxHomeNecks)).not.toThrow();
    expect(m.stats.connected).toBe(true);
    expect(m.stats.count).toBeGreaterThanOrEqual(230);
    expect(m.stats.count).toBeLessThanOrEqual(290);
    expect(m.stats.chokeSectors).toBeGreaterThanOrEqual(1);
    expect(m.stats.homeNecks).toBeGreaterThanOrEqual(1);
    expect(m.stats.homeNecks).toBeLessThanOrEqual(APPROVED_CLUSTER_MAP_OPTIONS.maxHomeNecks);
  });

  it.each(SEEDS)('seed %i: home sectors keep their keys, hexes and routes', (seed) => {
    const m = mapFor(seed);
    const homeKeys = new Set(HOME.map((h) => h.key));
    for (const h of HOME) {
      const s = m.sectors.find((x) => x.key === h.key);
      expect(s?.kind).toBe('home');
      expect(s?.hex).toEqual(h.hex);
      expect(s?.neighbours.filter((n) => homeKeys.has(n))).toEqual(h.neighbours);
      for (const n of s?.neighbours ?? []) if (!homeKeys.has(n)) expect(m.sectors.find((x) => x.key === n)?.kind).toBe('neck');
    }
    const homeRoutes = m.routes.filter(([a, b]) => homeKeys.has(a) && homeKeys.has(b));
    expect(homeRoutes.length * 2).toBe(HOME.reduce((n, h) => n + h.neighbours.length, 0));
  });

  it.each(SEEDS)('seed %i: no key uses the copy pattern -x<digits>', (seed) => {
    for (const s of mapFor(seed).sectors) expect(s.key).not.toMatch(/-x\d+$/);
  });

  it.each(SEEDS)('seed %i: necks are never one-sector-wide strings', (seed) => {
    expect(stringShare(mapFor(seed))).toBeLessThan(STRING_SHARE_MAX);
  });

  it('the string check bites: one-wide necks (neckWidth 0) fail it', () => {
    expect(stringShare(generateClusterMap(42, { neckWidth: 0 }, HOME))).toBeGreaterThan(STRING_SHARE_MAX);
  });

  it('validation rejects a moved home sector and a home-to-home route', () => {
    const m = generateClusterMap(42, {}, HOME);
    const moved = structuredClone(m);
    moved.sectors.find((s) => s.key === 'sol-prime')!.hex = { q: 40, r: 40 };
    expect(() => validateClusterMap(moved, HOME)).toThrow(/sol-prime moved/);
    const extra = structuredClone(m);
    const [a, b] = ['greenfall', 'ashfront'];
    extra.sectors.find((s) => s.key === a)!.neighbours.push(b);
    extra.sectors.find((s) => s.key === b)!.neighbours.push(a);
    expect(() => validateClusterMap(extra, HOME)).toThrow(/routes changed/);
  });
});
