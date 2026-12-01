/**
 * Stats and validation for the cluster-and-neck map (clusterMapGen.ts).
 * Pure; works on the generator's output lists only.
 */
import { hexDistance, type AxialHex } from '../hex/hex.js';

/** A sector of a generated map, as far as stats and validation need it. */
interface MapSector {
  key: string;
  hex: AxialHex;
  kind: 'home' | 'cluster' | 'neck';
  neighbours: readonly string[];
}

/** Sectors that must sit on BOTH sides of a cut for it to count as a choke. */
export const CHOKE_MIN_SIDE = 6;

export interface ClusterMapStats {
  /** Total sectors, home included. */
  count: number;
  /** Clusters, home included. */
  clusters: number;
  necks: number;
  neckSectors: number;
  /** Necks touching the home group (routes from a home sector to a neck sector). */
  homeNecks: number;
  /** Articulation points with ≥ {@link CHOKE_MIN_SIDE} sectors on both sides. */
  chokeSectors: number;
  /** Mean routes per sector. */
  avgRoutes: number;
  /** Sectors with exactly one route. */
  deadEnds: number;
  /** Graph diameter: the most jumps between two sectors. */
  widest: number;
  connected: boolean;
}

/** Adjacency by key (neighbour lists as given). */
function adjacency(sectors: readonly MapSector[]): Map<string, readonly string[]> {
  return new Map(sectors.map((s) => [s.key, s.neighbours]));
}

/** Breadth-first jump counts from `start`. */
function bfs(adj: Map<string, readonly string[]>, start: string): Map<string, number> {
  const d = new Map<string, number>([[start, 0]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const x = queue[i]!;
    for (const y of adj.get(x) ?? []) {
      if (!d.has(y)) {
        d.set(y, d.get(x)! + 1);
        queue.push(y);
      }
    }
  }
  return d;
}

/** Choke sectors: articulation points whose removal leaves ≥ minSide sectors on both sides. */
function chokePoints(adj: Map<string, readonly string[]>, start: string, minSide: number): string[] {
  const n = adj.size;
  const disc = new Map<string, number>();
  const low = new Map<string, number>();
  const sub = new Map<string, number>();
  const out = new Set<string>();
  let t = 0;
  const dfs = (u: string, parent: string | null): void => {
    disc.set(u, t);
    low.set(u, t);
    sub.set(u, 1);
    t++;
    for (const v of adj.get(u) ?? []) {
      if (!disc.has(v)) {
        dfs(v, u);
        sub.set(u, sub.get(u)! + sub.get(v)!);
        low.set(u, Math.min(low.get(u)!, low.get(v)!));
        const cut = parent === null ? true : low.get(v)! >= disc.get(u)!;
        if (cut && sub.get(v)! >= minSide && n - sub.get(v)! - 1 >= minSide) out.add(u);
      } else if (v !== parent) low.set(u, Math.min(low.get(u)!, disc.get(v)!));
    }
  };
  dfs(start, null);
  return [...out].sort();
}

/** Stats for a generated map (plus the choke sector keys). */
export function clusterMapStats(
  sectors: readonly MapSector[],
  routes: ReadonlyArray<readonly [string, string]>,
  counts: { clusters: number; necks: number },
): { stats: ClusterMapStats; chokeKeys: string[] } {
  const adj = adjacency(sectors);
  const kind = new Map(sectors.map((s) => [s.key, s.kind]));
  const first = sectors[0]?.key ?? '';
  let widest = 0;
  let connected = sectors.length > 0;
  for (const s of sectors) {
    const d = bfs(adj, s.key);
    if (d.size !== sectors.length) connected = false;
    for (const v of d.values()) widest = Math.max(widest, v);
  }
  const chokeKeys = first ? chokePoints(adj, first, CHOKE_MIN_SIDE) : [];
  const homeNecks = routes.filter(([a, b]) => (kind.get(a) === 'home') !== (kind.get(b) === 'home')).length;
  const stats: ClusterMapStats = {
    count: sectors.length,
    clusters: counts.clusters,
    necks: counts.necks,
    neckSectors: sectors.filter((s) => s.kind === 'neck').length,
    homeNecks,
    chokeSectors: chokeKeys.length,
    avgRoutes: Math.round((200 * routes.length) / Math.max(1, sectors.length)) / 100,
    deadEnds: sectors.filter((s) => s.neighbours.length === 1).length,
    widest,
    connected,
  };
  return { stats, chokeKeys };
}

/** The home group as given to the generator. */
interface HomeInput {
  readonly key: string;
  readonly hex: AxialHex;
  readonly neighbours: readonly string[];
}

/**
 * Throw (with every problem listed) unless: keys and hex positions are unique,
 * routes are two-way and only between hex-adjacent sectors, every sector is
 * reachable, the home group is untouched (same keys, positions and home-to-home
 * routes), home links out only to neck sectors, through 1..`maxHomeNecks` routes,
 * and no generated key looks like a scale-test copy key (`-x<digits>`).
 */
export function validateClusterMap(
  map: { sectors: readonly MapSector[] },
  home: readonly HomeInput[],
  maxHomeNecks = 3,
): void {
  const errs: string[] = [];
  const byKey = new Map<string, MapSector>();
  const byHex = new Map<string, string>();
  for (const s of map.sectors) {
    if (byKey.has(s.key)) errs.push(`duplicate key ${s.key}`);
    byKey.set(s.key, s);
    const h = `${s.hex.q},${s.hex.r}`;
    if (byHex.has(h)) errs.push(`${s.key} and ${byHex.get(h)} share hex ${h}`);
    byHex.set(h, s.key);
  }
  const homeKeys = new Set(home.map((h) => h.key));
  for (const s of map.sectors) {
    if (!homeKeys.has(s.key) && /-x\d+$/.test(s.key)) errs.push(`${s.key} uses the copy-key pattern -x<digits>`);
    for (const n of s.neighbours) {
      const t = byKey.get(n);
      if (!t) errs.push(`${s.key} routes to missing ${n}`);
      else if (!t.neighbours.includes(s.key)) errs.push(`route ${s.key} -> ${n} is one-way`);
      else if (hexDistance(s.hex.q, s.hex.r, t.hex.q, t.hex.r) !== 1) errs.push(`route ${s.key} - ${n} is not hex-adjacent`);
    }
  }
  let homeNecks = 0;
  for (const h of home) {
    const s = byKey.get(h.key);
    if (!s) {
      errs.push(`home sector ${h.key} missing`);
      continue;
    }
    if (s.kind !== 'home') errs.push(`home sector ${h.key} is not marked home`);
    if (s.hex.q !== h.hex.q || s.hex.r !== h.hex.r) errs.push(`home sector ${h.key} moved`);
    const inner = s.neighbours.filter((n) => homeKeys.has(n));
    if (inner.join('|') !== h.neighbours.join('|')) errs.push(`home sector ${h.key} routes changed`);
    for (const n of s.neighbours) {
      if (homeKeys.has(n)) continue;
      homeNecks++;
      if (byKey.get(n)?.kind !== 'neck') errs.push(`home sector ${h.key} links to non-neck ${n}`);
    }
  }
  for (const s of map.sectors) if (s.kind === 'home' && !homeKeys.has(s.key)) errs.push(`${s.key} marked home but not in the home group`);
  if (home.length > 0 && (homeNecks < 1 || homeNecks > maxHomeNecks)) {
    errs.push(`home group has ${homeNecks} necks (want 1..${maxHomeNecks})`);
  }
  const first = map.sectors[0];
  if (first && bfs(adjacency(map.sectors), first.key).size !== map.sectors.length) errs.push('not every sector is reachable');
  if (errs.length > 0) throw new Error(`cluster map invalid:\n  ${errs.slice(0, 20).join('\n  ')}`);
}
