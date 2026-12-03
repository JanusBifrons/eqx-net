import { describe, it, expect } from 'vitest';
import { GALAXY_SECTORS, getSector } from './galaxy.js';
import { sectorSites } from './sectorSites.js';
import { galaxyNebula, galaxyNebulaFullScan, isNebulaSector, NEBULA_SECTOR_SPACING, nebulaDensity, sectorGalaxyOrigin, sectorNebulaPeak } from './nebulaField.js';

const marked = GALAXY_SECTORS.filter((s) => s.features.includes('nebula')).map((s) => s.key);
const clear = GALAXY_SECTORS.filter((s) => !s.features.includes('nebula')).map((s) => s.key);

describe('nebula field (galaxy-placed nebulae)', () => {
  it('every nebula-marked sector is deep at its centre; the galaxy has some', () => {
    expect(marked.length).toBeGreaterThan(0);
    for (const k of marked) {
      expect(isNebulaSector(k)).toBe(true);
      expect(nebulaDensity(k, 0, 0), k).toBeGreaterThan(0.95);
    }
  });

  it('sectors with no nebula mark are clear everywhere (no fly-through cloud)', () => {
    for (const k of clear) expect(sectorNebulaPeak(k), k).toBe(0);
  });

  it('is continuous across a shared edge: the midpoint is the same point seen from both sides', () => {
    for (const k of marked) {
      const a = getSector(k)!, oa = sectorGalaxyOrigin(k)!;
      for (const nk of a.neighbours.filter((n) => isNebulaSector(n))) {
        const ob = sectorGalaxyOrigin(nk)!;
        const dx = ob.x - oa.x, dy = ob.y - oa.y;
        expect(Math.hypot(dx, dy)).toBeCloseTo(NEBULA_SECTOR_SPACING, 0);
        expect(nebulaDensity(k, dx / 2, dy / 2)).toBeCloseTo(nebulaDensity(nk, -dx / 2, -dy / 2), 9);
      }
    }
  });

  it('uses game axes: a neighbour lies the way its gate points (Y up)', () => {
    const k = marked[0]!;
    const o = sectorGalaxyOrigin(k)!;
    for (const g of sectorSites(k).filter((s) => s.kind === 'gate')) {
      const n = sectorGalaxyOrigin(g.neighbour!)!;
      const toward = Math.atan2(n.y - o.y, n.x - o.x), gate = Math.atan2(g.y, g.x);
      expect(Math.abs(Math.atan2(Math.sin(toward - gate), Math.cos(toward - gate)))).toBeLessThan(0.01);
    }
  });

  it('joined clouds: between two touching nebula sectors stays thick; toward open space it thins', () => {
    const pair = marked.flatMap((k) => getSector(k)!.neighbours.filter((n) => isNebulaSector(n)).map((n) => [k, n] as const))[0];
    expect(pair, 'the galaxy has touching nebula marks').toBeDefined();
    const [k, n] = pair!;
    const oa = sectorGalaxyOrigin(k)!, ob = sectorGalaxyOrigin(n)!;
    const between = galaxyNebula((oa.x + ob.x) / 2, (oa.y + ob.y) / 2);
    expect(between).toBeGreaterThan(0.75);
    const open = getSector(k)!.neighbours.find((m) => !isNebulaSector(m));
    if (open) {
      const oc = sectorGalaxyOrigin(open)!;
      expect(galaxyNebula((oa.x + oc.x) / 2, (oa.y + oc.y) / 2)).toBeLessThan(between - 0.15);
    }
  });

  it('a nebula sector has a nebula peak; off-galaxy keys are clear', () => {
    for (const k of marked) expect(sectorNebulaPeak(k)).toBeGreaterThan(0.95);
    expect(nebulaDensity('test-sector-fast', 0, 0)).toBe(0);
    expect(sectorNebulaPeak('nowhere')).toBe(0);
  });

  it('thinning (future gas extractors): thinner the more is taken, never empty, only inside the circle', () => {
    const k = marked[0]!;
    const full = nebulaDensity(k, 0, 0);
    const some = nebulaDensity(k, 0, 0, [{ x: 0, y: 0, r: 20_000, taken: 1 }]);
    const lots = nebulaDensity(k, 0, 0, [{ x: 0, y: 0, r: 20_000, taken: 8 }]);
    expect(some).toBeLessThan(full);
    expect(lots).toBeLessThan(some);
    expect(lots).toBeGreaterThan(0);
    expect(nebulaDensity(k, 30_000, 0, [{ x: 0, y: 0, r: 20_000, taken: 8 }])).toBe(nebulaDensity(k, 30_000, 0));
  });

  it('allocates nothing per query', () => {
    const k = marked[0]!;
    const gc = (globalThis as { gc?: () => void }).gc;
    if (!gc) return; // counted under `pnpm test:gc`
    let s = 0;
    for (let i = 0; i < 1000; i++) s += nebulaDensity(k, i, -i);
    gc(); const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 200_000; i++) s += nebulaDensity(k, i * 3, -i);
    gc();
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(64 * 1024);
    expect(s).toBeGreaterThan(0);
  });

  it('the look-up grid gives the same depth as scanning every nebula, anywhere on the map', () => {
    const os = GALAXY_SECTORS.map((s) => sectorGalaxyOrigin(s.key)!);
    const pad = 2 * NEBULA_SECTOR_SPACING;
    const minX = Math.min(...os.map((o) => o.x)) - pad, maxX = Math.max(...os.map((o) => o.x)) + pad;
    const minY = Math.min(...os.map((o) => o.y)) - pad, maxY = Math.max(...os.map((o) => o.y)) + pad;
    const step = NEBULA_SECTOR_SPACING / 7.3; // off-grid so samples land on cell edges and between them
    let deep = 0;
    for (let x = minX; x <= maxX; x += step) {
      for (let y = minY; y <= maxY; y += step) {
        const want = galaxyNebulaFullScan(x, y);
        if (want > 0) deep++;
        expect(galaxyNebula(x, y)).toBeCloseTo(want, 12);
      }
    }
    expect(deep).toBeGreaterThan(0);
    for (const o of os) {
      for (const [dx, dy] of [[0, 0], [NEBULA_SECTOR_SPACING / 2, 0], [0, -NEBULA_SECTOR_SPACING / 2]] as const) {
        expect(galaxyNebula(o.x + dx, o.y + dy)).toBeCloseTo(galaxyNebulaFullScan(o.x + dx, o.y + dy), 12);
      }
    }
  });
});
