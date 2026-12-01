/**
 * Cluster-and-neck galaxy map generator (galaxy rescope, step 1 of 4).
 *
 * A seeded random map: chunky round CLUSTERS of sectors joined by NECKS 2–3
 * sectors wide. Each neck carries one route path plus a tree of routes through
 * its widened cells, so a single route runs through and the neck stays a choke.
 * Today's baked home group (the 21 sectors of `galaxy.ts`) is kept exactly —
 * keys, hex positions and routes — as cluster 0, joined to the rest only
 * through 1..`maxHomeNecks` necks.
 *
 * Step 1 only makes pictures (`scripts/galaxy-picture.ts`); the game still
 * runs the baked galaxy. Port of the owner-approved prototype (gen3) with the
 * core mulberry32 stream in place of its inline RNG. Pure: no I/O, no clock.
 * See docs/architecture/galaxy-graph.md "Cluster-and-neck generator".
 */
import { HEX_DIRS, hexDistance, type AxialHex } from '../hex/hex.js';
import { Rng } from '../random/rng.js';
import { clusterMapStats, type ClusterMapStats } from './clusterMapCheck.js';

export type { ClusterMapStats } from './clusterMapCheck.js';
export { validateClusterMap } from './clusterMapCheck.js';

/** A home sector as read from `galaxy.ts` (a `GalaxySector` fits). */
export interface HomeSectorInput {
  readonly key: string;
  readonly hex: AxialHex;
  readonly neighbours: readonly string[];
}

export interface ClusterMapOptions {
  /** Total sectors aimed for, home included. */
  target: number;
  /** Clusters, home included (home is cluster 0). */
  clusters: number;
  /** Relative size range of a generated cluster before scaling to `share`. */
  minSize: number;
  maxSize: number;
  /** Minimum hex distance between generated cluster centres. */
  spacing: number;
  /** Chance a nearby cluster pair gets an extra neck (a loop). */
  loops: number;
  /** Extra routes inside a cluster beyond its spanning tree (0 = tree only). */
  inner: number;
  /** Chance a cluster grows toward its centre (rounder) vs at random. */
  compact: number;
  /** Rings of cells added around each neck path. */
  neckWidth: number;
  /** Share of `target` that sits in clusters; necks make up the rest. */
  share: number;
  /** Most necks touching the home group (at least one always does). */
  maxHomeNecks: number;
  /** Minimum hex distance from a generated cluster centre to any home sector. */
  homeGap: number;
}

/** The owner-approved settings (2026-12-01): gen3 defaults, spacing 4.8, share 0.78. */
export const APPROVED_CLUSTER_MAP_OPTIONS: Readonly<ClusterMapOptions> = {
  target: 250,
  clusters: 13,
  minSize: 10,
  maxSize: 30,
  spacing: 4.8,
  loops: 0.35,
  inner: 1.2,
  compact: 0.9,
  neckWidth: 1,
  share: 0.78,
  maxHomeNecks: 3,
  homeGap: 5,
};

export type ClusterSectorKind = 'home' | 'cluster' | 'neck';

export interface ClusterMapSector {
  key: string;
  /** Placeholder display name. */
  name: string;
  hex: AxialHex;
  kind: ClusterSectorKind;
  /** Cluster id (0 = home) for home/cluster sectors, neck id for necks. */
  group: number;
  /** Route neighbours (symmetric). Home sectors list their baked ones first. */
  neighbours: string[];
}

export interface ClusterMap {
  seed: number;
  sectors: ClusterMapSector[];
  /** Every route once, `[a, b]` with a < b, sorted. */
  routes: Array<[string, string]>;
  /** Keys of the choke sectors (see {@link ClusterMapStats.chokeSectors}). */
  chokeKeys: string[];
  stats: ClusterMapStats;
}

interface Cell {
  q: number;
  r: number;
  kind: ClusterSectorKind;
  group: number;
  /** Final sector key (home keys now; generated ones at the end). */
  key: string;
}

const ck = (q: number, r: number): string => `${q},${r}`;
const dist = (a: AxialHex, b: AxialHex): number => hexDistance(a.q, a.r, b.q, b.r);
const ring = (c: AxialHex): AxialHex[] => HEX_DIRS.map((d) => ({ q: c.q + d.q, r: c.r + d.r }));

/** Float in [0, 1) from the core mulberry32 stream (same maths as gen3's rng). */
function floatStream(seed: number): () => number {
  const rng = new Rng(seed);
  return () => rng.u32() / 4294967296;
}

/**
 * Generate a cluster-and-neck map around the baked home group. Deterministic
 * for (seed, options, home). Does not validate: call
 * {@link validateClusterMap} (the picture script and tests do).
 */
export function generateClusterMap(
  seed: number,
  options: Partial<ClusterMapOptions>,
  home: readonly HomeSectorInput[],
): ClusterMap {
  const o: ClusterMapOptions = { ...APPROVED_CLUSTER_MAP_OPTIONS, ...options };
  const R = floatStream(seed);
  const cells = new Map<string, Cell>();
  /** Cluster cells (home included) by coordinate → cluster id; necks never enter. */
  const owner = new Map<string, number>();
  for (const h of home) {
    cells.set(ck(h.hex.q, h.hex.r), { q: h.hex.q, r: h.hex.r, kind: 'home', group: 0, key: h.key });
    owner.set(ck(h.hex.q, h.hex.r), 0);
  }

  // 1. cluster centres: Poisson-disk in a loose blob around the home group.
  const homeCentre = {
    q: Math.round(home.reduce((s, h) => s + h.hex.q, 0) / Math.max(1, home.length)),
    r: Math.round(home.reduce((s, h) => s + h.hex.r, 0) / Math.max(1, home.length)),
  };
  const homeDist = (p: AxialHex): number => home.reduce((m, h) => Math.min(m, dist(h.hex, p)), Infinity);
  const centres: AxialHex[] = [homeCentre];
  // The home group fills part of the blob, so the disk widens 5% per 250 failed tries.
  const rad = o.spacing * Math.sqrt(o.clusters) * 0.62;
  for (let tries = 0; centres.length < o.clusters && tries < 5000; tries++) {
    const a = R() * Math.PI * 2;
    const d = rad * (1 + 0.05 * Math.floor(tries / 250)) * Math.sqrt(R());
    const p = { q: homeCentre.q + Math.round(d * Math.cos(a)), r: homeCentre.r + Math.round(d * Math.sin(a)) };
    if (homeDist(p) < o.homeGap) continue;
    if (centres.every((c, i) => i === 0 || dist(c, p) >= o.spacing)) centres.push(p);
  }

  // 2. sizes: generated clusters share `target * share` minus the home group.
  let sizes = centres.map((_, i) => (i === 0 ? home.length : o.minSize + R() * (o.maxSize - o.minSize)));
  const genSum = sizes.slice(1).reduce((a, b) => a + b, 0);
  const scale = Math.max(0, o.target * o.share - home.length) / Math.max(1, genSum);
  sizes = sizes.map((s, i) => (i === 0 ? s : Math.max(4, Math.round(s * scale))));

  // 3. grow clusters at random, keeping a one-hex gap between clusters (and home).
  const blocked = (p: AxialHex, id: number): boolean =>
    owner.has(ck(p.q, p.r)) ||
    ring(p).some((n) => {
      const w = owner.get(ck(n.q, n.r));
      return w !== undefined && w !== id;
    });
  const front: AxialHex[][] = centres.map((c) => [c]);
  const count = centres.map(() => 1);
  for (let id = 1; id < centres.length; id++) {
    const c = centres[id]!;
    owner.set(ck(c.q, c.r), id);
    cells.set(ck(c.q, c.r), { q: c.q, r: c.r, kind: 'cluster', group: id, key: '' });
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (let id = 1; id < centres.length; id++) {
      const fr = front[id]!;
      if (count[id]! >= sizes[id]! || fr.length === 0) continue;
      const i = Math.floor(Math.pow(R(), 2.2) * fr.length);
      const f = fr[i]!;
      const opts = ring(f).filter((n) => !blocked(n, id));
      grew = true;
      if (opts.length === 0) {
        fr.splice(i, 1);
        continue;
      }
      const centre = centres[id]!;
      opts.sort((x, y) => dist(x, centre) - dist(y, centre));
      const n = R() < o.compact ? opts[0]! : opts[Math.floor(R() * opts.length)]!;
      owner.set(ck(n.q, n.r), id);
      cells.set(ck(n.q, n.r), { q: n.q, r: n.r, kind: 'cluster', group: id, key: '' });
      fr.push(n);
      count[id]!++;
    }
  }

  // 4. which clusters join: spanning tree over near pairs + a few loops.
  const members: Cell[][] = centres.map(() => []);
  for (const c of cells.values()) members[c.group]!.push(c);
  const pairDist = (a: number, b: number): number =>
    a === 0 ? homeDist(centres[b]!) + o.spacing / 2 : dist(centres[a]!, centres[b]!);
  const cand: Array<[number, number, number]> = [];
  for (let a = 0; a < centres.length; a++) {
    for (let b = a + 1; b < centres.length; b++) cand.push([a, b, pairDist(a, b) * (0.85 + 0.3 * R())]);
  }
  cand.sort((x, y) => x[2] - y[2]);
  const par = centres.map((_, i) => i);
  const find = (x: number): number => (par[x] === x ? x : (par[x] = find(par[x]!)));
  const joins: Array<[number, number]> = [];
  const deg = centres.map(() => 0);
  const capOk = (a: number): boolean => a !== 0 || deg[0]! < o.maxHomeNecks;
  for (const [a, b] of cand) {
    if (find(a) !== find(b) && capOk(a)) {
      par[find(a)] = find(b);
      joins.push([a, b]);
      deg[a]!++;
      deg[b]!++;
    }
  }
  for (const [a, b, d] of cand) {
    if (d > o.spacing * 1.7) break;
    if (joins.some((j) => j[0] === a && j[1] === b)) continue;
    if (R() < o.loops && deg[a]! < 4 && deg[b]! < 4 && capOk(a)) {
      joins.push([a, b]);
      deg[a]!++;
      deg[b]!++;
    }
  }

  // 5. carve a neck path between the closest cells of each joined pair.
  const edges = new Set<string>();
  const addEdge = (x: AxialHex, y: AxialHex): void => {
    const k1 = ck(x.q, x.r);
    const k2 = ck(y.q, y.r);
    edges.add(k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`);
  };
  const isHome = (p: AxialHex): boolean => cells.get(ck(p.q, p.r))?.kind === 'home';
  const neckCells: string[] = [];
  joins.forEach(([a, b], ji) => {
    let best: [Cell, Cell, number] | null = null;
    for (const x of members[a]!) {
      for (const y of members[b]!) {
        const d = dist(x, y);
        if (!best || d < best[2]) best = [x, y, d];
      }
    }
    if (!best) return;
    const path = carvePath(best[0], best[1], R, isHome);
    for (let i = 0; i < path.length; i++) {
      const p = path[i]!;
      const k = ck(p.q, p.r);
      if (!cells.has(k)) {
        cells.set(k, { q: p.q, r: p.r, kind: 'neck', group: ji, key: '' });
        neckCells.push(k);
      }
      if (i > 0) addEdge(path[i - 1]!, p);
    }
  });

  // 5b. widen necks: empty neighbours of neck cells join that neck (routes come in step 6).
  for (let w = 0; w < o.neckWidth; w++) {
    for (const k of [...neckCells]) {
      const c = cells.get(k)!;
      for (const n of ring(c)) {
        const nk = ck(n.q, n.r);
        if (!cells.has(nk) && !owner.has(nk)) {
          cells.set(nk, { q: n.q, r: n.r, kind: 'neck', group: c.group, key: '' });
          neckCells.push(nk);
        }
      }
    }
  }

  // 6. routes inside each generated cluster (spanning tree + loops) and each neck
  //    (tree only, seeded with its path routes, so one route runs through). Home keeps its own.
  const groups: Array<[ClusterSectorKind, number]> = [
    ...centres.slice(1).map((_, i): [ClusterSectorKind, number] => ['cluster', i + 1]),
    ...joins.map((_, j): [ClusterSectorKind, number] => ['neck', j]),
  ];
  for (const [kind, id] of groups) {
    const mine = [...cells.values()].filter((c) => c.kind === kind && c.group === id);
    const inGroup = (c: Cell | undefined): c is Cell => c !== undefined && c.kind === kind && c.group === id;
    const uf = new Map<string, string>();
    const root = (k: string): string => {
      let x = k;
      while (uf.has(x) && uf.get(x) !== x) x = uf.get(x)!;
      return x;
    };
    const lanes: Array<[Cell, Cell, number]> = [];
    for (const c of mine) {
      for (const d of HEX_DIRS.slice(0, 3)) {
        const n = cells.get(ck(c.q + d.q, c.r + d.r));
        if (!inGroup(n)) continue;
        const k1 = ck(c.q, c.r);
        const k2 = ck(n.q, n.r);
        if (kind === 'neck' && edges.has(k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`)) uf.set(root(k1), root(k2));
        else lanes.push([c, n, R()]);
      }
    }
    lanes.sort((x, y) => x[2] - y[2]);
    for (const [x, y] of lanes) {
      const a = root(ck(x.q, x.r));
      const b = root(ck(y.q, y.r));
      if (a !== b) {
        uf.set(a, b);
        addEdge(x, y);
      } else if (kind === 'cluster' && R() < o.inner * 0.5) addEdge(x, y);
    }
  }

  return assemble(seed, cells, edges, home);
}

/**
 * A neck's route path from `from` to `to` (both included): random steps that
 * each close the distance, never through a home sector (a route between two
 * home sectors would change the baked group). Falls back to a breadth-first
 * detour round the home group when every closer step is home.
 */
function carvePath(from: AxialHex, to: AxialHex, R: () => number, isHome: (p: AxialHex) => boolean): AxialHex[] {
  const path: AxialHex[] = [from];
  let cur = from;
  while (dist(cur, to) > 1) {
    const steps = ring(cur).filter((n) => dist(n, to) < dist(cur, to) && !isHome(n));
    if (steps.length === 0) return [...path, ...detour(cur, to, isHome).slice(1)];
    cur = steps[Math.floor(R() * steps.length)]!;
    path.push(cur);
  }
  path.push(to);
  return path;
}

/** Shortest path cur → to over non-home hexes (to may be home), in HEX_DIRS order. */
function detour(cur: AxialHex, to: AxialHex, isHome: (p: AxialHex) => boolean): AxialHex[] {
  const limit = dist(cur, to) + 24;
  const prev = new Map<string, AxialHex | null>([[ck(cur.q, cur.r), null]]);
  const queue: AxialHex[] = [cur];
  for (let qi = 0; qi < queue.length; qi++) {
    const p = queue[qi]!;
    if (p.q === to.q && p.r === to.r) {
      const out: AxialHex[] = [];
      for (let x: AxialHex | null = p; x; x = prev.get(ck(x.q, x.r)) ?? null) out.unshift(x);
      return out;
    }
    for (const n of ring(p)) {
      const k = ck(n.q, n.r);
      if (prev.has(k) || dist(n, cur) > limit) continue;
      if (isHome(n) && !(n.q === to.q && n.r === to.r)) continue;
      prev.set(k, p);
      queue.push(n);
    }
  }
  throw new Error(`clusterMapGen: no neck path from ${ck(cur.q, cur.r)} to ${ck(to.q, to.r)}`);
}

/** Give generated cells stable keys/names and build the sector + route lists. */
function assemble(seed: number, cells: Map<string, Cell>, edges: Set<string>, home: readonly HomeSectorInput[]): ClusterMap {
  const serial = new Map<string, number>();
  const names = new Map<string, string>();
  for (const c of cells.values()) {
    if (c.kind === 'home') continue;
    const tag = c.kind === 'cluster' ? 'g' : 'neck';
    const n = (serial.get(`${tag}${c.group}`) ?? 0) + 1;
    serial.set(`${tag}${c.group}`, n);
    c.key = `${tag}-${c.group}-${n}`;
    names.set(c.key, `${c.kind === 'cluster' ? 'Cluster' : 'Neck'} ${c.group} · ${n}`);
  }
  const homeByKey = new Map(home.map((h) => [h.key, h]));
  const nb = new Map<string, string[]>();
  for (const c of cells.values()) nb.set(c.key, c.kind === 'home' ? [...homeByKey.get(c.key)!.neighbours] : []);
  const routes: Array<[string, string]> = [];
  for (const h of home) for (const n of h.neighbours) if (h.key < n) routes.push([h.key, n]);
  for (const e of edges) {
    const [k1, k2] = e.split('|') as [string, string];
    const a = cells.get(k1)!.key;
    const b = cells.get(k2)!.key;
    if (nb.get(a)!.includes(b)) continue;
    nb.get(a)!.push(b);
    nb.get(b)!.push(a);
    routes.push(a < b ? [a, b] : [b, a]);
  }
  routes.sort((x, y) => (x[0] === y[0] ? (x[1] < y[1] ? -1 : 1) : x[0] < y[0] ? -1 : 1));
  const sectors: ClusterMapSector[] = [...cells.values()].map((c) => ({
    key: c.key,
    name: c.kind === 'home' ? c.key : names.get(c.key)!,
    hex: { q: c.q, r: c.r },
    kind: c.kind,
    group: c.group,
    neighbours: nb.get(c.key)!,
  }));
  const necks = new Set(sectors.filter((s) => s.kind === 'neck').map((s) => s.group)).size;
  const clusters = new Set(sectors.filter((s) => s.kind !== 'neck').map((s) => s.group)).size;
  const { stats, chokeKeys } = clusterMapStats(sectors, routes, { clusters, necks });
  return { seed, sectors, routes, chokeKeys, stats };
}
