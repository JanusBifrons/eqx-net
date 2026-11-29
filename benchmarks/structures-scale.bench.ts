/**
 * A0 — core structure-grid cost at base scale (plan soft-leaping-truffle v2).
 *
 * Runs the zone-pure Grid over the rule-valid scale base (one fenced deck
 * base, `structureLattice.ts`: citadel-size 270 buildings ≈ 442 structures,
 * sector-max 600 ≈ 851) to measure the parts of the 1 Hz grid
 * pulse that scale with N:
 *  - `Grid.rebuild` (connected components; runs on every topology change);
 *  - an UNCACHED `Grid.route` capital → farthest node (A* with the linear
 *    open-set scan; the cache is wiped by every topology change);
 *  - a placement legality sweep: `canConnect` of one new node against all N
 *    (what `autoConnectStructure` does on every player placement).
 * The room-level costs (pulse, turret tick, slice rebuild, wire bytes) are
 * measured on a real SectorRoom by tests/integration/sectorRoom/
 * structureScale.measure.test.ts.
 *
 * Module-level setup only (vitest 2.1 bench skips beforeAll — README).
 */
import { bench, describe } from 'vitest';
import { getStructureKind } from '../src/shared-types/structureKinds.js';
import { Grid, canConnect, type GridNode } from '../src/core/structures/Grid.js';
import { Connection } from '../src/core/structures/Connection.js';
import { buildStructureLattice } from '../src/core/structures/structureLattice.js';
import {
  CABLE_BLOCK_STATS, CABLE_CURVE_FLOATS, flattenCableCurve, isCablePolylineBlocked, makeCableBox,
  type CableEnd,
} from '../src/core/structures/cableCurve.js';

interface Built {
  nodes: Map<string, GridNode>;
  adj: Map<string, Connection[]>;
  far: string;
}

function build(n: number): Built {
  const lat = buildStructureLattice({ n, seed: 7, fence: true });
  const nodes = new Map<string, GridNode>();
  lat.placements.forEach((p, i) => {
    const k = getStructureKind(p.kind);
    nodes.set('s' + i, {
      id: 's' + i, kind: p.kind, x: p.x, y: p.y, rot: ((p.rot ?? 0) * Math.PI) / 180, radius: k.radius, isHub: k.isHub,
      isCapital: p.kind === 'capital', isConnector: p.kind === 'connector', isShieldPylon: p.kind === 'shield_pylon',
      maxConnections: k.maxConnections, connectionRange: k.connectionRange,
      powerOutput: k.powerOutput, powerConsumption: k.powerConsumption, isConstructed: true,
    });
  });
  const adj = new Map<string, Connection[]>();
  let cid = 0;
  for (const [a, b] of lat.edges) {
    const c = new Connection(cid++, 's' + a, 's' + b, 1);
    (adj.get(c.aId) ?? adj.set(c.aId, []).get(c.aId)!).push(c);
    (adj.get(c.bId) ?? adj.set(c.bId, []).get(c.bId)!).push(c);
  }
  // Farthest cabled node from the capital (route worst case; a road has no cable).
  let far = 's0', best = 0;
  for (const nd of nodes.values()) {
    if (!adj.has(nd.id)) continue;
    const d = Math.hypot(nd.x, nd.y);
    if (d > best) { best = d; far = nd.id; }
  }
  return { nodes, adj, far };
}

const citadel = build(270);
const sectorMax = build(600);

function suite(label: string, b: Built): void {
  describe(`structure grid — ${label} (${b.nodes.size} structures)`, () => {
    const grid = new Grid();
    grid.rebuild(b.nodes, b.adj);
    bench('Grid.rebuild (components)', () => {
      grid.rebuild(b.nodes, b.adj);
    });
    bench('Grid.route capital → farthest, uncached', () => {
      grid.rebuild(b.nodes, b.adj); // wipes the route cache, as a topology change does
      grid.route('s0', b.far);
    });
    const probe: GridNode = { ...b.nodes.get('s1')!, id: 'probe', x: 30, y: 210 };
    bench('placement sweep: canConnect(new, all N)', () => {
      let ok = 0;
      for (const other of b.nodes.values()) if (canConnect(probe, other, b.adj, b.nodes).ok) ok++;
      if (ok < 0) throw new Error('unreachable');
    });
    // 0d slice 3: the build preview's per-frame cable test. One socket-to-socket
    // curve from the probe to each of its 16 nearest nodes, each tested against
    // all N (what the preview's canConnect will do every frame once it uses the
    // curve). Sockets face each other along the centre line; the probe end is a
    // connector (short tail). The narrow-phase count is printed once (print-only:
    // not yet calibrated on CI).
    const near = [...b.nodes.values()]
      .sort((p, q) => Math.hypot(p.x - probe.x, p.y - probe.y) - Math.hypot(q.x - probe.x, q.y - probe.y))
      .slice(0, 16);
    const poly = new Float64Array(CABLE_CURVE_FLOATS);
    const box = makeCableBox();
    const sa: CableEnd = { x: 0, y: 0, nx: 0, ny: 0 };
    const sb: CableEnd = { x: 0, y: 0, nx: 0, ny: 0 };
    const ma = sa as { x: number; y: number; nx: number; ny: number };
    const mb = sb as { x: number; y: number; nx: number; ny: number };
    const curveSweep = (): number => {
      let blocked = 0;
      for (const other of near) {
        const dx = other.x - probe.x, dy = other.y - probe.y, d = Math.hypot(dx, dy) || 1;
        const ux = dx / d, uy = dy / d;
        ma.x = probe.x + ux * probe.radius; ma.y = probe.y + uy * probe.radius; ma.nx = ux; ma.ny = uy;
        mb.x = other.x - ux * other.radius; mb.y = other.y - uy * other.radius; mb.nx = -ux; mb.ny = -uy;
        flattenCableCurve(sa, true, sb, false, poly, box);
        if (isCablePolylineBlocked(probe, other, poly, box, b.nodes)) blocked++;
      }
      return blocked;
    };
    CABLE_BLOCK_STATS.narrow = 0;
    const blocked0 = curveSweep();
    console.log(`[cable-curve] ${label}: 16 curves vs ${b.nodes.size} nodes, blocked=${blocked0}, narrow tests=${CABLE_BLOCK_STATS.narrow}`);
    bench('preview cable sweep: flatten + block, 16 nearest vs all N', () => {
      if (curveSweep() < 0) throw new Error('unreachable');
    });
  });
}

suite('citadel', citadel);
suite('sector max', sectorMax);

// A1 — turret targeting, old vs new in the SAME run (relative numbers cancel
// host load). The citadel has 44 turrets; the sector holds ~750 swarm entities
// (448 structures + 300 drones). Old: each turret scans every entity. New:
// one grid rebuild over the targetable drones, then a local query per turret.
import { NearestPointGrid } from '../src/core/spatial/NearestPointGrid.js';

const ENT = 750;
const ex = new Float64Array(ENT), ey = new Float64Array(ENT), ekind = new Uint8Array(ENT);
for (let i = 0; i < ENT; i++) {
  ex[i] = ((i * 7919) % 12_000) - 6000;
  ey[i] = ((i * 104_729) % 12_000) - 6000;
  ekind[i] = i < 300 ? 1 : 2; // 300 drones, the rest structures
}
const turrets: Array<[number, number]> = [];
for (let t = 0; t < 44; t++) turrets.push([((t * 331) % 4600) - 2300, ((t * 577) % 4600) - 2300]);
const tgrid = new NearestPointGrid(512, 10_000, 1024);

describe('turret targeting — 44 turrets, 750 entities (300 drones)', () => {
  bench('old: linear scan per turret', () => {
    let sink = 0;
    for (const [tx, ty] of turrets) {
      let best = -1, bestD2 = 900 * 900;
      for (let i = 0; i < ENT; i++) {
        if (ekind[i] !== 1) continue;
        const dx = ex[i]! - tx, dy = ey[i]! - ty, d2 = dx * dx + dy * dy;
        if (d2 <= bestD2) { bestD2 = d2; best = i; }
      }
      sink += best;
    }
    if (sink === -1e9) throw new Error('unreachable');
  });
  bench('new: grid rebuild + query per turret', () => {
    tgrid.reset();
    for (let i = 0; i < ENT; i++) if (ekind[i] === 1) tgrid.add(ex[i]!, ey[i]!);
    tgrid.build();
    let sink = 0;
    for (const [tx, ty] of turrets) sink += tgrid.nearest(tx, ty, 900);
    if (sink === -1e9) throw new Error('unreachable');
  });
});

// P2b (plan soft-leaping-truffle v3) — the production pass at a citadel with
// 60 processors and 20 storages. Budget: ≤ 0.3 ms per pulse. Measured on the
// dev box: 0.047 ms mean, 0.25 ms p99 (2026-11-01).
import { ProductionSubsystem } from '../src/server/structures/ProductionSubsystem.js';
import type { StructureRecord, StructureRegistry } from '../src/server/structures/StructureRegistry.js';

describe('production pass (P2b)', () => {
  const mk = (id: string, kind: StructureRecord['kind'], over: Partial<StructureRecord> = {}): StructureRecord => ({
    id, owner: 'a', kind, subtypeIndex: 0, x: 0, y: 0, radius: 10, isConstructed: true,
    constructionProgress: 0, constructionCost: 0, isDeconstructing: false, minerals: 0, storedPower: 0, ...over,
  });
  const recs: StructureRecord[] = [mk('cap', 'capital', { minerals: 1e12 })];
  // Minerals come from the Capital bank; outputs go into the holds, which are
  // emptied every 500 pulses so storage never fills (a full network would make
  // every processor "blocked" and measure the retry path instead).
  for (let i = 0; i < 20; i++) recs.push(mk(`bay${i}`, 'cargo_bay', { hold: { goods: {}, blueprints: [] } }));
  for (let i = 0; i < 60; i++) recs.push(mk(`s${i}`, 'smelter'));
  const byId = new Map(recs.map((r) => [r.id, r]));
  const ids = recs.map((r) => r.id);
  const registry = { all: () => byId.values(), get: (id: string) => byId.get(id) } as unknown as StructureRegistry;
  const prod = new ProductionSubsystem({ registry, powered: () => true, componentOf: () => ids });
  let n = 0;
  bench('60 processors, 20 storages: one pulse', () => {
    if (++n % 500 === 0) for (const r of recs) if (r.hold) r.hold.goods = {};
    prod.pulse();
  });
});
