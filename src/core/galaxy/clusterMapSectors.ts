/**
 * Per-sector game data for the cluster-and-neck map (galaxy switch-over,
 * step 3 slice 1): region, features, asteroid config, entry sectors, names
 * and descriptions, in the SAME shape as the baked `GalaxySector` list
 * (galaxy.ts / scripts/generate-galaxy.ts). scripts/generate-galaxy.ts bakes
 * it into galaxy.ts (seed and old sectors: legacySectors.ts). Pure, seeded.
 *
 * - Regions: the start cluster is the core. The other clusters split into 3
 *   contiguous groups grown over cluster adjacency (two clusters are adjacent
 *   when one neck touches both) from the 3 gateway clusters the start
 *   cluster's necks lead to (else 3 far-apart seed clusters), one per
 *   frontier power, so each region meets the core across one route. A neck a group grew through is that group's; any other
 *   neck takes the region of the lowest-id non-start cluster it touches.
 * - Features: kept keys keep their old features; every other sector draws a
 *   (features, asteroid config) pair from the kept sectors' own mix with the
 *   shared seeded hash (seededPick.ts); necks draw only from the non-dense,
 *   station-less pairs. Wreck fields are a seeded pick over all sectors at the
 *   old baked share (4 of 21), as the old `wrecks:v1` draw; thornfield
 *   ("tangled debris fields") always has one when on the map, as it did there.
 * - Entry sectors: per frontier region, its dead ends at the outer edge.
 * See docs/architecture/galaxy-graph.md "Cluster-and-neck generator".
 */
import { REGION_POWER_IDS } from '../../shared-types/factions.js';
import {
  AMBIENT_DRONE_FLOOR,
  type AsteroidConfigKey,
  type GalaxySector,
  type SectorFeature,
} from './galaxy.js';
import {
  generateClusterMap,
  validateClusterMap,
  type ClusterMap,
  type ClusterMapOptions,
  type ClusterMapSector,
  type LegacySectorName,
} from './clusterMapGen.js';
import { describeSector, sectorNamer } from './clusterMapNames.js';
import {
  ASTEROID_CONFIG_KEYS,
  CORE_REGION,
  SECTOR_FEATURES,
  validateGalaxy,
} from './galaxyValidate.js';
import { seededChoice, seededPick } from './seededPick.js';

/** Wreck-field share: the old baked galaxy's 4 of 21. */
const WRECK_SHARE = 4 / 21;
/** Sectors that always get a wreck field when on the map (the old `wrecks:v1` rule). */
export const WRECK_ALWAYS: readonly string[] = ['thornfield'];
/** Entry sectors per frontier region at most. */
const MAX_ENTRIES_PER_REGION = 2;
/** A dead end counts as "outer edge" within this many hexes of its region's farthest sector. */
const OUTER_EDGE_SLACK = 2;

export interface GeneratedGalaxy {
  map: ClusterMap;
  /** Same order as `map.sectors`. */
  sectors: GalaxySector[];
  /** Entry (drone warp-in) keys, like ENTRY_SECTOR_KEYS; sorted. */
  entrySectorKeys: string[];
  /** Sectors per region id, regions in REGION_POWER_IDS order. */
  regionSizes: Record<string, number>;
}

/** One growth step: `region` claims `cluster` through neck component `neck`. */
interface GrowMove {
  region: number;
  cluster: number;
  neck: number;
  d: number;
}

interface Profile {
  features: SectorFeature[];
  asteroidConfigKey: AsteroidConfigKey;
}

const isFeature = (f: string): f is SectorFeature =>
  (SECTOR_FEATURES as readonly string[]).includes(f);
const isAsteroid = (a: string | undefined): a is AsteroidConfigKey =>
  a !== undefined && (ASTEROID_CONFIG_KEYS as readonly string[]).includes(a);

function profileOf(l: LegacySectorName): Profile | null {
  if (!l.features || !isAsteroid(l.asteroidConfigKey)) return null;
  return {
    features: l.features.filter(isFeature).filter((f) => f !== 'wrecks'),
    asteroidConfigKey: l.asteroidConfigKey,
  };
}

const centroidXY = (members: readonly ClusterMapSector[]): [number, number] => {
  let x = 0;
  let y = 0;
  for (const s of members) {
    x += Math.sqrt(3) * (s.hex.q + s.hex.r / 2);
    y += 1.5 * s.hex.r;
  }
  return [x / members.length, y / members.length];
};

/**
 * Region id per sector key. Throws if the non-start clusters cannot hold
 * three contiguous groups (more than three pieces once the start is removed).
 */
export function assignRegions(map: ClusterMap): Map<string, string> {
  const frontierIds = REGION_POWER_IDS.filter((r) => r !== CORE_REGION);
  const byKey = new Map(map.sectors.map((s) => [s.key, s]));
  const clusterOf = (s: ClusterMapSector): number | null => (s.kind === 'neck' ? null : s.group);

  // Cluster members and neck components (connected neck sectors) with the clusters they touch.
  const members = new Map<number, ClusterMapSector[]>();
  for (const s of map.sectors) {
    const c = clusterOf(s);
    if (c !== null) (members.get(c) ?? members.set(c, []).get(c)!).push(s);
  }
  const neckComp = new Map<string, number>();
  const comps: Array<{ keys: string[]; touches: number[] }> = [];
  for (const s of map.sectors) {
    if (s.kind !== 'neck' || neckComp.has(s.key)) continue;
    const id = comps.length;
    const keys = [s.key];
    const touch = new Set<number>();
    neckComp.set(s.key, id);
    for (let i = 0; i < keys.length; i++) {
      for (const n of byKey.get(keys[i]!)!.neighbours) {
        const t = byKey.get(n)!;
        if (t.kind !== 'neck') touch.add(t.group);
        else if (!neckComp.has(n)) {
          neckComp.set(n, id);
          keys.push(n);
        }
      }
    }
    comps.push({ keys, touches: [...touch].sort((a, b) => a - b) });
  }

  // Cluster adjacency (start excluded): neighbour cluster → lowest linking neck component.
  const adj = new Map<number, Map<number, number>>();
  for (const c of members.keys()) if (c !== 0) adj.set(c, new Map());
  comps.forEach((comp, id) => {
    const ts = comp.touches.filter((t) => t !== 0);
    for (const a of ts)
      for (const b of ts) if (a !== b && !adj.get(a)!.has(b)) adj.get(a)!.set(b, id);
  });

  // Pieces of the non-start cluster graph; each gets at least one seed.
  const others = [...adj.keys()].sort((a, b) => a - b);
  const piece = new Map<number, number>();
  const pieces: number[][] = [];
  for (const c of others) {
    if (piece.has(c)) continue;
    const list = [c];
    piece.set(c, pieces.length);
    for (let i = 0; i < list.length; i++)
      for (const n of adj.get(list[i]!)!.keys())
        if (!piece.has(n)) {
          piece.set(n, pieces.length);
          list.push(n);
        }
    pieces.push(list);
  }
  if (pieces.length > frontierIds.length)
    throw new Error(
      `cluster map ${map.seed}: ${pieces.length} cluster groups beyond the start, at most ${frontierIds.length}`,
    );

  // Far-apart seeds: farthest from the start first, then farthest from the chosen ones,
  // only from pieces with no seed while any remain.
  const xy = new Map([...members].map(([c, m]) => [c, centroidXY(m)]));
  const d2 = (a: number, b: number): number => {
    const [ax, ay] = xy.get(a)!;
    const [bx, by] = xy.get(b)!;
    return (ax - bx) ** 2 + (ay - by) ** 2;
  };
  // When the start cluster has one neck per frontier region (the generator's
  // gateways), the seeds are exactly those gateway clusters, so each region
  // reaches the core through its own neck only.
  const gateways = [
    ...new Set(
      comps.filter((c) => c.touches.includes(0)).flatMap((c) => c.touches.filter((t) => t !== 0)),
    ),
  ].sort((a, b) => a - b);
  const pickFrom = gateways.length === frontierIds.length ? gateways : others;
  const seeds: number[] = [];
  while (seeds.length < frontierIds.length && seeds.length < pickFrom.length) {
    const seeded = new Set(seeds.map((s) => piece.get(s)!));
    const open = pickFrom.filter((c) => !seeds.includes(c));
    const pool =
      seeded.size < pieces.length ? open.filter((c) => !seeded.has(piece.get(c)!)) : open;
    let best = pool[0]!;
    let bestD = -1;
    for (const c of pool) {
      const d = seeds.length === 0 ? d2(c, 0) : Math.min(...seeds.map((s) => d2(c, s)));
      if (d > bestD) [best, bestD] = [c, d];
    }
    seeds.push(best);
  }

  // Grow: the smallest group (in sectors) that can grow claims its nearest unclaimed neighbour cluster.
  const clusterRegion = new Map<number, number>([[0, -1]]);
  const neckRegion = new Map<number, number>();
  const size = seeds.map(() => 0);
  seeds.forEach((c, i) => {
    clusterRegion.set(c, i);
    size[i] = members.get(c)!.length;
  });
  for (;;) {
    let move = null as GrowMove | null;
    const order = size.map((n, i) => [n, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [, region] of order) {
      for (const c of others) {
        if (clusterRegion.get(c) !== region) continue;
        for (const [n, neck] of adj.get(c)!) {
          if (clusterRegion.has(n)) continue;
          const d = d2(n, seeds[region]!);
          if (!move || d < move.d || (d === move.d && n < move.cluster))
            move = { region, cluster: n, neck, d };
        }
      }
      if (move) break;
    }
    if (!move) break;
    clusterRegion.set(move.cluster, move.region);
    if (!neckRegion.has(move.neck)) neckRegion.set(move.neck, move.region);
    size[move.region]! += members.get(move.cluster)!.length;
  }

  const out = new Map<string, string>();
  for (const s of map.sectors) {
    if (s.kind === 'neck') continue;
    const r = clusterRegion.get(s.group);
    if (r === undefined) throw new Error(`cluster ${s.group} got no region`);
    out.set(s.key, r < 0 ? CORE_REGION : frontierIds[r]!);
  }
  comps.forEach((comp, id) => {
    const side = comp.touches.find((t) => t !== 0);
    const r = neckRegion.get(id) ?? (side === undefined ? -1 : clusterRegion.get(side)!);
    for (const k of comp.keys) out.set(k, r < 0 ? CORE_REGION : frontierIds[r]!);
  });
  return out;
}

/** Entry sectors: per frontier region, its farthest dead ends near the region's outer edge. */
export function pickEntrySectors(map: ClusterMap, region: ReadonlyMap<string, string>): string[] {
  const dist = (s: ClusterMapSector): number =>
    (Math.abs(s.hex.q) + Math.abs(s.hex.r) + Math.abs(s.hex.q + s.hex.r)) / 2;
  const out: string[] = [];
  for (const r of REGION_POWER_IDS) {
    if (r === CORE_REGION) continue;
    const mine = map.sectors.filter((s) => region.get(s.key) === r);
    if (mine.length === 0) continue;
    const far = Math.max(...mine.map(dist));
    const byFar = (a: ClusterMapSector, b: ClusterMapSector): number =>
      dist(b) - dist(a) || (a.key < b.key ? -1 : 1);
    const ends = mine
      .filter((s) => s.neighbours.length === 1 && dist(s) >= far - OUTER_EDGE_SLACK)
      .sort(byFar)
      .slice(0, MAX_ENTRIES_PER_REGION);
    // No dead end near the rim: the farthest sector with the fewest routes.
    if (ends.length === 0)
      ends.push(
        [...mine].sort((a, b) => a.neighbours.length - b.neighbours.length || byFar(a, b))[0]!,
      );
    out.push(...ends.map((s) => s.key));
  }
  return out.sort();
}

/**
 * Generate a cluster-and-neck map and the full per-sector game data for it.
 * `legacy` must carry each kept sector's features and asteroid config
 * ({@link legacyNamesFrom} over the baked sectors does). Deterministic for
 * (seed, options, legacy). Does not validate: call {@link validateGeneratedGalaxy}.
 */
export function generateGalaxySectors(
  seed: number,
  options: Partial<ClusterMapOptions>,
  legacy: readonly LegacySectorName[],
): GeneratedGalaxy {
  const map = generateClusterMap(seed, options, legacy);
  const kept = new Map(legacy.map((l) => [l.key, l]));
  const mix = legacy.map(profileOf).filter((p): p is Profile => p !== null);
  if (mix.length === 0) throw new Error('generateGalaxySectors: legacy sectors carry no features');
  const neckMix = mix.filter(
    (p) => p.asteroidConfigKey !== 'dense' && !p.features.includes('station'),
  );
  const clusterMix = mix.slice(1); // never a second home (the start sector's own pair)
  const region = assignRegions(map);
  const wrecks = seededPick(
    map.sectors.map((s) => s.key),
    Math.round(map.sectors.length * WRECK_SHARE),
    `wrecks:v1:${seed}`,
    WRECK_ALWAYS,
  );
  const namer = sectorNamer(
    seed,
    legacy.map((l) => l.name),
  );

  const sectors = map.sectors.map((s): GalaxySector => {
    const old = kept.get(s.key);
    const p =
      (old && profileOf(old)) ??
      seededChoice(
        s.kind === 'neck' && neckMix.length > 0
          ? neckMix
          : clusterMix.length > 0
            ? clusterMix
            : mix,
        `features:v1:${seed}:${s.key}`,
      );
    const features: SectorFeature[] = wrecks.has(s.key)
      ? [...p.features, 'wrecks']
      : [...p.features];
    return {
      key: s.key,
      name: old ? s.name : namer.next(),
      description: describeSector(features, p.asteroidConfigKey, s.kind),
      region: region.get(s.key)!,
      // `+ 0` turns a -0 into 0, so the baked literal equals the generated value.
      hex: { q: s.hex.q + 0, r: s.hex.r + 0 },
      neighbours: [...s.neighbours],
      asteroidConfigKey: p.asteroidConfigKey,
      droneCount: AMBIENT_DRONE_FLOOR,
      features,
      defaultSpawn: { x: 0, y: 0 },
    };
  });
  const regionSizes: Record<string, number> = {};
  for (const r of REGION_POWER_IDS) regionSizes[r] = sectors.filter((s) => s.region === r).length;
  return { map, sectors, entrySectorKeys: pickEntrySectors(map, region), regionSizes };
}

/** The cluster-map checks plus the shared galaxy validation (as generate-galaxy.ts applies). */
export function validateGeneratedGalaxy(g: GeneratedGalaxy, startKey: string): void {
  validateClusterMap(g.map);
  validateGalaxy(g.sectors, {
    regions: REGION_POWER_IDS,
    entryKeys: g.entrySectorKeys,
    startKey,
    oneChokepointPerRegion: true,
    label: `generated galaxy (seed ${g.map.seed})`,
  });
}
