/**
 * Factions F6 R3 — a raider band's hideout grows a raid Shipyard (it packs the
 * gunships its raid parties fly), laid after the garrison yard so nothing laid
 * before it moves; no other base has one.
 */
import { describe, expect, it } from 'vitest';
import { getSector } from '../galaxy/galaxy.js';
import { isRaiderBand } from '../../shared-types/factions.js';
import { MILITARY_BASE_ID, galaxyBasePlan, militarySites } from './galaxyBases.js';
import { growBase, isGarrisonYard, isRaidYard } from './growBase.js';

describe('raid Shipyard (F6 R3)', () => {
  it('every raider hideout grows exactly one, after its garrison yard; no other base has one', () => {
    let hideouts = 0, others = 0;
    for (const [k] of militarySites()) {
      for (const plan of galaxyBasePlan(k)) {
        const grown = growBase(plan.profile, plan.seed, getSector(k)!.features);
        const raid = grown.placements.findIndex(isRaidYard);
        const raider = plan.baseId === MILITARY_BASE_ID && isRaiderBand(plan.profile.ownerFaction);
        if (!raider) { expect(raid, `${k} ${plan.baseId}`).toBe(-1); others++; continue; }
        hideouts++;
        expect(grown.placements.filter(isRaidYard), k).toHaveLength(1);
        expect(raid, `${k}: laid after the garrison yard`).toBeGreaterThan(grown.placements.findIndex(isGarrisonYard));
      }
    }
    expect(hideouts).toBeGreaterThan(0);
    expect(others).toBeGreaterThan(0);
  });
});
