/**
 * Factions F4 M3 — where a power may fort its border: border sectors of its
 * own region with room for one more base under the galaxy's own rules; the
 * fort is a garrison with its own shipyard, appended after the planned bases.
 */
import { describe, expect, it } from 'vitest';
import { GALAXY_SECTORS, getSector } from '../galaxy/galaxy.js';
import { regionHeart } from '../galaxy/control.js';
import { REGION_POWER_IDS } from '../../shared-types/factions.js';
import { NPC_STRUCTURES_PER_SECTOR_MAX } from '../../shared-types/structureBudgets.js';
import { SECTOR_BASES_MAX, galaxyBasePlan } from './galaxyBases.js';
import { FORT_BASE_ID, fortPlan, fortPrice, fortRefusal, fortSites } from './fortSites.js';
import { TIER_MAX_STRUCTURES, growBase, isGarrisonYard } from './growBase.js';
import { isChokepoint } from './transitNetwork.js';

describe('border fort sites (F4 M3)', () => {
  it('every power has border sectors it can fort, each inside the galaxy\'s own base rules', () => {
    for (const p of REGION_POWER_IDS) {
      const sites = fortSites(p);
      expect(sites.length, p).toBeGreaterThan(0);
      for (const k of sites) {
        expect(getSector(k)!.region, k).toBe(p);
        expect(isChokepoint(k), k).toBe(true);
        const plans = [...galaxyBasePlan(k), fortPlan(k, p)];
        expect(plans.length, k).toBeLessThanOrEqual(SECTOR_BASES_MAX);
        expect(plans.reduce((n, b) => n + TIER_MAX_STRUCTURES[b.profile.tier], 0), k).toBeLessThanOrEqual(NPC_STRUCTURES_PER_SECTOR_MAX);
        expect(plans.filter((b) => b.baseId === FORT_BASE_ID), k).toHaveLength(1);
      }
    }
  });

  it('refuses a heart, another region, and an inland sector', () => {
    const p = 'verdant-reach';
    expect(fortRefusal(regionHeart(p), p)).not.toBeNull();
    const other = fortSites('azure-deep')[0]!;
    expect(fortRefusal(other, p)).toBe('not in its region');
    const inland = GALAXY_SECTORS.find((s) => s.region === p && !isChokepoint(s.key))!;
    expect(fortRefusal(inland.key, p)).toBe('not a border sector');
  });

  it('a fort is a fenced garrison of its power with exactly one garrison shipyard, priced from its budget', () => {
    const p = 'crimson-expanse';
    const k = fortSites(p)[0]!;
    const plan = fortPlan(k, p);
    expect(plan.profile).toMatchObject({ role: 'military', ownerFaction: p, fenced: true });
    const grown = growBase(plan.profile, plan.seed, getSector(k)!.features);
    expect(grown.placements.filter(isGarrisonYard)).toHaveLength(1);
    expect(fortPrice(p)).toBe(plan.profile.wealth);
    expect(fortPrice(p)).toBeGreaterThan(0);
  });
});
