/**
 * Structural validation of a galaxy's sector list — the one check shared by
 * scripts/generate-galaxy.ts (the baked galaxy) and the cluster-and-neck
 * generator (clusterMapSectors.ts). galaxy.test.ts re-locks the baked output.
 * Pure; throws with every problem listed.
 */
import { hexDistance, type AxialHex } from '../hex/hex.js';

export const ASTEROID_CONFIG_KEYS = ['sparse', 'dense', 'none'] as const;
export const SECTOR_FEATURES = [
  'asteroid',
  'nebula',
  'minerals',
  'blackhole',
  'station',
  'wrecks',
] as const;
export const CORE_REGION = 'core';

/** A sector as far as validation needs it (the GalaxySector fields). */
export interface ValidatedSector {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly region: string;
  readonly hex: AxialHex;
  readonly neighbours: readonly string[];
  readonly asteroidConfigKey: string;
  readonly features: readonly string[];
  readonly droneCount?: number;
  readonly defaultSpawn?: { readonly x: number; readonly y: number };
}

export interface GalaxyValidateOptions {
  /** Region ids; the first must be {@link CORE_REGION}, the rest are frontier. */
  regions: readonly string[];
  /** Entry (drone warp-in) sector keys. */
  entryKeys: Iterable<string>;
  /** The default (start) sector; everything must be reachable from it. */
  startKey: string;
  /** Keys that must exist (persistence identities). */
  requiredKeys?: readonly string[];
  /** Every frontier region meets the core across exactly one route (the baked design). */
  oneChokepointPerRegion?: boolean;
  /** Prefix for thrown messages. */
  label?: string;
}

function reach(
  start: string,
  adj: ReadonlyMap<string, readonly string[]>,
  accept: (key: string) => boolean,
): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    for (const n of adj.get(queue[i]!) ?? []) {
      if (seen.has(n) || !accept(n)) continue;
      seen.add(n);
      queue.push(n);
    }
  }
  return seen;
}

/** Problems with a galaxy (empty = valid). */
export function galaxyProblems(
  sectors: readonly ValidatedSector[],
  opts: GalaxyValidateOptions,
): string[] {
  const errs: string[] = [];
  const byKey = new Map(sectors.map((s) => [s.key, s]));
  const adj = new Map(sectors.map((s) => [s.key, s.neighbours]));
  if (byKey.size !== sectors.length) errs.push('duplicate sector key');
  const coords = sectors.map((s) => `${s.hex.q},${s.hex.r}`);
  if (new Set(coords).size !== coords.length) errs.push('duplicate hex coordinate');
  const names = sectors.map((s) => s.name);
  if (new Set(names).size !== names.length) errs.push('duplicate sector name');
  for (const k of opts.requiredKeys ?? []) {
    if (!byKey.has(k)) errs.push(`legacy key '${k}' missing — persistence identity would break`);
  }

  const regionIds = new Set(opts.regions);
  const assets = new Set<string>(ASTEROID_CONFIG_KEYS);
  const feats = new Set<string>(SECTOR_FEATURES);
  for (const s of sectors) {
    if (!regionIds.has(s.region)) errs.push(`sector '${s.key}' has unknown region '${s.region}'`);
    if (!s.name.trim()) errs.push(`sector '${s.key}' has no name`);
    if (!s.description.trim()) errs.push(`sector '${s.key}' has no description`);
    if (!assets.has(s.asteroidConfigKey))
      errs.push(`sector '${s.key}' has unknown asteroid config '${s.asteroidConfigKey}'`);
    for (const f of s.features)
      if (!feats.has(f)) errs.push(`sector '${s.key}' has unknown feature '${f}'`);
    if (new Set(s.features).size !== s.features.length)
      errs.push(`sector '${s.key}' repeats a feature`);
    if (s.droneCount !== undefined && !(Number.isInteger(s.droneCount) && s.droneCount >= 0))
      errs.push(`sector '${s.key}' has a bad droneCount`);
    if (s.defaultSpawn && !(Number.isFinite(s.defaultSpawn.x) && Number.isFinite(s.defaultSpawn.y)))
      errs.push(`sector '${s.key}' has a bad defaultSpawn`);
    if (s.neighbours.includes(s.key)) errs.push(`self-loop at '${s.key}'`);
    for (const n of s.neighbours) {
      const t = byKey.get(n);
      if (!t) errs.push(`'${s.key}' -> '${n}' dangles`);
      else if (!t.neighbours.includes(s.key)) errs.push(`asymmetric edge ${s.key} -> ${n}`);
      else if (hexDistance(s.hex.q, s.hex.r, t.hex.q, t.hex.r) !== 1)
        errs.push(`${s.key} <-> ${n} are not hex-adjacent`);
    }
  }

  if (!byKey.has(opts.startKey)) errs.push(`start sector '${opts.startKey}' missing`);
  else {
    const seen = reach(opts.startKey, adj, () => true);
    if (seen.size !== sectors.length)
      errs.push(
        `graph not connected: reached ${seen.size}/${sectors.length} from ${opts.startKey}`,
      );
  }

  // Each region graph-contiguous (the hover-shrink territory BFS relies on it).
  const byRegion = new Map<string, ValidatedSector[]>();
  for (const s of sectors) {
    const list = byRegion.get(s.region);
    if (list) list.push(s);
    else byRegion.set(s.region, [s]);
  }
  for (const [region, members] of byRegion) {
    const got = reach(members[0]!.key, adj, (k) => byKey.get(k)?.region === region);
    if (got.size !== members.length)
      errs.push(`region '${region}' is not graph-contiguous (${got.size}/${members.length})`);
  }

  const frontier = opts.regions.filter((r) => r !== CORE_REGION);
  if (opts.oneChokepointPerRegion) {
    for (const region of frontier) {
      let crossings = 0;
      for (const s of byRegion.get(region) ?? [])
        for (const n of s.neighbours) if (byKey.get(n)?.region === CORE_REGION) crossings++;
      if (crossings !== 1)
        errs.push(`region '${region}' has ${crossings} core edges (expected exactly 1 chokepoint)`);
    }
  }

  const entries = [...opts.entryKeys];
  for (const k of entries) {
    const s = byKey.get(k);
    if (!s) errs.push(`entry key '${k}' does not resolve`);
    else if (s.region === CORE_REGION) errs.push(`core sector '${k}' must not be an entry sector`);
  }
  for (const region of frontier) {
    if (!entries.some((k) => byKey.get(k)?.region === region))
      errs.push(`region '${region}' has no entry sector`);
  }
  return errs;
}

/** Throw (every problem listed) unless {@link galaxyProblems} finds none. */
export function validateGalaxy(
  sectors: readonly ValidatedSector[],
  opts: GalaxyValidateOptions,
): void {
  const errs = galaxyProblems(sectors, opts);
  if (errs.length > 0)
    throw new Error(`${opts.label ?? 'galaxy'} invalid:\n  ${errs.slice(0, 20).join('\n  ')}`);
}
