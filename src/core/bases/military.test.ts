/**
 * v4 M — military bases: where they go, who owns them, and their character
 * (fenced, turret-heavy, every gun on a bastion outside the fence ring).
 */
import { describe, expect, it } from 'vitest';
import { getSector, isEntrySector } from '../galaxy/galaxy.js';
import { regionHeart, sectorController } from '../galaxy/control.js';
import { MILITARY_BASE_ID, galaxyBasePlan, militarySites } from './galaxyBases.js';
import { TURRET_KINDS, growBase, isBaseYard } from './growBase.js';
import { minorFactionsOf } from '../../shared-types/factions.js';
import { nearbyCompanies, raiderHideouts } from './companyHomes.js';
import { fencedSeams, hexOf, hk, insideHexes } from './deckChecks.testutil.js';

// Coastal defences: every gun kind (energy turrets and the gun batteries).
const TURRETS: ReadonlySet<string> = TURRET_KINDS;
const FENCE = new Set(['shield_pylon', 'shield_gate']);
const POWER = new Set(['connector', 'capital', 'solar', 'reactor', 'battery', 'battery_bank']);

describe('military bases (v4 M)', () => {
  const sites = militarySites();

  it('each region heart has a garrison (unless a big base holds it); edges are neutral entry sectors', () => {
    const hearts = [...sites].filter(([, s]) => s === 'heart').map(([k]) => k);
    for (const k of hearts) {
      expect(regionHeart(getSector(k)!.region)).toBe(k);
      const plan = galaxyBasePlan(k);
      const big = plan[0]!.profile.tier === 'stronghold' || plan[0]!.profile.tier === 'citadel';
      expect(plan.some((b) => b.baseId === MILITARY_BASE_ID), k).toBe(!big);
    }
    for (const [k, s] of sites) {
      if (s !== 'edge') continue;
      expect(isEntrySector(k)).toBe(true);
      expect(sectorController(k)).toBeNull();
      expect(galaxyBasePlan(k).some((b) => b.baseId === MILITARY_BASE_ID), k).toBe(true);
    }
  });

  it('every raider band keeps a fenced hideout on open, non-entry ground far from its capital', () => {
    const hideouts = raiderHideouts();
    expect(hideouts.size).toBeGreaterThan(0);
    for (const [band, k] of hideouts) {
      expect(sites.get(k), band).toBe('hideout');
      expect(isEntrySector(k)).toBe(false);
      expect(sectorController(k)).toBeNull();
      const mil = galaxyBasePlan(k).find((b) => b.baseId === MILITARY_BASE_ID);
      expect(mil?.profile.ownerFaction, k).toBe(band);
      expect(mil?.profile.fenced).toBe(true);
    }
  });

  it('a heart garrison is the region power’s; an edge outpost a militia’s (else the power’s)', () => {
    for (const [k, s] of sites) {
      const mil = galaxyBasePlan(k).find((b) => b.baseId === MILITARY_BASE_ID);
      if (mil === undefined) continue;
      expect(mil.profile.role).toBe('military');
      const region = getSector(k)!.region;
      // The militia company living nearest (factions plan F1).
      const militia = nearbyCompanies(k, 1, 'militia')[0]?.id ?? minorFactionsOf(region).find((m) => m.specialty === 'militia')?.id;
      if (s === 'hideout') {
        expect(raiderHideouts().get(mil.profile.ownerFaction), k).toBe(k);
        continue;
      }
      expect(mil.profile.ownerFaction).toBe(s === 'heart' ? (sectorController(k) ?? region) : (militia ?? region));
    }
  });

  it('is fenced and turret-heavy, with every gun outside the fence', () => {
    for (const [k] of sites) {
      const mil = galaxyBasePlan(k).find((b) => b.baseId === MILITARY_BASE_ID);
      if (mil === undefined) continue;
      expect(mil.profile.fenced).toBe(true);
      const grown = growBase(mil.profile, mil.seed, getSector(k)!.features);
      const guns = grown.placements.filter((p) => TURRETS.has(p.kind));
      // What the base works with: everything but its guns, fence, wiring, power, core and its own yards (outside the fence and the balance).
      const work = grown.placements.filter((p) => !TURRETS.has(p.kind) && !FENCE.has(p.kind) && !POWER.has(p.kind) && !isBaseYard(p));
      expect(guns.length, k).toBeGreaterThanOrEqual(4);
      expect(guns.length, `${k}: more guns than working structures`).toBeGreaterThan(work.length);
      // Deck only 10: outside the deck's seam ring (the row base's fence
      // box is gone).
      const { inside, escaped } = insideHexes(grown, fencedSeams(grown), 80);
      expect(escaped, `${k}: the ring is closed`).toBe(false);
      for (const g of guns) {
        const h = hexOf(g.x, g.y);
        expect(inside.has(hk(h.q, h.r)), `${k}: ${g.kind} at ${g.x},${g.y} is outside the fence`).toBe(false);
      }
    }
  });
});
