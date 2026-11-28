import { describe, it, expect } from 'vitest';
import { convexParts } from '../../src/core/geometry/shipHullDecomp.js';
import { STRUCTURE_KINDS_LIST, structureParts } from '../../src/shared-types/structureKinds.js';

// Structure shapes S0: every kind's part must split into convex pieces, since
// the collider (core side) runs each part through `convexParts`. Lives here
// because shared-types may not import core (depcruise `shared-types-pure`).
describe('structureParts convex split (structure shapes S0)', () => {
  it('convexParts splits every kind part (never null)', () => {
    for (const kind of STRUCTURE_KINDS_LIST) {
      for (const part of structureParts(kind.id)) {
        expect(convexParts(part), kind.id).not.toBeNull();
      }
    }
  });
});
