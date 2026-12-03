/**
 * Cluster-and-neck galaxy map generator (galaxy rescope, step 1 of 4).
 *
 * A seeded random map: chunky round CLUSTERS of sectors joined by NECKS 2–3
 * sectors wide. Each neck carries one route path plus a tree of routes through
 * its widened cells, so a single route runs through and the neck stays a choke.
 *
 * Cluster 0 is the START cluster: an ordinary generated cluster of at least as
 * many sectors as today's baked galaxy. Its innermost cells take today's keys
 * and names (the start sector at the centre), so code naming those keys still
 * resolves; their positions and routes come from the generator (the map switch
 * wipes saves, so nothing old is kept but the names).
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

/** An old sector whose key and name the start cluster carries on. */
export interface LegacySectorName {
  readonly key: string;
  readonly name: string;
  /** Its old features (no `wrecks`: those are re-drawn) — kept, and the
   *  feature mix new sectors draw from (clusterMapSectors.ts). */
  readonly features?: readonly string[];
  readonly asteroidConfigKey?: string;
}

export interface ClusterMapOptions {
  /** Total sectors aimed for. */
  target: number;
  /** Clusters, the start cluster included. */
  clusters: number;
  /** Relative size range of a cluster before scaling to `share`. */
  minSize: number;
  maxSize: number;
  /** Minimum hex distance between cluster centres. */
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
  /** Necks out of the start cluster: one per frontier branch (region). */
  branches: number;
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
  branches: 3,
};

/** `start` = the start cluster (cluster 0), whose inner cells carry the old keys. */
export type ClusterSectorKind = 'start' | 'cluster' | 'neck';

export interface ClusterMapSector {
  key: string;
  /** Old name for a carried-on key, else a placeholder. */
  name: string;
  hex: AxialHex;
  kind: ClusterSectorKind;
  /** Cluster id (0 = start) for start/cluster sectors, neck id for necks. */
  group: number;
  /** Route neighbours (symmetric). */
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
  key: string;
  name: string;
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
 * Generate a cluster-and-neck map. `legacy` names are handed to the start
 * cluster's cells, nearest its centre first (so pass the start sector first).
 * Deterministic for (seed, options, legacy). Does not validate: call
 * {@link validateClusterMap} (the picture script and tests do).
 */
export function generateClusterMap(
  seed: number,
  options: Partial<ClusterMapOptions>,
  legacy: readonly LegacySectorName[],
): ClusterMap {
  const o: ClusterMapOptions = { ...APPROVED_CLUSTER_MAP_OPTIONS, ...options };
  const R = floatStream(seed);
  const cells = new Map<string, Cell>();
  /** Cluster cells by coordinate → cluster id; necks never enter. */
  const owner = new Map<string, number>();

  // 1. cluster centres: the start cluster at the origin, the rest Poisson-disk in a loose blob.
  const centres: AxialHex[] = [{ q: 0, r: 0 }];
  const rad = o.spacing * Math.sqrt(o.clusters) * 0.62;
  for (let tries = 0; centres.length < o.clusters && tries < 5000; tries++) {
    const a = R() * Math.PI * 2;
    const d = rad * Math.sqrt(R());
    const p = { q: Math.round(d * Math.cos(a)), r: Math.round(d * Math.sin(a)) };
    if (centres.every((c) => dist(c, p) >= o.spacing)) centres.push(p);
  }

  // 2. sizes summing to `target * share` (necks add the rest); the start cluster holds every old key.
  let sizes = centres.map(() => o.minSize + R() * (o.maxSize - o.minSize));
  const scale = (o.target * o.share) / sizes.reduce((a, b) => a + b, 0);
  sizes = sizes.map((s, i) => Math.max(i === 0 ? legacy.length : 4, Math.round(s * scale)));

  // 3. grow clusters at random, keeping a one-hex gap between clusters.
  const blocked = (p: AxialHex, id: number): boolean =>
    owner.has(ck(p.q, p.r)) ||
    ring(p).some((n) => {
      const w = owner.get(ck(n.q, n.r));
      return w !== undefined && w !== id;
    });
  const claim = (p: AxialHex, id: number): void => {
    owner.set(ck(p.q, p.r), id);
    cells.set(ck(p.q, p.r), {
      q: p.q,
      r: p.r,
      kind: id === 0 ? 'start' : 'cluster',
      group: id,
      key: '',
      name: '',
    });
  };
  centres.forEach((c, id) => claim(c, id));
  const front: AxialHex[][] = centres.map((c) => [c]);
  const count = centres.map(() => 1);
  for (let grew = true; grew; ) {
    grew = false;
    for (let id = 0; id < centres.length; id++) {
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
      claim(n, id);
      fr.push(n);
      count[id]!++;
    }
  }

  // 4. which clusters join. The start cluster gets exactly `branches` necks, one
  //    per gateway cluster (near it, spread around it); every other cluster
  //    joins one branch through spanning trees grown from the gateways (the
  //    lightest branch takes its cheapest next cluster, so branches stay near
  //    even), plus loops between non-start clusters only. So every route from a
  //    branch into the start cluster runs through that branch's own neck.
  const members: Cell[][] = centres.map(() => []);
  for (const c of cells.values()) members[c.group]!.push(c);
  const n = centres.length;
  const w: number[] = new Array<number>(n * n).fill(0);
  const cand: Array<[number, number, number]> = [];
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const d = dist(centres[a]!, centres[b]!) * (0.85 + 0.3 * R());
      w[a * n + b] = w[b * n + a] = d;
      cand.push([a, b, d]);
    }
  }
  cand.sort((x, y) => x[2] - y[2]);
  const gates = pickGateways(centres, Math.min(o.branches, n - 1));
  const joins: Array<[number, number]> = gates.map((g): [number, number] => [0, g]);
  const branch = centres.map(() => -1);
  const load = gates.map((g) => count[g]!);
  gates.forEach((g, b) => (branch[g] = b));
  const meanLoad = Math.max(1, count.slice(1).reduce((a, b) => a + b, 0) / gates.length);
  for (;;) {
    let best: [number, number, number] | null = null; // cost, from, to
    for (let c = 1; c < n; c++) {
      if (branch[c] !== -1) continue;
      for (let m = 1; m < n; m++) {
        const b = branch[m]!;
        if (b < 0) continue;
        const cost = w[m * n + c]! * (1 + load[b]! / meanLoad) ** 2;
        if (!best || cost < best[0]) best = [cost, m, c];
      }
    }
    if (!best) break;
    const [, m, c] = best;
    joins.push([m, c]);
    branch[c] = branch[m]!;
    load[branch[m]!]! += count[c]!;
  }
  const treeJoins = joins.length;
  const deg = centres.map(() => 0);
  for (const [a, b] of joins) {
    deg[a]!++;
    deg[b]!++;
  }
  const joined = (a: number, b: number): boolean =>
    joins.some((j) => (j[0] === a && j[1] === b) || (j[0] === b && j[1] === a));
  for (const [a, b, d] of cand) {
    if (d > o.spacing * 1.7) break;
    if (a === 0 || joined(a, b)) continue;
    if (R() < o.loops && deg[a]! < 4 && deg[b]! < 4) {
      joins.push([a, b]);
      deg[a]!++;
      deg[b]!++;
    }
  }

  // 5. carve a neck path between the closest cells of each joined pair: a
  //    shortest path through empty space (never through a cluster, never
  //    through a start neck's path), ties broken at random. A loop with no
  //    such path is dropped.
  const edges = new Set<string>();
  const edgeKey = (k1: string, k2: string): string => (k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`);
  const addEdge = (x: AxialHex, y: AxialHex): void => {
    edges.add(edgeKey(ck(x.q, x.r), ck(y.q, y.r)));
  };
  const neckCells: string[] = [];
  const startNeckCells = new Set<string>();
  const free = (k: string): boolean => !owner.has(k) && !startNeckCells.has(k);
  const necks: Array<[number, number]> = [];
  joins.forEach(([a, b], ji) => {
    let best: [Cell, Cell, number] | null = null;
    for (const x of members[a]!) {
      for (const y of members[b]!) {
        const d = dist(x, y);
        if (!best || d < best[2]) best = [x, y, d];
      }
    }
    if (!best) return;
    const [from, to] = best;
    const tree = ji < treeJoins;
    const path =
      neckPath(from, to, free, NECK_SLACK, R) ??
      (tree ? neckPath(from, to, free, NECK_SLACK_TREE, R) : null);
    if (!path) {
      if (tree) throw new Error(`cluster map ${seed}: no neck path from cluster ${a} to ${b}`);
      return;
    }
    const id = necks.length;
    necks.push([a, b]);
    for (let i = 0; i < path.length; i++) {
      const p = path[i]!;
      const k = ck(p.q, p.r);
      if (!cells.has(k)) {
        cells.set(k, { q: p.q, r: p.r, kind: 'neck', group: id, key: '', name: '' });
        neckCells.push(k);
      }
      if (a === 0 && i > 0 && i < path.length - 1) startNeckCells.add(k);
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
          cells.set(nk, { q: n.q, r: n.r, kind: 'neck', group: c.group, key: '', name: '' });
          neckCells.push(nk);
        }
      }
    }
  }

  // 6. routes inside each cluster (spanning tree + loops) and each neck
  //    (tree only, seeded with its path routes, so one route runs through).
  const groups: Array<[boolean, number]> = [
    ...centres.map((_, i): [boolean, number] => [false, i]),
    ...necks.map((_, j): [boolean, number] => [true, j]),
  ];
  for (const [isNeck, id] of groups) {
    const inGroup = (c: Cell | undefined): c is Cell =>
      c !== undefined && (c.kind === 'neck') === isNeck && c.group === id;
    const mine = [...cells.values()].filter(inGroup);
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
        if (isNeck && edges.has(edgeKey(k1, k2))) uf.set(root(k1), root(k2));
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
      } else if (!isNeck && R() < o.inner * 0.5) addEdge(x, y);
    }
  }

  nameCells(cells, centres[0]!, legacy);
  return assemble(seed, cells, edges, necks.length, centres.length);
}

/** Extra hexes a neck path may stray from the straight line (tree necks retry wider). */
const NECK_SLACK = 4;
const NECK_SLACK_TREE = 16;
/** Clusters nearest the start looked at first when picking gateways. */
const GATEWAY_POOL = 6;

/** Pixel-space angle of a hex offset. */
const angleOf = (h: AxialHex): number => Math.atan2(1.5 * h.r, Math.sqrt(3) * (h.q + h.r / 2));
/** Smallest angle between two directions. */
const angleGap = (a: number, b: number): number => {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
};

/**
 * The `k` gateway clusters the start cluster's necks lead to: near the start
 * and spread around it (nearest first, each a wide angle from those already
 * chosen; the angle and the pool relax when nothing fits).
 */
function pickGateways(centres: readonly AxialHex[], k: number): number[] {
  const c0 = centres[0]!;
  const byNear = centres
    .map((c, i) => ({ i, d: dist(c, c0) }))
    .filter((x) => x.i !== 0)
    .sort((x, y) => x.d - y.d || x.i - y.i)
    .map((x) => x.i);
  const ang = (i: number): number => angleOf({ q: centres[i]!.q - c0.q, r: centres[i]!.r - c0.r });
  const near = byNear.slice(0, GATEWAY_POOL);
  const passes: Array<[number, number[]]> = [
    [Math.PI * 0.6, near],
    [Math.PI * 0.45, near],
    [Math.PI * 0.45, byNear],
    [0, byNear],
  ];
  const gates: number[] = [];
  for (const [gap, pool] of passes)
    for (const c of pool)
      if (
        gates.length < k &&
        !gates.includes(c) &&
        gates.every((g) => angleGap(ang(c), ang(g)) >= gap)
      )
        gates.push(c);
  return gates;
}

/**
 * Shortest hex path `from` → `to` whose inner cells all pass `free`, within
 * `slack` extra hexes of the straight line; the neighbour order is rotated at
 * random so ties break differently. Null when there is none.
 */
function neckPath(
  from: AxialHex,
  to: AxialHex,
  free: (k: string) => boolean,
  slack: number,
  R: () => number,
): AxialHex[] | null {
  const limit = dist(from, to) + slack;
  const fk = ck(from.q, from.r);
  const goal = ck(to.q, to.r);
  const prev = new Map<string, string>([[fk, '']]);
  const at = new Map<string, AxialHex>([[fk, from]]);
  const queue: AxialHex[] = [from];
  for (let i = 0; i < queue.length; i++) {
    const here = queue[i]!;
    const hk = ck(here.q, here.r);
    const rot = Math.floor(R() * HEX_DIRS.length);
    for (let j = 0; j < HEX_DIRS.length; j++) {
      const d = HEX_DIRS[(j + rot) % HEX_DIRS.length]!;
      const p = { q: here.q + d.q, r: here.r + d.r };
      const k = ck(p.q, p.r);
      if (prev.has(k)) continue;
      if (k === goal) {
        const path = [p];
        for (let x = hk; x; x = prev.get(x)!) path.push(at.get(x)!);
        return path.reverse();
      }
      if (!free(k) || dist(p, from) + dist(p, to) > limit) continue;
      prev.set(k, hk);
      at.set(k, p);
      queue.push(p);
    }
  }
  return null;
}

/**
 * Keys and names: the start cluster's cells nearest its centre (ties by
 * growth order) take the old keys in order; every other cell gets
 * `g-<cluster>-<n>` or `neck-<id>-<n>` in creation order.
 */
function nameCells(
  cells: Map<string, Cell>,
  startCentre: AxialHex,
  legacy: readonly LegacySectorName[],
): void {
  const start = [...cells.values()].filter((c) => c.kind === 'start');
  const order = start
    .map((c, i) => ({ c, i, d: dist(c, startCentre) }))
    .sort((x, y) => x.d - y.d || x.i - y.i);
  order.forEach(({ c }, i) => {
    const old = legacy[i];
    if (old) {
      c.key = old.key;
      c.name = old.name;
    }
  });
  const serial = new Map<string, number>();
  for (const c of cells.values()) {
    if (c.key) continue;
    const tag = c.kind === 'neck' ? 'neck' : 'g';
    const n = (serial.get(`${tag}${c.group}`) ?? 0) + 1;
    serial.set(`${tag}${c.group}`, n);
    c.key = `${tag}-${c.group}-${n}`;
    c.name = `${c.kind === 'neck' ? 'Neck' : 'Cluster'} ${c.group} · ${n}`;
  }
}

/** Build the sector + route lists and stats. */
function assemble(
  seed: number,
  cells: Map<string, Cell>,
  edges: Set<string>,
  necks: number,
  clusters: number,
): ClusterMap {
  const nb = new Map<string, string[]>();
  for (const c of cells.values()) nb.set(c.key, []);
  const routes: Array<[string, string]> = [];
  for (const e of edges) {
    const [k1, k2] = e.split('|') as [string, string];
    const a = cells.get(k1)!.key;
    const b = cells.get(k2)!.key;
    nb.get(a)!.push(b);
    nb.get(b)!.push(a);
    routes.push(a < b ? [a, b] : [b, a]);
  }
  routes.sort((x, y) => (x[0] === y[0] ? (x[1] < y[1] ? -1 : 1) : x[0] < y[0] ? -1 : 1));
  const sectors: ClusterMapSector[] = [...cells.values()].map((c) => ({
    key: c.key,
    name: c.name,
    hex: { q: c.q, r: c.r },
    kind: c.kind,
    group: c.group,
    neighbours: nb.get(c.key)!,
  }));
  const { stats, chokeKeys } = clusterMapStats(sectors, routes, { clusters, necks });
  return { seed, sectors, routes, chokeKeys, stats };
}

/**
 * Today's sectors as legacy names for {@link generateClusterMap}: the start
 * sector first, then by hex distance from it on today's map (ties keep list
 * order), so the old core stays near the start cluster's centre.
 */
export function legacyNamesFrom(
  sectors: ReadonlyArray<{
    readonly key: string;
    readonly name: string;
    readonly hex: AxialHex;
    readonly features?: readonly string[];
    readonly asteroidConfigKey?: string;
  }>,
  startKey: string,
): LegacySectorName[] {
  const start = sectors.find((s) => s.key === startKey)?.hex ?? { q: 0, r: 0 };
  return sectors
    .map((s, i) => ({ s, i, d: s.key === startKey ? -1 : dist(s.hex, start) }))
    .sort((x, y) => x.d - y.d || x.i - y.i)
    .map(({ s }) => ({
      key: s.key,
      name: s.name,
      ...(s.features ? { features: s.features.filter((f) => f !== 'wrecks') } : {}),
      ...(s.asteroidConfigKey ? { asteroidConfigKey: s.asteroidConfigKey } : {}),
    }));
}
