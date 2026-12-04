import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  cargoOpensFor,
  createRelationContext,
  gridLinkAllowed,
  isNpcOwner,
  isUnownedOwner,
  npcOwner,
  parseOwner,
  relationOf,
  unownedOwner,
  walletOwnerOf,
  type Relation,
} from './relations.js';

/** A minimal ledger for these tests (the real one lives in src/core and has its
 *  own tests; shared-types must not import core). */
class HostileActLedger {
  private readonly m = new Map<string, number>();
  record(actor: string, owner: string, nowMs: number, cooldownMs = 600_000): void {
    this.m.set(`${actor}|${owner}`, nowMs + cooldownMs);
  }
  isHostile(actor: string, owner: string, nowMs: number): boolean {
    const until = this.m.get(`${actor}|${owner}`);
    return until !== undefined && until > nowMs;
  }
}

const A = '6a7e0000-0000-4000-8000-0000000000a1';
const B = '6a7e0000-0000-4000-8000-0000000000b2';

describe('parseOwner', () => {
  it('reads players, NPC sides and NPC bases', () => {
    expect(parseOwner(A)).toMatchObject({ kind: 'player', id: A });
    expect(parseOwner('scenario')).toMatchObject({ kind: 'player' });
    expect(parseOwner('npc:robots')).toMatchObject({ kind: 'npc', allegiance: 'robots', baseId: '' });
    expect(parseOwner('npc:traders:sol-3')).toMatchObject({ kind: 'npc', allegiance: 'traders', baseId: 'sol-3' });
  });
  it('treats an unknown allegiance as a plain id, never an NPC side', () => {
    expect(parseOwner('npc:pirates:x').kind).toBe('player');
    expect(parseOwner('npc:').kind).toBe('player');
  });
  it('round-trips npcOwner and caches parses', () => {
    expect(parseOwner(npcOwner('drones', 'b7'))).toMatchObject({ allegiance: 'drones', baseId: 'b7' });
    expect(parseOwner(npcOwner('drones'))).toMatchObject({ allegiance: 'drones', baseId: '' });
    expect(parseOwner('npc:robots:r1')).toBe(parseOwner('npc:robots:r1'));
    expect(isNpcOwner('npc:robots:r1')).toBe(true);
    expect(isNpcOwner(A)).toBe(false);
  });
});

describe('relationOf — truth table', () => {
  const ctx = createRelationContext();
  const cases: Array<[string, string, Relation]> = [
    [A, A, 'self'],
    [A, B, 'neutral'],
    [A, 'scenario', 'neutral'],
    [A, '', 'neutral'],
    // NPC sides among themselves (allegiances.ts stance table).
    ['npc:robots', 'npc:robots:r1', 'friendly'],
    ['npc:traders:t1', 'npc:traders:t2', 'friendly'],
    ['npc:robots', 'npc:drones:d1', 'hostile'],
    ['npc:robots', 'npc:traders:t1', 'hostile'],
    ['npc:traders', 'npc:robots:r1', 'hostile'], // mutual: robots attack traders
    ['npc:drones', 'npc:traders:t1', 'neutral'],
    // Players and NPC parties (the worse direction).
    [A, 'npc:robots:r1', 'hostile'],
    ['npc:robots', A, 'hostile'],
    [A, 'npc:traders:t1', 'neutral'],
    ['npc:traders', A, 'neutral'],
    [A, 'npc:drones:d1', 'neutral'],
  ];
  for (const [actor, owner, want] of cases) {
    it(`${actor || '""'} → ${owner || '""'} is ${want}`, () => {
      expect(relationOf(actor, owner, ctx)).toBe(want);
    });
  }
});

describe('relationOf — providers', () => {
  it('alliances make two players allied', () => {
    const ctx = createRelationContext({ alliances: { areAllied: (a, b) => (a === A && b === B) || (a === B && b === A) } });
    expect(relationOf(A, B, ctx)).toBe('allied');
    expect(relationOf(B, A, ctx)).toBe('allied');
    expect(relationOf(A, 'scenario', ctx)).toBe('neutral');
  });

  it('a hostile act beats an alliance and cools down', () => {
    const acts = new HostileActLedger();
    const ctx = createRelationContext({ alliances: { areAllied: () => true }, hostileActs: acts, nowMs: 1000 });
    acts.record(A, B, 1000, 5000);
    expect(relationOf(A, B, ctx)).toBe('hostile');
    expect(relationOf(B, A, ctx)).toBe('allied'); // directional: B did nothing to A
    ctx.nowMs = 6000;
    expect(relationOf(A, B, ctx)).toBe('allied');
  });

  it('a hostile act against an NPC base makes a neutral side hostile', () => {
    const acts = new HostileActLedger();
    const ctx = createRelationContext({ hostileActs: acts });
    expect(relationOf(A, 'npc:traders:t1', ctx)).toBe('neutral');
    acts.record(A, 'npc:traders:t1', 0);
    expect(relationOf(A, 'npc:traders:t1', ctx)).toBe('hostile');
    expect(relationOf(A, 'npc:traders:t2', ctx)).toBe('neutral'); // only that base
  });

  it('an NPC stance override (a robot truce) replaces the table', () => {
    const ctx = createRelationContext({
      npcStanceToPlayer: (allegiance, player) => (allegiance === 'robots' && player === A ? 'neutral' : undefined),
    });
    expect(relationOf(A, 'npc:robots:r1', ctx)).toBe('neutral');
    expect(relationOf(B, 'npc:robots:r1', ctx)).toBe('hostile');
  });
});

describe('relationOf — parity with the pre-B1 gate rule', () => {
  // Before B1 a gate saw a ship as 'self' (same player) or 'neutral'. With no
  // alliances, no hostile acts and only player owners, nothing may change.
  it('player pairs keep self / neutral', () => {
    const ctx = createRelationContext();
    const id = fc.oneof(fc.uuid(), fc.constantFrom('scenario', A, B));
    fc.assert(
      fc.property(id, id, (actor, owner) => {
        expect(relationOf(actor, owner, ctx)).toBe(actor === owner ? 'self' : 'neutral');
      }),
    );
  });
});

describe('cargoOpensFor', () => {
  it('opens for friendly, for allies only when allowed, never for others', () => {
    expect(cargoOpensFor('self', false)).toBe(true);
    expect(cargoOpensFor('friendly', false)).toBe(true);
    expect(cargoOpensFor('allied', false)).toBe(false);
    expect(cargoOpensFor('allied', true)).toBe(true);
    expect(cargoOpensFor('neutral', true)).toBe(false);
    expect(cargoOpensFor('hostile', true)).toBe(false);
  });
});

describe('relationOf — factions (v4 F1)', () => {
  it('parses region powers and the Ancients as NPC factions without an allegiance', () => {
    expect(parseOwner('npc:core:b0')).toMatchObject({ kind: 'npc', faction: 'core', allegiance: null, baseId: 'b0' });
    expect(parseOwner('npc:ancients')).toMatchObject({ kind: 'npc', faction: 'ancients', allegiance: null });
    expect(parseOwner('npc:traders:t1')).toMatchObject({ faction: 'traders', allegiance: 'traders' });
    expect(parseOwner(A)).toMatchObject({ kind: 'player', faction: A });
  });

  it('new factions start neutral, except robots attack them', () => {
    const ctx = createRelationContext();
    expect(relationOf(A, 'npc:core:b0', ctx)).toBe('neutral');
    expect(relationOf('npc:core', 'npc:azure-deep:b1', ctx)).toBe('neutral');
    expect(relationOf('npc:core:b0', 'npc:core:b1', ctx)).toBe('friendly');
    expect(relationOf('npc:robots', 'npc:core:b0', ctx)).toBe('hostile');
    expect(relationOf('npc:core', 'npc:robots:r1', ctx)).toBe('hostile'); // mutual
  });

  // The standing web may only change a relation through a policy; with the
  // catalogue's default policies a full web changes nothing.
  it('parity: a standing web with default policies changes no relation', () => {
    const parties = [A, B, 'scenario', 'npc:robots', 'npc:robots:r1', 'npc:drones:d1', 'npc:traders:t1', 'npc:core:b0', 'npc:ancients', ''];
    const plain = createRelationContext();
    const webbed = createRelationContext({ standing: { of: (from, to) => (from.length * 7 + to.length * 13) % 201 - 100 } });
    for (const actor of parties) {
      for (const owner of parties) {
        // Robots are hostile below their truce; that only ever lands on a base
        // relation that is already hostile, so the table is unchanged.
        expect(relationOf(actor, owner, webbed), `${actor} → ${owner}`).toBe(relationOf(actor, owner, plain));
      }
    }
  });

  it('a policy turns low standing hostile and high standing allied', () => {
    let standing = 0;
    const ctx = createRelationContext({
      standing: { of: () => standing },
      policyOf: () => ({ hostileBelow: -25, alliedAbove: 40, refuseTradeBelow: -Infinity, priceSwing: 0, contractCut: 0 }),
    });
    expect(relationOf(A, 'npc:core:b0', ctx)).toBe('neutral');
    standing = -30;
    expect(relationOf(A, 'npc:core:b0', ctx)).toBe('hostile');
    standing = 45;
    expect(relationOf(A, 'npc:core:b0', ctx)).toBe('allied');
    expect(relationOf(B, A, ctx)).toBe('allied'); // player owners use their own policy too
  });

  it('reads the OWNER faction’s view of the actor (directional)', () => {
    const seen: string[] = [];
    const ctx = createRelationContext({
      standing: { of: (from, to) => { seen.push(`${from}>${to}`); return 0; } },
      policyOf: () => ({ hostileBelow: -25, alliedAbove: 40, refuseTradeBelow: -Infinity, priceSwing: 0, contractCut: 0 }),
    });
    relationOf(A, 'npc:core:b0', ctx);
    expect(seen).toEqual([`core>${A}`]);
  });

  it('never softens a hostile base relation, and skips the same faction', () => {
    const ctx = createRelationContext({
      standing: { of: () => 100 },
      policyOf: () => ({ hostileBelow: 50, alliedAbove: 40, refuseTradeBelow: -Infinity, priceSwing: 0, contractCut: 0 }),
    });
    expect(relationOf(A, 'npc:robots:r1', ctx)).toBe('hostile');
    const zero = createRelationContext({ standing: { of: () => 0 } }); // robots' truce policy, no store
    expect(relationOf('npc:robots', 'npc:robots:r1', zero)).toBe('friendly');
  });
});

describe('ownerless base (none:<lostCapitalId>, capture plan 4E)', () => {
  const N1 = unownedOwner('pstruct-7');
  const N2 = unownedOwner('pstruct-9');

  it('parses as its own kind, keyed by the lost Capital', () => {
    expect(N1).toBe('none:pstruct-7');
    const p = parseOwner(N1);
    expect(p.kind).toBe('none');
    expect(p.baseId).toBe('pstruct-7');
    expect(p.faction).toBe(N1);
    expect(isUnownedOwner(N1)).toBe(true);
    expect(isUnownedOwner(A)).toBe(false);
    expect(isNpcOwner(N1)).toBe(false);
  });

  it('is neutral to players and NPCs both ways, never hostile', () => {
    const ledger = new HostileActLedger();
    ledger.record(A, N1, 0);
    ledger.record(N1, A, 0);
    const ctx = createRelationContext({
      hostileActs: ledger,
      standing: { of: () => -100 },
      alliances: { areAllied: () => true },
    });
    for (const other of [A, 'npc:robots', 'npc:traders:sol-3', 'npc:robots:r1']) {
      expect(relationOf(other, N1, ctx)).toBe('neutral');
      expect(relationOf(N1, other, ctx)).toBe('neutral');
    }
  });

  it('its storage is locked to everyone but opens by the usual break-in (not own, not an NPC market)', () => {
    const ctx = createRelationContext({ alliances: { areAllied: () => true } });
    const rel = relationOf(A, N1, ctx);
    expect(rel).toBe('neutral'); // the cargo gate's "Locked. That cargo is not yours." -> break_in
    expect(cargoOpensFor(rel, true)).toBe(false);
    expect(isNpcOwner(N1)).toBe(false); // never the NPC Freight Dock market path
  });

  it('has no wallet: earnings go to nobody', () => {
    expect(walletOwnerOf(N1)).toBeNull();
    expect(walletOwnerOf('npc:traders:sol-3')).toBeNull();
    expect(walletOwnerOf('')).toBeNull();
    expect(walletOwnerOf(A)).toBe(A);
  });

  it('two different ownerless bases are not the same owner', () => {
    const ctx = createRelationContext({ alliances: { areAllied: () => true } });
    expect(N1).not.toBe(N2);
    expect(relationOf(N1, N2, ctx)).toBe('neutral');
    expect(relationOf(N2, N1, ctx)).toBe('neutral');
  });
});

describe('gridLinkAllowed (capture plan 4E S4)', () => {
  const N1 = unownedOwner('pstruct-7');
  const N2 = unownedOwner('pstruct-9');
  const B = '6a7e0000-0000-4000-8000-0000000000b2';

  it('same owner links; a player links to an ownerless base either way round', () => {
    expect(gridLinkAllowed(A, A)).toBe(true);
    expect(gridLinkAllowed(N1, N1)).toBe(true);
    expect(gridLinkAllowed(A, N1)).toBe(true);
    expect(gridLinkAllowed(N1, A)).toBe(true);
  });

  it('never two players, two ownerless bases, or an NPC with anyone else', () => {
    expect(gridLinkAllowed(A, B)).toBe(false);
    expect(gridLinkAllowed(N1, N2)).toBe(false);
    for (const npc of ['npc:robots', 'npc:traders:sol-3']) {
      expect(gridLinkAllowed(npc, N1)).toBe(false);
      expect(gridLinkAllowed(N1, npc)).toBe(false);
      expect(gridLinkAllowed(npc, A)).toBe(false);
    }
  });
});
