/**
 * Deck only s1 — a test room's kind-only `prebuiltStructures` resolve to the
 * base generator's laid deck (`prebuiltPoses`), and a kind the deck leaves
 * out throws instead of seeding short.
 */
import { describe, expect, it } from 'vitest';
import { layDeckBase } from '../../core/bases/growDeck.js';
import { prebuiltPoses } from './prebuiltPoses.js';

describe('prebuiltPoses', () => {
  it('passes hand poses through unchanged', () => {
    const hand = [{ kind: 'solar', x: 10, y: 20, rot: 90 }];
    expect(prebuiltPoses(hand)).toEqual(hand);
  });

  it('lays kind-only entries on the deck, Capital on the origin plate', () => {
    const out = prebuiltPoses([{ kind: 'capital' }, { kind: 'solar' }, { kind: 'solar' }, { kind: 'turret' }]);
    const laid = layDeckBase([{ kind: 'solar' }, { kind: 'solar' }, { kind: 'turret' }]).B.placements;
    expect(out.map((p) => [p.kind, p.x, p.y])).toEqual(laid.map((p) => [p.kind, p.x, p.y]));
    expect(out[0]).toMatchObject({ kind: 'capital', x: 0, y: 0 });
  });

  it('no Capital listed: a connector anchors the origin plate', () => {
    const out = prebuiltPoses([{ kind: 'solar' }]);
    expect(out[0]).toMatchObject({ kind: 'connector', x: 0, y: 0 });
    expect(out.some((p) => p.kind === 'capital')).toBe(false);
  });

  it('puts an entry\'s extras on its nth laid structure', () => {
    const out = prebuiltPoses([{ kind: 'capital' }, { kind: 'turret', nth: 1 }, { kind: 'turret', nth: 0, gateAccess: 'open' }]);
    const turrets = out.filter((p) => p.kind === 'turret');
    expect(turrets).toHaveLength(2);
    expect(turrets[0]!.gateAccess).toBe('open');
    expect(turrets[1]!.gateAccess).toBeUndefined();
  });

  it('throws when the deck leaves a listed kind out', () => {
    // A plate-slot kind has no outer-hex slot on a generated deck.
    expect(() => prebuiltPoses([{ kind: 'capital' }, { kind: 'teleporter_large' }])).toThrow(/teleporter_large #0/);
    // Two Capitals: the deck lays one.
    expect(() => prebuiltPoses([{ kind: 'capital' }, { kind: 'capital' }])).toThrow(/capital #1/);
  });
});
