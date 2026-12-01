import { describe, expect, it } from 'vitest';
import { SwarmEntityRegistry } from './SwarmEntityRegistry.js';

// Everything that holds a swarm target (fleet Targets, locks, AI pilots,
// the client mirror) names it `swarm-<entityId>`. A capital's wreck pieces
// register on the tick it dies; when they took its freed id at once, the
// fleet Target and lock silently moved onto another ship's wreck piece and
// nothing ever said "target gone". A freed id must not come straight back.
describe('SwarmEntityRegistry: freed entityIds are not reused at once', () => {
  it('gives a new entity a fresh id, not the one just freed', () => {
    const r = new SwarmEntityRegistry();
    const capital = r.register('battleship-1', 0, 1, 40, 0, 0, 0);
    r.register('drone-2', 1, 1, 5, 0, 0, 0);
    r.unregister('battleship-1');
    const piece = r.register('wreck-9-0', 2, 4, 20, 0, 0, 0);
    expect(piece.entityId).not.toBe(capital.entityId);
    expect(r.getByEntityId(capital.entityId)).toBeNull();
  });

  it('once fresh ids run out, reuses the longest-freed id first', () => {
    const r = new SwarmEntityRegistry(4);
    for (let i = 0; i < 4; i++) r.register(`e${i}`, i, 1, 5, 0, 0, 0);
    r.unregister('e2');
    r.unregister('e0');
    expect(r.register('n0', 0, 1, 5, 0, 0, 0).entityId).toBe(2);
    expect(r.register('n1', 2, 1, 5, 0, 0, 0).entityId).toBe(0);
    expect(() => r.register('n2', 4, 1, 5, 0, 0, 0)).toThrow(/exhausted/);
  });
});
