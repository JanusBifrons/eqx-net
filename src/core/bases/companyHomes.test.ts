import { describe, expect, it } from 'vitest';
import { COMPANIES_PER_REGION, MINOR_FACTIONS, MINOR_FACTIONS_PER_REGION, REGION_POWER_IDS, npcFactionDef } from '../../shared-types/factions.js';
import { GALAXY_SECTORS } from '../galaxy/galaxy.js';
import { isNeutralSector } from '../galaxy/control.js';
import { companyHome, nearbyCompanies } from './companyHomes.js';
import { galaxyBasePlan } from './galaxyBases.js';

describe('companies on the big map (factions plan F1)', () => {
  it('a region has one company per three open sectors, never fewer than the original three', () => {
    for (const region of REGION_POWER_IDS) {
      const open = GALAXY_SECTORS.filter((s) => s.region === region && isNeutralSector(s.key)).length;
      expect(COMPANIES_PER_REGION[region], region).toBe(Math.max(MINOR_FACTIONS_PER_REGION, Math.round(open / 3)));
      expect(MINOR_FACTIONS.filter((f) => f.region === region).length, region).toBe(COMPANIES_PER_REGION[region]);
    }
  });

  it('keeps the original twelve ids and shows no company type in any name', () => {
    expect(MINOR_FACTIONS.slice(0, 12).map((f) => f.id)).toContain('vesta-works');
    const ids = new Set(MINOR_FACTIONS.map((f) => f.id));
    expect(ids.size).toBe(MINOR_FACTIONS.length);
    const names = new Set(MINOR_FACTIONS.map((f) => f.displayName));
    expect(names.size).toBe(MINOR_FACTIONS.length);
    for (const f of MINOR_FACTIONS) expect(f.displayName, f.id).not.toMatch(/Mining|Extraction|Deepcut|Freight|Haulage|Logistics|Works|Industries|Fabrication|Militia|Guard|Defence/);
    expect(npcFactionDef('vesta-works')?.displayName).toBe('Vesta');
  });

  it('every frontier company has its own home in its region, on open ground', () => {
    const homes = new Set<string>();
    for (const f of MINOR_FACTIONS) {
      const home = companyHome(f.id);
      if (f.region === 'core') continue;
      expect(home, f.id).toBeDefined();
      expect(GALAXY_SECTORS.find((s) => s.key === home)!.region).toBe(f.region);
      expect(isNeutralSector(home!)).toBe(true);
      homes.add(home!);
    }
    expect(homes.size).toBe(MINOR_FACTIONS.filter((f) => f.region !== 'core').length);
  });

  it('a company lives in the sector nearest itself', () => {
    for (const f of MINOR_FACTIONS) {
      const home = companyHome(f.id);
      if (home !== undefined) expect(nearbyCompanies(home, 1)[0]!.id).toBe(f.id);
    }
  });

  it('many small companies share the bases: no company owns more than a handful', () => {
    const owned = new Map<string, number>();
    for (const s of GALAXY_SECTORS) {
      for (const b of galaxyBasePlan(s.key)) {
        const o = b.profile.ownerFaction;
        if (npcFactionDef(o)?.kind === 'minor') owned.set(o, (owned.get(o) ?? 0) + 1);
      }
    }
    const counts = [...owned.values()].sort((a, b) => b - a);
    console.log(`companies owning bases: ${owned.size}; most ${counts[0]}; median ${counts[counts.length >> 1]}`);
    expect(owned.size).toBeGreaterThanOrEqual(MINOR_FACTIONS.filter((f) => f.region !== 'core').length * 0.9);
    expect(counts[0]).toBeLessThanOrEqual(12);
  });
});
