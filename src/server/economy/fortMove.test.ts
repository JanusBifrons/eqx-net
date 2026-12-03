/**
 * Factions F4 M4 — the fort move: a region power pays the fort's price from
 * its treasury, the fort is recorded in the saved list and put up at once if
 * its sector is loaded, and every player is told. Never twice in a sector
 * (a fallen fort stays on the list as a ruin), never when short of money.
 */
import { describe, expect, it } from 'vitest';
import { fortPrice, fortSites } from '../../core/bases/fortSites.js';
import { FortList } from '../bases/fortList.js';
import { FactionTurns, HOLD_MOVE } from './factionTurn.js';
import { FORT_MOVE_COOLDOWN_MS, fortMove, nextFortSite } from './fortMove.js';

const P = 'azure-deep';

function rig(treasury: number, opts: { spendFails?: boolean } = {}) {
  const purse = new Map<string, number>([[P, treasury], ['traders', 10_000_000]]);
  const list = new FortList();
  const seeded: string[] = [];
  const notices: string[] = [];
  let t = 1_000_000;
  const move = fortMove({
    list: () => list,
    spend: (f, n) => {
      const have = purse.get(f) ?? 0;
      if (opts.spendFails || have < n) return false;
      purse.set(f, have - n);
      return true;
    },
    refund: (f, n) => purse.set(f, (purse.get(f) ?? 0) + n),
    seedIfLoaded: (k) => { seeded.push(k); return true; },
    announce: (m) => notices.push(m),
  });
  const turns = new FactionTurns({ factions: [P, 'traders'], treasuryOf: (f) => purse.get(f) ?? 0, now: () => t, rng: () => 0.5, moves: [move, HOLD_MOVE] });
  return { turns, list, purse, seeded, notices, advance: (ms: number) => { t += ms; } };
}

describe('the fort move (F4 M4)', () => {
  it('pays the price, records the fort, puts it up if loaded and tells every player', () => {
    const r = rig(200_000);
    const site = fortSites(P)[0]!;
    expect(r.turns.forceMove(P, 'fort')).toEqual({ ok: true });
    expect(r.purse.get(P)).toBe(200_000 - fortPrice(P));
    expect(r.list.get(site)?.owner).toBe(P);
    expect(r.seeded).toEqual([site]);
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatch(/has fortified/);
  });

  it('refuses when short of money, and only the region powers fort', () => {
    const r = rig(fortPrice(P) - 1);
    expect(r.turns.forceMove(P, 'fort').ok).toBe(false);
    expect(r.list.readout()).toEqual({});
    expect(r.turns.forceMove('traders', 'fort').ok, 'not a power').toBe(false);
    expect(r.notices).toEqual([]);
  });

  it('a failed payment takes nothing and records nothing', () => {
    const r = rig(200_000, { spendFails: true });
    expect(r.turns.forceMove(P, 'fort')).toEqual({ ok: false, reason: 'refused' });
    expect(r.purse.get(P)).toBe(200_000);
    expect(r.list.readout()).toEqual({});
  });

  it('waits out its cool-down, then never forts the same sector twice (a ruin stays listed)', () => {
    const r = rig(10_000_000);
    const sites = fortSites(P);
    expect(r.turns.forceMove(P, 'fort').ok).toBe(true);
    expect(r.turns.forceMove(P, 'fort'), 'cool-down').toEqual({ ok: false, reason: 'cannot do it now' });
    r.advance(FORT_MOVE_COOLDOWN_MS);
    if (sites.length > 1) {
      expect(r.turns.forceMove(P, 'fort').ok).toBe(true);
      expect(r.seeded).toEqual(sites.slice(0, 2));
    }
    // Every site listed (built or fallen): nothing left to fort.
    const full = new FortList();
    for (const k of sites) full.add(k, P, 0);
    expect(nextFortSite(P, full)).toBeNull();
  });
});
