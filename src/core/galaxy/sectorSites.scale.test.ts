/**
 * Bigger sectors Z1: the solar space scale (`SOLAR_SPACE_SCALE`). At 1 the
 * pocket layout is exactly today's; at 10 the pockets spread ×10 while each
 * pocket (kind, id, radius) and the cut asteroid field stay as they are, and
 * a cut-field sector's belts stay inside the field (Z6: default 10).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { GALAXY_SECTORS } from './galaxy.js';
import { fieldClearingRadius, hasCutField, sectorCutField, sectorSites, solarPocketSpacing, type SectorSite } from './sectorSites.js';
import { SLICED } from '../terrain/fieldLayout.js';
import { SOLAR_SPACE_SCALE, solarScaleMismatch, stampSolarScale } from '../../shared-types/sectorBounds.js';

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
  it("spreads every pocket ×10 bar a cut field's belts; kinds, ids and radii unchanged", () => {
    for (const sector of GALAXY_SECTORS.filter((s) => !hasCutField(s))) {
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

  it("keeps a cut field's pockets (same kinds, ids, radii) and spreads all but its belts", () => {
    for (const sector of GALAXY_SECTORS.filter(hasCutField)) {
      const one = sectorSites(sector.key, 1), ten = sectorSites(sector.key, 10);
      expect(ten.map((s) => [s.id, s.kind, s.r]).sort(), sector.key).toEqual(one.map((s) => [s.id, s.kind, s.r]).sort());
      for (const s of ten) {
        if (s.kind === 'home' || s.kind === 'belt') continue;
        expect(Math.hypot(s.x, s.y), `${sector.key} ${s.id}`).toBeGreaterThan(SLICED.radius);
      }
    }
  });

  it('no belt pocket of a cut-field sector lies outside the field, at 1 or 10', () => {
    let belts = 0;
    for (const sector of GALAXY_SECTORS.filter(hasCutField)) {
      for (const scale of [1, 10]) {
        for (const s of sectorSites(sector.key, scale)) {
          if (s.kind !== 'belt') continue;
          belts++;
          // The whole clearing, rim to margin, sits inside the field.
          expect(Math.hypot(s.x, s.y) + fieldClearingRadius(s), `${sector.key} ${s.id} @${scale}`).toBeLessThanOrEqual(SLICED.radius);
        }
      }
      // At the live scale each belt is a clearing of the sector's field.
      const clearings = sectorCutField(sector.key, true)!.clearings;
      for (const s of sectorSites(sector.key)) {
        if (s.kind === 'belt') expect(clearings.some((c) => c.x === s.x && c.y === s.y), `${sector.key} ${s.id}`).toBe(true);
      }
    }
    expect(belts).toBeGreaterThan(0);
  });

  it('scales the spacing rules, not the field', () => {
    const one = solarPocketSpacing(1), ten = solarPocketSpacing(10);
    for (const k of Object.keys(one) as Array<keyof typeof one>) expect(ten[k]).toBe(one[k] * 10);
    expect(SLICED.radius).toBe(150_000);
  });
});

describe('page and server agree on the scale (#15)', () => {
  it('the welcome carries the server scale; a page at another scale is flagged', () => {
    const w = stampSolarScale<{ type: 'welcome'; solarScale?: number }>({ type: 'welcome' }, 10);
    expect(w.solarScale).toBe(10);
    expect(solarScaleMismatch(w, 10)).toBeNull();
    expect(solarScaleMismatch(w, 1)).toEqual({ server: 10, client: 1, fix: '?solarScale=10' });
    // A welcome without the stamp makes no claim (the reader lands first).
    expect(solarScaleMismatch({}, 10)).toBeNull();
    expect(solarScaleMismatch({}, 1)).toBeNull();
    expect(solarScaleMismatch(stampSolarScale({}), SOLAR_SPACE_SCALE)).toBeNull();
  });
});

describe('the switch', () => {
  it('defaults to 10 (±2,000 km)', () => {
    if (process.env['EQX_SOLAR_SCALE'] !== undefined) return;
    expect(SOLAR_SPACE_SCALE).toBe(10);
  });

  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it('EQX_SOLAR_SCALE=10 widens the sector and its default layout', async () => {
    vi.stubEnv('EQX_SOLAR_SCALE', '10');
    vi.resetModules();
    const bounds = await import('../../shared-types/sectorBounds.js');
    const sites = await import('./sectorSites.js');
    expect(bounds.SOLAR_SPACE_SCALE).toBe(10);
    expect(bounds.SOLAR_SECTOR_HALF_EXTENT).toBe(2_000_000);
    expect(bounds.solarWorkerNameSuffix()).not.toContain('solarScale'); // the default: workers read 10 too
    expect(sites.GATE_POCKET_RADIUS).toBe(1_700_000);
    expect(sites.sectorSites('sol-prime')).toEqual(sites.sectorSites('sol-prime', 10));
  });

  it('EQX_SOLAR_SCALE=1 still gives the old ±200 km sectors', async () => {
    vi.stubEnv('EQX_SOLAR_SCALE', '1');
    vi.resetModules();
    const bounds = await import('../../shared-types/sectorBounds.js');
    const sites = await import('./sectorSites.js');
    expect(bounds.SOLAR_SPACE_SCALE).toBe(1);
    expect(bounds.SOLAR_SECTOR_HALF_EXTENT).toBe(200_000);
    expect(bounds.solarWorkerNameSuffix()).toContain(';solarScale=1');
    expect(sites.sectorSites('sol-prime')).toEqual(sites.sectorSites('sol-prime', 1));
  });

  it('ignores a bad value (the default, 10)', async () => {
    vi.stubEnv('EQX_SOLAR_SCALE', 'huge');
    vi.resetModules();
    const bounds = await import('../../shared-types/sectorBounds.js');
    expect(bounds.SOLAR_SPACE_SCALE).toBe(10);
    expect(bounds.SOLAR_SECTOR_HALF_EXTENT).toBe(2_000_000);
  });
});
