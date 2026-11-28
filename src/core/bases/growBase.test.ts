/**
 * D1 (plan soft-leaping-truffle v3) — every generated base is buildable under
 * the REAL rules (placementRejection + canConnect, the server's own), fully
 * connected, powered, inside its tier's budget, and runs only part of the
 * production chain (no base runs all four stages).
 */
import { describe, expect, it } from 'vitest';
import { getStructureKind, isConnectorKind, structureHalfExtents } from '../../shared-types/structureKinds.js';
import { canConnect, type GridNode } from '../structures/Grid.js';
import { Connection } from '../structures/Connection.js';
import { makeCableSocketPick } from '../structures/cableCurve.js';
import { keepClearBox, placementRejection } from '../structures/placementRules.js';
import { isShieldEmitterKind } from '../structures/gateGeometry.js';
import { GALAXY_SECTORS } from '../galaxy/galaxy.js';
import { BASE_ROLES, baseProfileFor, contextForSector, type BaseProfile, type BaseRole, type BaseTier } from './baseProfile.js';
import { TIER_MAX_STRUCTURES, TURRET_KINDS, growBase, type GrownBase } from './growBase.js';
import { galaxyBasePlan } from './galaxyBases.js';

function node(id: string, kind: string, x: number, y: number, rot = 0): GridNode {
  const k = getStructureKind(kind);
  const { hw, hh } = structureHalfExtents(kind, rot);
  return {
    id, kind, x, y, rot: (rot * Math.PI) / 180, radius: k.radius, halfW: hw, halfH: hh, isHub: k.isHub,
    isCapital: kind === 'capital', isConnector: isConnectorKind(kind), isShieldPylon: isShieldEmitterKind(kind),
    maxConnections: k.maxConnections, connectionRange: k.connectionRange,
    powerOutput: k.powerOutput, powerConsumption: k.powerConsumption, isConstructed: true,
  };
}

const verifyPick = makeCableSocketPick();

/** Re-check a generated base against the real rules, independently. */
function verify(b: GrownBase): { reached: number } {
  const nodes = new Map<string, GridNode>();
  const placed: Array<{ x: number; y: number; radius: number; halfW: number; halfH: number; kind: string; rot: number }> = [];
  b.placements.forEach((p, i) => {
    expect(placementRejection(p.kind, p.x, p.y, placed, null, p.rot ?? 0), `placement ${i} ${p.kind}`).toBeNull();
    const nd = node('s' + i, p.kind, p.x, p.y, p.rot ?? 0);
    placed.push({ x: p.x, y: p.y, radius: nd.radius, halfW: nd.halfW!, halfH: nd.halfH!, kind: p.kind, rot: p.rot ?? 0 });
    nodes.set(nd.id, nd);
  });
  const adj = new Map<string, Connection[]>();
  let cid = 0;
  for (const [a, c] of b.edges) {
    const na = nodes.get('s' + a)!, nc = nodes.get('s' + c)!;
    // The picked sockets are stored, so a connector's held sockets count
    // (one cable per socket, at most six).
    expect(canConnect(na, nc, adj, nodes, undefined, verifyPick), `edge ${a}-${c}`).toEqual({ ok: true });
    const con = new Connection(cid++, na.id, nc.id, 1, verifyPick.a, verifyPick.b);
    (adj.get(na.id) ?? adj.set(na.id, []).get(na.id)!).push(con);
    (adj.get(nc.id) ?? adj.set(nc.id, []).get(nc.id)!).push(con);
  }
  const seen = new Set(['s0']);
  const q = ['s0'];
  while (q.length) {
    const id = q.pop()!;
    for (const c of adj.get(id) ?? []) {
      const o = c.getOtherNode(id)!;
      if (!seen.has(o)) { seen.add(o); q.push(o); }
    }
  }
  return { reached: seen.size };
}

function profile(tier: BaseTier, role: BaseRole, fenced = true): BaseProfile {
  const wealth = { outpost: 5_000, settlement: 16_000, stronghold: 50_000, citadel: 120_000 }[tier];
  return { tier, role, ownerFaction: 'traders', wealth, levelCap: tier === 'citadel' ? 5 : 2, fenced };
}

describe('growBase — valid under the real building rules', () => {
  for (const tier of ['outpost', 'settlement', 'stronghold', 'citadel'] as const) {
    for (const role of BASE_ROLES) {
      if (role === 'assembly' && (tier === 'outpost' || tier === 'settlement')) continue;
      it(`${tier} ${role}: legal, connected, powered, within budget, part of the chain`, () => {
        const b = growBase(profile(tier, role), 1234, ['asteroid', 'nebula', 'minerals']);
        const { reached } = verify(b);
        expect(reached, 'every structure reachable from the Capital').toBe(b.placements.length);
        expect(b.netPower).toBeGreaterThanOrEqual(0);
        expect(b.placements.length).toBeLessThanOrEqual(TIER_MAX_STRUCTURES[tier]);
        expect(b.stages.length).toBeLessThan(4);
        if (tier === 'outpost') expect(b.stages.length).toBeLessThanOrEqual(2);
        expect(b.placements.filter((p) => ['deep_core_rig', 'ore_processing_complex', 'assembly_plant'].includes(p.kind)).length).toBeLessThanOrEqual(1);
        // (A military base trades nothing, so it has no dock.)
        if (role !== 'trade' && role !== 'military') expect(b.placements.some((p) => p.kind === 'freight_dock'), 'a dock').toBe(true);
      });
    }
  }

  it('fenced bases get a closed ring with a gate on each side', () => {
    const b = growBase(profile('settlement', 'refinery'), 7, ['minerals']);
    expect(b.fenceGates).toBe(4);
    expect(b.fencePylons).toBeGreaterThan(8);
    expect(verify(b).reached).toBe(b.placements.length);
  });

  it('is deterministic per seed, and different seeds differ', () => {
    const p = profile('settlement', 'workshop');
    expect(growBase(p, 5)).toEqual(growBase(p, 5));
    const kinds = (s: number) => growBase(p, s).placements.map((x) => x.kind).join();
    const distinct = new Set([1, 2, 3, 4, 5, 6].map(kinds));
    expect(distinct.size).toBeGreaterThan(1);
  });

  it('more wealth never builds a smaller base', () => {
    const lo = growBase({ ...profile('settlement', 'refinery'), wealth: 8_000 }, 3, ['minerals']);
    const hi = growBase({ ...profile('settlement', 'refinery'), wealth: 20_000 }, 3, ['minerals']);
    expect(hi.placements.length).toBeGreaterThanOrEqual(lo.placements.length);
  });

  it('role character: mining bases are mostly extractors, trade hubs mostly storage', () => {
    const mine = growBase(profile('settlement', 'mining'), 9, ['asteroid']);
    const trade = growBase(profile('settlement', 'trade'), 9, ['station']);
    const count = (b: GrownBase, kinds: string[]) => b.placements.filter((p) => kinds.includes(p.kind)).length;
    expect(count(mine, ['miner', 'gas_collector'])).toBeGreaterThan(count(mine, ['smelter', 'fabricator', 'cargo_bay']));
    expect(count(trade, ['cargo_bay', 'freight_dock'])).toBeGreaterThan(5);
  });

  it("a fenced base's turrets stand OUTSIDE its fence (a fence blocks its owner's own fire), still on the grid", () => {
    const TURRETS = [...TURRET_KINDS] as string[];
    for (const tier of ['outpost', 'settlement', 'stronghold', 'citadel'] as const) {
      for (const seed of [1, 7, 42, 99]) {
        const b = growBase(profile(tier, 'refinery', true), seed, ['minerals']);
        const fence = b.placements.filter((p) => p.kind === 'shield_pylon' || p.kind === 'shield_gate');
        expect(fence.length, `${tier}/${seed} fenced`).toBeGreaterThan(0);
        const fx = Math.max(...fence.map((p) => Math.abs(p.x)));
        const fy = Math.max(...fence.map((p) => Math.abs(p.y)));
        const turrets = b.placements.filter((p) => TURRETS.includes(p.kind));
        expect(turrets.length, `${tier}/${seed} keeps its defence`).toBeGreaterThan(0);
        for (const t of turrets) {
          expect(Math.abs(t.x) > fx || Math.abs(t.y) > fy, `${tier}/${seed} turret at (${t.x}, ${t.y}) is inside the fence`).toBe(true);
        }
        // Every structure (the bastions included) still connects to the Capital.
        expect(verify(b).reached).toBe(b.placements.length);
      }
    }
  });

  it('strongholds and citadels mine their approaches; small bases do not', () => {
    const has = (tier: 'outpost' | 'settlement' | 'stronghold' | 'citadel') =>
      growBase(profile(tier, 'manufactory'), 7, ['asteroid']).placements.filter((p) => p.kind === 'mine_layer').length;
    expect(has('outpost')).toBe(0);
    expect(has('settlement')).toBe(0);
    expect(has('stronghold')).toBeGreaterThanOrEqual(1);
    expect(has('citadel')).toBeGreaterThanOrEqual(1);
  });

  it('a colony is a habitat station: housing dominates, and it runs the residents\' upkeep', () => {
    const city = growBase(profile('settlement', 'colony'), 9, ['station']);
    const count = (kinds: string[]) => city.placements.filter((p) => kinds.includes(p.kind)).length;
    expect(count(['habitat_module', 'tower_module'])).toBeGreaterThan(count(['smelter', 'refinery', 'fabricator', 'miner']));
    expect(count(['tower_module'])).toBeGreaterThan(0);
    for (const p of city.placements) {
      if (p.kind === 'habitat_module') expect(p.recipe).toBe('habitat_upkeep');
      if (p.kind === 'tower_module') expect(p.recipe).toBe('tower_upkeep');
    }
  });

  // structure-shapes S9: the freight dock is the only landing-pad kind (the
  // Capital takes cargo by hover drop, no pad), so only docks are checked.
  it("no structure stands on a freight dock's landing pad, and the Capital has none, across many seeds", () => {
    let docks = 0;
    let capitals = 0;
    for (const tier of ['outpost', 'settlement', 'stronghold', 'citadel'] as const) {
      for (const role of ['trade', 'mining', 'refinery', 'colony', 'transit'] as const) {
        for (let seed = 1; seed <= 12; seed++) {
          const b = growBase(profile(tier, role, seed % 2 === 0), seed * 977 + 13, ['asteroid', 'nebula', 'minerals']);
          b.placements.forEach((d, di) => {
            if (d.kind === 'capital') { capitals++; expect(keepClearBox(d.kind, d.x, d.y, d.rot ?? 0)).toBeNull(); return; }
            if (d.kind !== 'freight_dock') return;
            docks++;
            const pad = { ...keepClearBox(d.kind, d.x, d.y, d.rot ?? 0)! };
            b.placements.forEach((o, oi) => {
              if (oi === di) return;
              const { hw, hh } = structureHalfExtents(o.kind, o.rot ?? 0);
              const hit = Math.abs(o.x - pad.x) < hw + pad.hw && Math.abs(o.y - pad.y) < hh + pad.hh;
              expect(hit, `${tier} ${role} seed ${seed}: ${o.kind} #${oi} on ${d.kind} #${di} pad`).toBe(false);
            });
          });
        }
      }
    }
    expect(docks).toBeGreaterThan(50);
    expect(capitals).toBe(4 * 5 * 12);
  });

  it('every galaxy sector grows a valid base (sweep)', () => {
    for (const s of GALAXY_SECTORS) {
      const ctx = contextForSector(s.key);
      for (let seed = 1; seed <= 3; seed++) {
        const p = baseProfileFor(ctx, seed * 31 + 7);
        const b = growBase(p, seed, s.features);
        expect(verify(b).reached, `${s.key} seed ${seed}`).toBe(b.placements.length);
        expect(b.netPower, `${s.key} seed ${seed} power`).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('growBase — coastal defences (plan coastal-defences)', () => {
  const guns = (b: GrownBase) => b.placements.filter((p) => TURRET_KINDS.has(p.kind));
  const has = (b: GrownBase, kind: string) => b.placements.some((p) => p.kind === kind);

  it('defence grows with tier: outposts a light turret, settlements 5" mounts, strongholds a coastal gun, citadels a 16"', () => {
    for (const seed of [1, 7, 42, 99]) {
      const out = growBase(profile('outpost', 'refinery'), seed, ['minerals']);
      expect(guns(out).length, `outpost/${seed}`).toBeGreaterThan(0);
      expect(guns(out).every((g) => ['turret', 'laser_bolt_turret', 'aa_quad_40mm'].includes(g.kind)), `outpost/${seed} light guns only`).toBe(true);
      expect(has(growBase(profile('settlement', 'refinery'), seed, ['minerals']), 'dp_mount_5in'), `settlement/${seed}`).toBe(true);
      const sh = growBase(profile('stronghold', 'refinery'), seed, ['minerals']);
      expect(has(sh, 'coastal_casemate_8in') || has(sh, 'coastal_turret_11in'), `stronghold/${seed}`).toBe(true);
      expect(has(growBase(profile('citadel', 'refinery'), seed, ['minerals']), 'coastal_barbette_16in'), `citadel/${seed}`).toBe(true);
    }
  });

  it('a gun that fires through an arc faces out from the base', () => {
    for (const seed of [1, 7, 42, 99]) {
      for (const fenced of [true, false]) {
        const b = growBase(profile('citadel', 'refinery', fenced), seed, ['minerals']);
        for (const g of guns(b)) {
          const m = getStructureKind(g.kind).mounts![0]!;
          if (m.arcMax - m.arcMin >= 2 * Math.PI - 1e-6) continue;
          // Facing (rotation 0 = +y, game convention) points away from the Capital.
          const a = ((g.rot ?? 0) * Math.PI) / 180;
          const fx = -Math.sin(a), fy = Math.cos(a);
          expect(fx * g.x + fy * g.y, `${g.kind} at ${g.x},${g.y} rot ${g.rot}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it('the defence mix is deterministic per seed', () => {
    const a = guns(growBase(profile('citadel', 'military'), 11, [])).map((g) => `${g.kind}@${g.x},${g.y},${g.rot ?? 0}`);
    const b = guns(growBase(profile('citadel', 'military'), 11, [])).map((g) => `${g.kind}@${g.x},${g.y},${g.rot ?? 0}`);
    expect(a).toEqual(b);
  });
});

describe('growBase — minimum cable length (owner: keep buildings apart)', () => {
  it('every galaxy base links every building, and a fenced one keeps its reserve batteries', () => {
    // A leaf stands linkGap (>= MIN_CABLE_LENGTH, box edge to edge) off its connector; a row
    // whose spine relay lands on the row line moves out instead of failing
    // (it once dropped two batteries from three military bases).
    for (const s of GALAXY_SECTORS) {
      for (const p of galaxyBasePlan(s.key)) {
        const b = growBase(p.profile, p.seed, s.features);
        expect(verify(b).reached, `${s.key}/${p.baseId}`).toBe(b.placements.length);
        if (!p.profile.fenced) continue;
        const bank = b.placements.some((q) => q.kind === 'battery_bank');
        const bats = b.placements.filter((q) => q.kind === 'battery').length;
        // (a garrison settlement banks four: the case that once lost two)
        const want = p.profile.role === 'military' && p.profile.tier === 'settlement' ? 4 : 3;
        expect(bank || bats >= want, `${s.key}/${p.baseId} batteries ${bats}`).toBe(true);
      }
    }
  });
});

// S4 (structure shapes): a live option-B kind's footprint is its parts box
// (`structureHalfExtents`), bigger than the catalogue box. The rows layout
// spaced leaves by the catalogue box, so a Miner overlapped its connector in
// every slot and the 64-try loop ran for ~20 s on the server's main thread
// (thornfield/b1 at boot) before giving up.
describe('row bases leave room for the real footprint', () => {
  it('every galaxy mining base grows as many Miners in rows as on the deck', () => {
    const miners = (g: GrownBase): number => g.placements.filter((q) => q.kind === 'miner').length;
    let any = 0;
    for (const s of GALAXY_SECTORS) {
      for (const p of galaxyBasePlan(s.key)) {
        if (p.profile.role !== 'mining') continue;
        const want = miners(growBase(p.profile, p.seed, s.features ?? [], { deck: true }));
        expect(miners(growBase(p.profile, p.seed, s.features ?? [])), `${s.key}/${p.baseId}`).toBe(want);
        any += want;
      }
    }
    expect(any).toBeGreaterThan(0);
  });
});
