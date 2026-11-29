/**
 * The scale base is a real deck base: laid by the base generator's deck
 * layout (`layDeckBase` → `Builder`, which passes every placement through the
 * player's deck `placementRejection` and every link through the deck
 * `canConnect`, as `growDeck.test.ts` locks), so the A0 measurements measure
 * a base a player could build. Here: it is whole, connected, powered, fenced
 * when asked, deterministic, and refuses a size one deck cannot hold.
 */
import { describe, expect, it } from 'vitest';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { LATTICE_MAX_N, buildStructureLattice, latticeExtent } from './structureLattice.js';

const BOUGHT = new Set(['solar', 'battery', 'cargo_bay', 'turret']);

function check(n: number, fence: boolean): { total: number; reached: number; net: number; bought: number; pylons: number; gates: number } {
  const lat = buildStructureLattice({ n, seed: 7, fence });
  expect(lat.placements[0]!.kind).toBe('capital');
  const adj = new Map<number, number[]>();
  for (const [a, b] of lat.edges) {
    expect(a).toBeLessThan(lat.placements.length);
    expect(b).toBeLessThan(lat.placements.length);
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  }
  // Every structure but the roads (no cable) reachable from the Capital.
  const seen = new Set([0]);
  const q = [0];
  while (q.length) {
    for (const o of adj.get(q.pop()!) ?? []) if (!seen.has(o)) { seen.add(o); q.push(o); }
  }
  let net = 0, bought = 0, roads = 0;
  for (const p of lat.placements) {
    const k = getStructureKind(p.kind);
    net += k.powerOutput - k.powerConsumption;
    if (BOUGHT.has(p.kind)) bought++;
    if (p.kind === 'road') roads++;
  }
  return { total: lat.placements.length - roads, reached: seen.size, net, bought, pylons: lat.fencePylons, gates: lat.fenceGates };
}

describe('buildStructureLattice — a whole deck base', () => {
  it.each([1, 2, 30, 100, 400, LATTICE_MAX_N])('n=%i: every building laid, all connected, powered', (n) => {
    const r = check(n, false);
    expect(r.bought).toBe(n);
    expect(r.reached).toBe(r.total);
    expect(r.net).toBeGreaterThanOrEqual(0);
    expect(r.pylons).toBe(0);
  });

  it.each([1, 30, 100, 400, LATTICE_MAX_N])('n=%i with a fence: ringed with gates, tapped, powered', (n) => {
    const r = check(n, true);
    expect(r.bought).toBeGreaterThanOrEqual(n); // Solars added while a fence outdraws a tiny base
    expect(r.pylons).toBeGreaterThan(8);
    expect(r.gates).toBeGreaterThanOrEqual(2);
    expect(r.reached).toBe(r.total);
    expect(r.net).toBeGreaterThanOrEqual(0);
  });

  it('is deterministic per (n, seed)', () => {
    const a = buildStructureLattice({ n: 200, seed: 3, fence: true });
    const b = buildStructureLattice({ n: 200, seed: 3, fence: true });
    expect(a).toEqual(b);
  });

  it('refuses a base past one deck', () => {
    expect(() => buildStructureLattice({ n: LATTICE_MAX_N + 1, seed: 7 })).toThrow(/past one deck base/);
  });

  it('the extent covers every structure', () => {
    const lat = buildStructureLattice({ n: 60, seed: 3, fence: true });
    const e = latticeExtent(lat);
    for (const p of lat.placements) {
      expect(p.x).toBeGreaterThanOrEqual(e.x0);
      expect(p.x).toBeLessThanOrEqual(e.x1);
      expect(p.y).toBeGreaterThanOrEqual(e.y0);
      expect(p.y).toBeLessThanOrEqual(e.y1);
    }
  });
});
