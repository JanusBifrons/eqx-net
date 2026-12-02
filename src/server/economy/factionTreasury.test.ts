/**
 * Factions plan F2a — faction treasuries: spending is refused when short,
 * saving is batched (one row per flush, never one per coin), and a fresh
 * galaxy gets opening funds exactly once.
 */
import { describe, expect, it } from 'vitest';
import type { IPersistenceSink, PersistOp } from '../../core/contracts/IPersistenceSink.js';
import { REGION_POWER_IDS, npcFactions } from '../../shared-types/factions.js';
import { LAUNCH_COST } from '../../shared-types/launch.js';
import { EconomyStore } from './EconomyStore.js';
import { FACTION_STARTING_FUNDS, POWER_STARTING_FUNDS, startingFunds } from './factionTreasury.js';
import { FLEET_ESCORT_KINDS, powerCapitalKind } from '../livingworld/FlagshipDirector.js';

function store(): { s: EconomyStore; puts: () => string[] } {
  const ops: PersistOp[] = [];
  const sink = { enqueue: (op: PersistOp) => ops.push(op), enqueueCritical: (op: PersistOp) => ops.push(op) } as unknown as IPersistenceSink;
  const s = new EconomyStore({ persistence: () => sink, now: () => 1000 });
  const puts = (): string[] => ops
    .filter((o): o is Extract<PersistOp, { type: 'ECON_STATE_PUT' }> => o.type === 'ECON_STATE_PUT' && o.key === 'treasuries')
    .map((o) => o.payloadJson);
  return { s, puts };
}

describe('faction treasuries (factions F2a)', () => {
  it('pays out only what the faction has', () => {
    const { s } = store();
    s.creditTreasury('core', 1000);
    expect(s.spendTreasury('core', 400)).toBe(true);
    expect(s.treasury('core')).toBe(600);
    expect(s.spendTreasury('core', 601)).toBe(false);
    expect(s.treasury('core')).toBe(600);
    expect(s.spendTreasury('core', 600)).toBe(true);
    expect(s.treasury('core')).toBe(0);
    expect(s.spendTreasury('nobody', 1)).toBe(false);
    expect(s.spendTreasury('core', -5)).toBe(false);
    expect(s.spendTreasury('core', Number.NaN)).toBe(false);
  });

  it('saves one row per flush, never per coin, and nothing when unchanged', () => {
    const { s, puts } = store();
    for (let i = 0; i < 50; i++) s.creditTreasury('traders', 2);
    expect(puts()).toHaveLength(0);
    s.flushTreasuries();
    s.flushTreasuries();
    expect(puts()).toEqual([JSON.stringify({ traders: 100 })]);
    s.spendTreasury('traders', 30);
    s.flushTreasuries();
    expect(puts()).toHaveLength(2);
    expect(JSON.parse(puts()[1]!)).toEqual({ traders: 70 });
  });

  it('a saved row comes back with the same money', () => {
    const { s, puts } = store();
    s.creditTreasury('core', 1234);
    s.creditTreasury('lowell', 56);
    s.flushTreasuries();
    const { s: s2 } = store();
    s2.hydrate({ players: [], deals: [], market: null, treasuries: puts()[0]! });
    expect(s2.treasury('core')).toBe(1234);
    expect(s2.treasury('lowell')).toBe(56);
  });

  it('a fresh galaxy gets opening funds once; a saved one never does', () => {
    const { s, puts } = store();
    s.hydrate({ players: [], deals: [], market: null, treasuries: null });
    expect(s.seedStartingFunds(startingFunds())).toBe(true);
    expect(s.seedStartingFunds(startingFunds())).toBe(false);
    for (const p of REGION_POWER_IDS) expect(s.treasury(p)).toBe(POWER_STARTING_FUNDS);
    s.flushTreasuries();
    expect(puts()).toHaveLength(1);
    // Spent to nothing and saved: a restart must not hand the money back.
    const { s: s2 } = store();
    s2.hydrate({ players: [], deals: [], market: null, treasuries: '{}' });
    expect(s2.seedStartingFunds(startingFunds())).toBe(false);
    expect(s2.treasury('core')).toBe(0);
  });

  it('every owning NPC faction starts with money; a power can buy back a full fleet', () => {
    const funds = startingFunds();
    for (const f of npcFactions()) {
      if (f.kind === 'swarm' || f.kind === 'ancient') expect(funds.has(f.id), f.id).toBe(false); // wild: no money
      else expect(funds.get(f.id), f.id).toBeGreaterThanOrEqual(FACTION_STARTING_FUNDS);
    }
    expect(funds.has('traders')).toBe(true);
    expect(funds.has('drones')).toBe(false);
    // Its flagship plus escorts (gunships carry no launch price yet; F2e
    // prices them), with room left for garrisons.
    const escorts = FLEET_ESCORT_KINDS.reduce((n, k) => n + (LAUNCH_COST[k as keyof typeof LAUNCH_COST] ?? 0), 0);
    for (const p of REGION_POWER_IDS) expect(POWER_STARTING_FUNDS, p).toBeGreaterThan(LAUNCH_COST[powerCapitalKind(p)]! + escorts);
  });
});
