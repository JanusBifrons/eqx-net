import { describe, expect, it } from 'vitest';
import { REGION_POWER_IDS } from '../../shared-types/factions.js';
import {
  generateGalaxySectors,
  validateGeneratedGalaxy,
  type GeneratedGalaxy,
} from './clusterMapSectors.js';
import { DEFAULT_SECTOR_KEY } from './galaxy.js';
import { galaxyProblems } from './galaxyValidate.js';
import { LEGACY_SECTORS } from './legacySectors.js';
import { seededPick } from './seededPick.js';

/** The old hand-made 21 sectors (key, name, features, asteroid config). */
const BAKED = LEGACY_SECTORS;
const LEGACY = LEGACY_SECTORS;
/** The old 21-sector galaxy's wreck fields (its wrecks:v1 draw) and share. */
const OLD_WRECK_KEYS = ['abyssal-gate', 'ashfront', 'thornfield', 'tideglass'];
const OLD_WRECK_SHARE = OLD_WRECK_KEYS.length / LEGACY_SECTORS.length;
const SEEDS = [11, 42, 2026];
const FRONTIER = REGION_POWER_IDS.filter((r) => r !== 'core');
const cache = new Map<number, GeneratedGalaxy>();
const galaxyFor = (seed: number): GeneratedGalaxy => {
  let g = cache.get(seed);
  if (!g) cache.set(seed, (g = generateGalaxySectors(seed, {}, LEGACY)));
  return g;
};

/** Sectors of `region` reachable from its first sector through same-region routes. */
function regionReach(g: GeneratedGalaxy, region: string): { got: number; of: number } {
  const byKey = new Map(g.sectors.map((s) => [s.key, s]));
  const mine = g.sectors.filter((s) => s.region === region);
  const seen = new Set([mine[0]!.key]);
  const queue = [mine[0]!.key];
  for (let i = 0; i < queue.length; i++)
    for (const n of byKey.get(queue[i]!)!.neighbours)
      if (!seen.has(n) && byKey.get(n)!.region === region) {
        seen.add(n);
        queue.push(n);
      }
  return { got: seen.size, of: mine.length };
}

describe('seededPick', () => {
  it('reproduces the old baked wreck draw (wrecks:v1, 4, thornfield always)', () => {
    const keys = BAKED.map((s) => s.key);
    expect([...seededPick(keys, 4, 'wrecks:v1', ['thornfield'])].sort()).toEqual(OLD_WRECK_KEYS);
  });
});

describe('generateGalaxySectors', () => {
  it('is deterministic per seed', () => {
    const a = generateGalaxySectors(42, {}, LEGACY);
    expect(generateGalaxySectors(42, {}, LEGACY)).toEqual(a);
    const b = generateGalaxySectors(43, {}, LEGACY);
    expect(b.sectors.map((s) => s.name)).not.toEqual(a.sectors.map((s) => s.name));
  });

  it.each(SEEDS)('seed %i: passes the shared galaxy validation', (seed) => {
    expect(() => validateGeneratedGalaxy(galaxyFor(seed), DEFAULT_SECTOR_KEY)).not.toThrow();
  });

  it.each(SEEDS)('seed %i: every region is contiguous; the start cluster is the core', (seed) => {
    const g = galaxyFor(seed);
    for (const r of REGION_POWER_IDS) {
      const { got, of } = regionReach(g, r);
      expect(of, r).toBeGreaterThan(0);
      expect(got, r).toBe(of);
    }
    for (const s of g.map.sectors)
      if (s.kind === 'start') expect(g.sectors.find((x) => x.key === s.key)!.region).toBe('core');
    expect(g.sectors.find((s) => s.key === DEFAULT_SECTOR_KEY)!.region).toBe('core');
  });

  it.each(SEEDS)('seed %i: the start cluster has exactly 3 necks leading out', (seed) => {
    const m = galaxyFor(seed).map;
    const kind = new Map(m.sectors.map((s) => [s.key, s.kind]));
    let out = 0;
    for (const s of m.sectors)
      if (s.kind === 'start') for (const n of s.neighbours) if (kind.get(n) !== 'start') out++;
    expect(out).toBe(FRONTIER.length);
  });

  // Same count as galaxy.test.ts "each frontier region connects to the core
  // through exactly one chokepoint": routes from the region's sectors into core.
  it.each(SEEDS)(
    'seed %i: each frontier region connects to the core through exactly one chokepoint',
    (seed) => {
      const g = galaxyFor(seed);
      const byKey = new Map(g.sectors.map((s) => [s.key, s]));
      for (const r of FRONTIER) {
        let coreEdges = 0;
        for (const s of g.sectors) {
          if (s.region !== r) continue;
          for (const n of s.neighbours) if (byKey.get(n)!.region === 'core') coreEdges++;
        }
        expect(coreEdges, `region '${r}' should have exactly one core edge`).toBe(1);
      }
    },
  );

  it.each(SEEDS)(
    'seed %i: every frontier region has a dead-end entry sector, none in the core',
    (seed) => {
      const g = galaxyFor(seed);
      const byKey = new Map(g.sectors.map((s) => [s.key, s]));
      for (const r of FRONTIER) {
        const entries = g.entrySectorKeys.filter((k) => byKey.get(k)!.region === r);
        expect(entries.length, r).toBeGreaterThanOrEqual(1);
        for (const k of entries) expect(byKey.get(k)!.neighbours, k).toHaveLength(1);
      }
      for (const k of g.entrySectorKeys) expect(byKey.get(k)!.region).not.toBe('core');
    },
  );

  it.each(SEEDS)(
    'seed %i: names are unique, kept keys keep their names, none end in -x<digits>',
    (seed) => {
      const g = galaxyFor(seed);
      const names = g.sectors.map((s) => s.name);
      expect(new Set(names).size).toBe(names.length);
      for (const n of names) expect(n).not.toMatch(/-x\d+$/);
      for (const b of BAKED) expect(g.sectors.find((s) => s.key === b.key)?.name).toBe(b.name);
    },
  );

  it.each(SEEDS)('seed %i: kept keys keep their features; baked defaults elsewhere', (seed) => {
    const g = galaxyFor(seed);
    for (const b of BAKED) {
      const s = g.sectors.find((x) => x.key === b.key)!;
      expect(s.asteroidConfigKey, b.key).toBe(b.asteroidConfigKey);
      expect(
        s.features.filter((f) => f !== 'wrecks'),
        b.key,
      ).toEqual((b.features ?? []).filter((f) => f !== 'wrecks'));
    }
    for (const s of g.sectors) {
      expect(s.droneCount).toBe(0);
      expect(s.defaultSpawn).toEqual({ x: 0, y: 0 });
    }
  });

  it.each(SEEDS)('seed %i: feature mix close to the baked 21; necks lean sparse', (seed) => {
    const g = galaxyFor(seed);
    const share = (list: ReadonlyArray<{ features?: readonly string[] }>, f: string): number =>
      list.filter((s) => s.features?.includes(f)).length / list.length;
    for (const f of ['asteroid', 'nebula', 'minerals', 'blackhole'])
      expect(Math.abs(share(g.sectors, f) - share(BAKED, f)), f).toBeLessThan(0.15);
    expect(Math.abs(share(g.sectors, 'wrecks') - OLD_WRECK_SHARE), 'wrecks').toBeLessThan(0.15);
    const kind = new Map(g.map.sectors.map((s) => [s.key, s.kind]));
    const necks = g.sectors.filter((s) => kind.get(s.key) === 'neck');
    expect(necks.length).toBeGreaterThan(0);
    for (const s of necks) {
      expect(s.asteroidConfigKey, s.key).not.toBe('dense');
      expect(s.features, s.key).not.toContain('station');
    }
  });

  it('validation bites: a region split in two is reported', () => {
    const g = structuredClone(galaxyFor(42));
    const victim = g.sectors.find(
      (s) => s.region === 'core' && s.key !== DEFAULT_SECTOR_KEY && s.neighbours.length > 1,
    )!;
    victim.region = 'azure-deep';
    const problems = galaxyProblems(g.sectors, {
      regions: REGION_POWER_IDS,
      entryKeys: g.entrySectorKeys,
      startKey: DEFAULT_SECTOR_KEY,
    });
    expect(problems.some((p) => /not graph-contiguous/.test(p))).toBe(true);
  });
});
