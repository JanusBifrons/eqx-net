/**
 * NPC transit hubs (plan soft-leaping-truffle v4, phase H): the galaxy's
 * teleporter network. Pure and deterministic, so every room agrees on it.
 *
 * Each region has one hub, a `transit` base in one of its chokepoint sectors
 * (the core's hub sits in its first chokepoint by key). A hub's teleporters
 * are pre-paired with teleporters at other bases:
 *  - the region heart's main base (unless the hub IS in the heart),
 *  - up to two trade bases in the region, nearest first,
 *  - the backbone: every frontier hub links to the core hub.
 * Each link names its two ends (sector + base id). Both ends' bases grow a
 * teleporter tagged with the link id, and the two find each other at run time
 * by that id (the server's `findLinkTwin`).
 *
 * Built from the per-sector plans (`sectorBasePlan`) WITHOUT the links, so
 * there is no loop: the network depends on which bases trade, then each
 * sector's final plan adds its hub and its links.
 */
import { GALAXY_SECTORS, getSector } from '../galaxy/galaxy.js';
import { regionHeart } from '../galaxy/control.js';
import type { GalaxyBasePlan } from './galaxyBases.js';
import { GraphSearch, NodeGoal, type SearchGraph } from '../nav/search.js';

/** The base id of a sector's transit hub. */
export const TRANSIT_HUB_BASE_ID = 'hub';
/** How many trade bases a hub links to (nearest first). */
export const HUB_TRADE_LINKS = 2;

export interface LinkEnd {
  sector: string;
  baseId: string;
}

export interface TransitLink {
  /** Stable id, the same at both ends. */
  id: string;
  a: LinkEnd;
  b: LinkEnd;
}

export interface TransitNetwork {
  /** Hub sector per region id. */
  hubs: ReadonlyMap<string, string>;
  links: readonly TransitLink[];
}

/** A region border sector: one with a neighbour in another region. */
export function isChokepoint(key: string): boolean {
  const s = getSector(key);
  return s !== undefined && s.neighbours.some((n) => getSector(n)?.region !== s.region);
}

/** Hops between two sectors inside one region (Infinity if not connected). */
function regionHops(from: string, to: string): number {
  const region = getSector(from)?.region;
  if (region === undefined) return Infinity;
  const dist = new Map<string, number>([[from, 0]]);
  const queue = [from];
  while (queue.length > 0) {
    const k = queue.shift()!;
    if (k === to) return dist.get(k)!;
    for (const n of getSector(k)!.neighbours) {
      if (getSector(n)?.region !== region || dist.has(n)) continue;
      dist.set(n, dist.get(k)! + 1);
      queue.push(n);
    }
  }
  return Infinity;
}

export function linkId(a: LinkEnd, b: LinkEnd): string {
  const ka = `${a.sector}/${a.baseId}`;
  const kb = `${b.sector}/${b.baseId}`;
  return ka < kb ? `${ka}~${kb}` : `${kb}~${ka}`;
}

/** The far end of a link, seen from `here` (null if `here` isn't an end). */
export function otherEnd(link: TransitLink, here: LinkEnd): LinkEnd | null {
  if (link.a.sector === here.sector && link.a.baseId === here.baseId) return link.b;
  if (link.b.sector === here.sector && link.b.baseId === here.baseId) return link.a;
  return null;
}

/** Parse a link id back into its two ends. */
export function linkEnds(id: string): [LinkEnd, LinkEnd] | null {
  const parts = id.split('~');
  if (parts.length !== 2) return null;
  const ends = parts.map((p) => {
    const i = p.lastIndexOf('/');
    return { sector: p.slice(0, i), baseId: p.slice(i + 1) };
  });
  return [ends[0]!, ends[1]!];
}

/** Each region's sectors (galaxy order). */
function regionSectors(): Map<string, string[]> {
  const regions = new Map<string, string[]>();
  for (const s of GALAXY_SECTORS) {
    const list = regions.get(s.region) ?? [];
    list.push(s.key);
    regions.set(s.region, list);
  }
  return regions;
}

let HUBS: ReadonlyMap<string, string> | null = null;
/** Each region's transit hub sector: its first chokepoint by key, else its
 *  first sector by key. Pure (no base plans), so a sector's plan may ask
 *  whether it gets the hub (deck only 8: one base per pocket). */
export function transitHubs(): ReadonlyMap<string, string> {
  if (HUBS !== null) return HUBS;
  const hubs = new Map<string, string>();
  for (const [region, keys] of [...regionSectors()].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    const choke = keys.filter(isChokepoint).sort();
    hubs.set(region, choke[0] ?? [...keys].sort()[0]!);
  }
  HUBS = hubs;
  return hubs;
}

/**
 * Build the network from each sector's plan (without links). `plans` is the
 * per-sector base plan function, injected so this module stays free of a
 * circular import.
 */
export function buildTransitNetwork(plans: (sectorKey: string) => GalaxyBasePlan[]): TransitNetwork {
  const regions = regionSectors();
  const hubs = new Map(transitHubs());
  const core = GALAXY_SECTORS.find((s) => s.region === 'core')?.region ?? null;
  const links: TransitLink[] = [];
  const add = (a: LinkEnd, b: LinkEnd): void => {
    if (a.sector === b.sector) return;
    const id = linkId(a, b);
    if (!links.some((l) => l.id === id)) links.push({ id, a, b });
  };
  for (const [region, hubSector] of [...hubs].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    const hub: LinkEnd = { sector: hubSector, baseId: TRANSIT_HUB_BASE_ID };
    // The region heart's main base.
    add(hub, { sector: regionHeart(region), baseId: 'b0' });
    // Trade bases in the region, nearest first.
    const trades: Array<{ end: LinkEnd; hops: number }> = [];
    for (const key of regions.get(region) ?? []) {
      for (const p of plans(key)) {
        if (p.profile.role === 'trade') trades.push({ end: { sector: key, baseId: p.baseId }, hops: regionHops(hubSector, key) });
      }
    }
    trades.sort((x, y) => x.hops - y.hops || (x.end.sector < y.end.sector ? -1 : 1));
    for (const t of trades.slice(0, HUB_TRADE_LINKS)) add(hub, t.end);
    // The backbone.
    if (core !== null && region !== core) add(hub, { sector: hubs.get(core)!, baseId: TRANSIT_HUB_BASE_ID });
  }
  return { hubs, links };
}

/** What one ride on a transit link counts for in route length: half a galaxy
 *  hop (it is quick, but a hauler still docks, waits for the pad and pays). */
export const LINK_HOP_COST = 0.5;

/**
 * Route length between two sectors (in galaxy hops) when the transit links
 * can be ridden: each neighbour hop costs 1, each link `LINK_HOP_COST`.
 * Infinity when unreachable; 0 in the same sector. Pure (Dijkstra over the
 * ~21 sectors, so cheap enough to call at planning time).
 */
export function routeHops(from: string, to: string, network: TransitNetwork): number {
  if (from === to) return 0;
  const g = linkGraph(network);
  const a = g.index.get(from), b = g.index.get(to);
  if (a === undefined || b === undefined) return Infinity;
  routeGoal.target = b;
  return routeSearch.search(g, a, routeGoal) < 0 ? Infinity : routeSearch.cost(b);
}

/** Sectors with gate edges (cost 1) plus transit links (`LINK_HOP_COST`),
 *  one per network, built on first use. */
class LinkGraph implements SearchGraph {
  readonly index = new Map<string, number>();
  private readonly to: number[][] = [];
  private readonly w: number[][] = [];
  constructor(network: TransitNetwork) {
    GALAXY_SECTORS.forEach((s, i) => { this.index.set(s.key, i); this.to.push([]); this.w.push([]); });
    for (const s of GALAXY_SECTORS) {
      for (const n of s.neighbours) this.edge(s.key, n, 1);
    }
    for (const l of network.links) {
      this.edge(l.a.sector, l.b.sector, LINK_HOP_COST);
      this.edge(l.b.sector, l.a.sector, LINK_HOP_COST);
    }
  }
  get nodeCount(): number { return this.to.length; }
  edgeCount(i: number): number { return this.to[i]!.length; }
  edgeTo(i: number, k: number): number { return this.to[i]![k]!; }
  edgeCost(i: number, k: number): number { return this.w[i]![k]!; }
  private edge(from: string, to: string, cost: number): void {
    const a = this.index.get(from), b = this.index.get(to);
    if (a === undefined || b === undefined) return;
    this.to[a]!.push(b);
    this.w[a]!.push(cost);
  }
}

const linkGraphs = new WeakMap<TransitNetwork, LinkGraph>();
const routeSearch = new GraphSearch();
const routeGoal = new NodeGoal();

function linkGraph(network: TransitNetwork): LinkGraph {
  let g = linkGraphs.get(network);
  if (g === undefined) { g = new LinkGraph(network); linkGraphs.set(network, g); }
  return g;
}
