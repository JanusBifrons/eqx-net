/**
 * F3 S3 — every military base grows a garrison Shipyard (its patrol's
 * interceptors, packed), laid LAST so nothing laid before it moves (a saved
 * base gains it in place), outside the fence on a bastion (its ships fly out
 * of the bay; gates open only for pilots), and outside the power balance.
 */
import { describe, expect, it } from 'vitest';
import { getSector } from '../galaxy/galaxy.js';
import { MILITARY_BASE_ID, galaxyBasePlan, militarySites } from './galaxyBases.js';
import { GARRISON_YARD, growBase, isGarrisonYard } from './growBase.js';
import { layDeckBase } from './growDeck.js';
import { fencedSeams, hexOf, hk, insideHexes } from './deckChecks.testutil.js';
import type { Want } from './roleUnits.js';

const strip = (ps: ReadonlyArray<{ kind: string; x: number; y: number; rot?: number }>) => ps.map((p) => `${p.kind}@${Math.round(p.x)},${Math.round(p.y)}r${p.rot ?? 0}`);

describe('garrison Shipyard (F3 S3)', () => {
  const wants: Want[] = [
    { kind: 'cargo_bay' }, { kind: 'smelter', recipe: 'smelt_alloy' }, { kind: 'solar' }, { kind: 'solar' }, { kind: 'battery' }, { kind: 'reactor' },
  ];
  const guns: Want[] = [{ kind: 'turret' }, { kind: 'laser_bolt_turret' }, { kind: 'missile_turret' }];

  it('is laid last: everything laid before it stays where it was (fenced and unfenced)', () => {
    for (const fence of [null, guns]) {
      const before = layDeckBase(wants, undefined, fence).B;
      const after = layDeckBase(wants, undefined, fence, { last: [GARRISON_YARD] }).B;
      const yards = after.placements.filter(isGarrisonYard);
      expect(yards, `fenced ${fence !== null}`).toHaveLength(1);
      const rest = after.placements.filter((p) => !isGarrisonYard(p));
      expect(strip(rest).slice(0, before.placements.length), `fenced ${fence !== null}`).toEqual(strip(before.placements));
    }
  });

  it('every garrison grows exactly one, outside its fence; no other base has one', () => {
    let seen = 0;
    for (const [k] of militarySites()) {
      for (const plan of galaxyBasePlan(k)) {
        const grown = growBase(plan.profile, plan.seed, getSector(k)!.features);
        const yards = grown.placements.filter(isGarrisonYard);
        if (plan.baseId !== MILITARY_BASE_ID) { expect(yards, `${k} ${plan.baseId}`).toHaveLength(0); continue; }
        expect(yards, k).toHaveLength(1);
        seen++;
        if (!plan.profile.fenced) continue;
        const { inside } = insideHexes(grown, fencedSeams(grown), 80);
        const h = hexOf(yards[0]!.x, yards[0]!.y);
        expect(inside.has(hk(h.q, h.r)), `${k}: the yard is outside the fence`).toBe(false);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
});
