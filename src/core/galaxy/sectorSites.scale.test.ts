/**
 * Bigger sectors Z1: the solar space scale (`SOLAR_SPACE_SCALE`). At 1 the
 * pocket layout is exactly today's; at 10 the pockets spread ×10 while each
 * pocket (kind, id, radius) and the cut asteroid field stay as they are.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { GALAXY_SECTORS } from './galaxy.js';
import { sectorSites, solarPocketSpacing, type SectorSite } from './sectorSites.js';
import { SLICED } from '../terrain/fieldLayout.js';

const brief = (sites: SectorSite[]): string[] =>
  sites.map((s) => `${s.id} ${s.x},${s.y} r${s.r}${s.wreckCentre ? ' wreck' : ''}`);

describe('solar space scale 1 (today)', () => {
  it('keeps the spacing numbers authored at ±200 km', () => {
    expect(solarPocketSpacing(1)).toEqual({
      halfExtent: 200_000, minGap: 50_000, maxGap: 150_000, gateRadius: 170_000, bandInner: 60_000, bandSpan: 80_000,
    });
  });

  it('locks today\'s layout (sol-prime, lyra-fringe, thornfield, ashfront)', () => {
    expect(brief(sectorSites('sol-prime', 1))).toMatchInlineSnapshot(`
      [
        "home 0,0 r18000",
        "gate:andromeda-rim 170000,0 r3000",
        "gate:cygnus-arm -170000,0 r3000",
        "gate:thornfield 85000,147224 r3000",
        "gate:vega-reach 85000,-147224 r3000",
        "belt:0 96626,80499 r4000",
        "belt:1 -79761,-48942 r4000",
        "base:0 -24788,68354 r18000",
        "combat:0 117747,-59927 r3000 wreck",
      ]
    `);
    expect(brief(sectorSites('lyra-fringe', 1))).toMatchInlineSnapshot(`
      [
        "home 0,0 r18000",
        "gate:vega-reach 170000,0 r3000",
        "gate:tideglass -170000,0 r3000",
        "gate:kepler-spur 85000,-147224 r3000",
        "belt:0 -63854,69139 r4000",
        "belt:1 107537,-65722 r4000",
        "base:0 -6458,-86989 r18000",
        "combat:0 99828,76479 r3000",
      ]
    `);
    expect(brief(sectorSites('thornfield', 1))).toMatchInlineSnapshot(`
      [
        "home 0,0 r18000",
        "gate:andromeda-rim 85000,-147224 r3000",
        "gate:scoria-drift -85000,147224 r3000",
        "gate:greenfall 170000,0 r3000",
        "gate:emerald-span 85000,147224 r3000",
        "gate:sol-prime -85000,-147224 r3000",
        "belt:0 114142,57814 r4000",
        "belt:1 5942,96374 r4000",
        "base:0 -96597,21191 r18000",
        "combat:0 97314,-81459 r3000 wreck",
      ]
    `);
    expect(brief(sectorSites('ashfront', 1))).toMatchInlineSnapshot(`
      [
        "home 0,0 r18000",
        "gate:verdance 170000,0 r3000",
        "gate:tideglass 85000,147224 r3000",
        "belt:0 43484,-52780 r4000",
        "base:0 55900,40950 r18000",
        "combat:0 117754,-46452 r3000",
      ]
    `);
  });
});

describe('solar space scale 10 (bigger sectors)', () => {
  it('spreads every pocket ×10; kinds, ids and radii unchanged', () => {
    for (const sector of GALAXY_SECTORS) {
      const one = sectorSites(sector.key, 1), ten = sectorSites(sector.key, 10);
      expect(ten.map((s) => [s.id, s.kind, s.r, s.neighbour, s.wreckCentre]), sector.key)
        .toEqual(one.map((s) => [s.id, s.kind, s.r, s.neighbour, s.wreckCentre]));
      for (let i = 0; i < one.length; i++) {
        // Positions are rounded to whole units after scaling.
        expect(Math.abs(ten[i]!.x - one[i]!.x * 10), `${sector.key} ${one[i]!.id}`).toBeLessThanOrEqual(10);
        expect(Math.abs(ten[i]!.y - one[i]!.y * 10), `${sector.key} ${one[i]!.id}`).toBeLessThanOrEqual(10);
      }
    }
  });

  it('scales the spacing rules, not the field', () => {
    const one = solarPocketSpacing(1), ten = solarPocketSpacing(10);
    for (const k of Object.keys(one) as Array<keyof typeof one>) expect(ten[k]).toBe(one[k] * 10);
    expect(SLICED.radius).toBe(150_000);
  });
});

describe('the switch', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it('EQX_SOLAR_SCALE=10 widens the sector and its default layout', async () => {
    vi.stubEnv('EQX_SOLAR_SCALE', '10');
    vi.resetModules();
    const bounds = await import('../../shared-types/sectorBounds.js');
    const sites = await import('./sectorSites.js');
    expect(bounds.SOLAR_SPACE_SCALE).toBe(10);
    expect(bounds.SOLAR_SECTOR_HALF_EXTENT).toBe(2_000_000);
    expect(bounds.solarWorkerNameSuffix()).toContain(';solarScale=10');
    expect(sites.GATE_POCKET_RADIUS).toBe(1_700_000);
    expect(sites.sectorSites('sol-prime')).toEqual(sites.sectorSites('sol-prime', 10));
  });

  it('ignores a bad value', async () => {
    vi.stubEnv('EQX_SOLAR_SCALE', 'huge');
    vi.resetModules();
    const bounds = await import('../../shared-types/sectorBounds.js');
    expect(bounds.SOLAR_SPACE_SCALE).toBe(1);
    expect(bounds.SOLAR_SECTOR_HALF_EXTENT).toBe(200_000);
  });
});
