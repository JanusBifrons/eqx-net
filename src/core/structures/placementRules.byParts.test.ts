/**
 * Freight dock D6: two kinds that place by their parts (the Capital, the
 * Freight Terminal) test part against part, so a Terminal fits on the plate
 * beside the Capital (each box spills past its own plate's hexes), while a
 * real overlap of parts is still refused.
 */
import { describe, expect, it } from 'vitest';
import { getStructureKind, structureHalfExtents } from '../../shared-types/structureKinds.js';
import { placementRejection } from './placementRules.js';

const at = (kind: 'capital' | 'freight_terminal', x: number, y: number) => {
  const { hw, hh } = structureHalfExtents(kind, 0);
  return { kind, x, y, rot: 0, radius: getStructureKind(kind).radius, halfW: hw, halfH: hh };
};

describe('by-parts kinds against each other (freight dock D6)', () => {
  it('a Terminal on the plate beside the Capital is legal; one plate-step closer is not', () => {
    expect(placementRejection('freight_terminal', -650, -3377, [at('capital', 0, 0)])).toBeNull();
    expect(placementRejection('freight_terminal', 3250, 1126, [at('capital', 0, 0)])).toBeNull();
    expect(placementRejection('freight_terminal', -650, -2251, [at('capital', 0, 0)])).toBe('overlap-structure');
  });

  it('two Terminals on neighbouring plates fit; on one plate they do not', () => {
    expect(placementRejection('freight_terminal', -650, -3377, [at('freight_terminal', 0, 0)])).toBeNull();
    expect(placementRejection('freight_terminal', 0, 0, [at('freight_terminal', 0, 0)])).toBe('overlap-structure');
  });

  it('an ordinary box beside a by-parts kind is unchanged: box against parts', () => {
    expect(placementRejection('solar', 0, 0, [at('freight_terminal', 0, 0)])).toBe('overlap-structure');
  });
});
