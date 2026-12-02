import { describe, expect, it } from 'vitest';
import { HEX_DIRS, hexDistance } from '../hex/hex.js';
import {
  generateClusterMap,
  legacyNamesFrom,
  validateClusterMap,
  type ClusterMap,
  type ClusterSectorKind,
} from './clusterMapGen.js';
import { DEFAULT_SECTOR_KEY, GALAXY_SECTORS } from './galaxy.js';
import { bakedSectorKey } from './galaxyCopies.js';

const BAKED = GALAXY_SECTORS.filter((s) => bakedSectorKey(s.key) === s.key);
const LEGACY = legacyNamesFrom(BAKED, DEFAULT_SECTOR_KEY);
const SEEDS = [11, 42, 2026];
const cache = new Map<number, ClusterMap>();
const mapFor = (seed: number): ClusterMap => {
  let m = cache.get(seed);
  if (!m) cache.set(seed, (m = generateClusterMap(seed, {}, LEGACY)));
  return m;
};

/**
 * Share of a kind's sectors with at most 2 occupied hex neighbours — a cell in
 * a one-sector-wide string has exactly 2 (the cells before and after it), so
 * "≤ 1 neighbour" could never fire. Calibrated over seeds 1–60 (2026-12-01):
 * approved settings give 0 for necks; one-wide necks (neckWidth 0) give
 * 0.14–0.63 (mean 0.41). 0.05 sits well clear of both.
 */
const STRING_SHARE_MAX = 0.05;
/**
 * Clusters have a few tip cells with 2 neighbours on their rims, so they get
 * their own limit: seeds 1–60 give at most 0.097 for any cluster kind
 * (start or other). The start cluster must pass the same limit as the rest.
 */
const CLUSTER_STRING_SHARE_MAX = 0.15;
/**
 * The 21 old keys are the start cluster's 21 cells nearest its centre, so
 * they sit within 3–4 hexes of the start sector (seeds 1–60: 3 ×44, 4 ×15,
 * 5 ×1). Today's stringy arms reach 5.
 */
const OLD_KEY_RADIUS_MAX = 4;
function stringShare(map: ClusterMap, kind: ClusterSectorKind): number {
  const occ = new Set(map.sectors.map((s) => `${s.hex.q},${s.hex.r}`));
  const mine = map.sectors.filter((s) => s.kind === kind);
  const thin = mine.filter(
    (s) => HEX_DIRS.filter((d) => occ.has(`${s.hex.q + d.q},${s.hex.r + d.r}`)).length <= 2,
  );
  return thin.length / Math.max(1, mine.length);
}

describe('generateClusterMap', () => {
  it('legacy names: the 21 baked sectors, start sector first', () => {
    expect(LEGACY).toHaveLength(21);
    expect(LEGACY[0]!.key).toBe(DEFAULT_SECTOR_KEY);
  });

  it('is deterministic per seed', () => {
    const a = generateClusterMap(42, {}, LEGACY);
    expect(generateClusterMap(42, {}, LEGACY)).toEqual(a);
    expect(generateClusterMap(43, {}, LEGACY).routes).not.toEqual(a.routes);
  });

  it.each(SEEDS)('seed %i: valid, connected, 230–290 sectors, has choke sectors', (seed) => {
    const m = mapFor(seed);
    expect(() => validateClusterMap(m)).not.toThrow();
    expect(m.stats.connected).toBe(true);
    expect(m.stats.count).toBeGreaterThanOrEqual(230);
    expect(m.stats.count).toBeLessThanOrEqual(290);
    expect(m.stats.chokeSectors).toBeGreaterThanOrEqual(1);
  });

  it.each(SEEDS)(
    'seed %i: all 21 old keys are present, named, in the start cluster and reachable',
    (seed) => {
      const m = mapFor(seed);
      const byKey = new Map(m.sectors.map((s) => [s.key, s]));
      const seen = new Set<string>([DEFAULT_SECTOR_KEY]);
      const queue = [DEFAULT_SECTOR_KEY];
      for (let i = 0; i < queue.length; i++) {
        for (const n of byKey.get(queue[i]!)?.neighbours ?? []) {
          if (seen.has(n)) continue;
          seen.add(n);
          queue.push(n);
        }
      }
      for (const b of BAKED) {
        const s = byKey.get(b.key);
        expect(s?.name).toBe(b.name);
        expect(s?.kind).toBe('start');
        expect(seen.has(b.key)).toBe(true);
      }
      expect(m.sectors.filter((s) => s.kind === 'start').length).toBeGreaterThanOrEqual(21);
    },
  );

  it.each(SEEDS)(
    'seed %i: the start sector sits at the centre, the old keys packed round it',
    (seed) => {
      const m = mapFor(seed);
      expect(m.sectors.find((s) => s.key === DEFAULT_SECTOR_KEY)?.hex).toEqual({ q: 0, r: 0 });
      const old = new Set(BAKED.map((b) => b.key));
      for (const s of m.sectors)
        if (old.has(s.key))
          expect(hexDistance(s.hex.q, s.hex.r, 0, 0)).toBeLessThanOrEqual(OLD_KEY_RADIUS_MAX);
    },
  );

  it.each(SEEDS)('seed %i: no key uses the copy pattern -x<digits>', (seed) => {
    for (const s of mapFor(seed).sectors) expect(s.key).not.toMatch(/-x\d+$/);
  });

  it.each(SEEDS)(
    'seed %i: necks, clusters and the start cluster are never one-sector-wide strings',
    (seed) => {
      const m = mapFor(seed);
      expect(stringShare(m, 'neck')).toBeLessThan(STRING_SHARE_MAX);
      expect(stringShare(m, 'cluster')).toBeLessThan(CLUSTER_STRING_SHARE_MAX);
      expect(stringShare(m, 'start')).toBeLessThan(CLUSTER_STRING_SHARE_MAX);
    },
  );

  it('the string check bites: one-wide necks (neckWidth 0) fail it', () => {
    expect(stringShare(generateClusterMap(42, { neckWidth: 0 }, LEGACY), 'neck')).toBeGreaterThan(
      STRING_SHARE_MAX,
    );
  });

  it('validation rejects a one-way route and a non-adjacent route', () => {
    const oneWay = structuredClone(mapFor(42));
    const a = oneWay.sectors[0]!;
    a.neighbours.splice(0, 1);
    expect(() => validateClusterMap(oneWay)).toThrow(/one-way/);
    const far = structuredClone(mapFor(42));
    const [x, y] = [far.sectors[0]!, far.sectors[far.sectors.length - 1]!];
    x.neighbours.push(y.key);
    y.neighbours.push(x.key);
    expect(() => validateClusterMap(far)).toThrow(/not hex-adjacent/);
  });
});
