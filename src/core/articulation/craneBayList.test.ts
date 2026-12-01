/**
 * Freight dock D4: a kind's crane bays are a list. Locks the list helpers
 * (`craneBaysOf`, `hasCraneBay`, `craneBayAt`, `craneArmServing`,
 * `craneArmOfKindClip`, `structureCraneBayAt`) on today's one-bay dock, the
 * apron centre offset (`ox`, `oy`) on a moved bay, and the shared
 * `isFreightDockKind` check.
 */
import { describe, expect, it } from 'vitest';
import { FREIGHT_DOCK_KINDS, isFreightDockKind } from '../../shared-types/structureKinds.js';
import {
  CRANE_BAYS, DOCK_BAY_CX, DOCK_BAY_CY, DOCK_BAY_INSET, FREIGHT_DOCK_BAY, craneArmOfKindClip, craneArmServing, craneBayAt,
  craneBayFor, craneBaysOf, hasCraneBay, inCraneBay, onCraneBayArea, onStructureCraneBay, structureCraneBayAt, type CraneBay,
} from './rigCatalogue.js';

describe('crane bays as a list (D4)', () => {
  it('the freight dock has one bay, on its island; other kinds none', () => {
    expect(craneBaysOf('freight_dock')).toEqual([FREIGHT_DOCK_BAY]);
    expect(craneBayFor('freight_dock')).toBe(FREIGHT_DOCK_BAY);
    expect(hasCraneBay('freight_dock')).toBe(true);
    expect([FREIGHT_DOCK_BAY.ox, FREIGHT_DOCK_BAY.oy]).toEqual([0, 0]);
    for (const k of ['capital', 'cargo_bay', 'solar', 'nope']) {
      expect(craneBaysOf(k)).toHaveLength(0);
      expect(hasCraneBay(k)).toBe(false);
      expect(craneBayFor(k)).toBeNull();
    }
    // Every listed bay is found under its own kind.
    for (const b of CRANE_BAYS) expect(craneBaysOf(b.kindId)).toContain(b);
  });

  it('craneBayAt is the bay holding the point (inset by default, whole apron at 0)', () => {
    expect(craneBayAt('freight_dock', DOCK_BAY_CX, DOCK_BAY_CY)).toBe(FREIGHT_DOCK_BAY);
    const edge = FREIGHT_DOCK_BAY.apronInradius - DOCK_BAY_INSET / 2; // inside the hex, inside the inset band
    expect(craneBayAt('freight_dock', edge, 0)).toBeNull();
    expect(craneBayAt('freight_dock', edge, 0, 0)).toBe(FREIGHT_DOCK_BAY);
    expect(craneBayAt('freight_dock', 5000, 0, 0)).toBeNull();
    expect(craneBayAt('capital', 0, 0, 0)).toBeNull();
  });

  it('an apron centre offset moves the hex with it', () => {
    const moved: CraneBay = { ...FREIGHT_DOCK_BAY, ox: 1200, oy: -700 };
    expect(onCraneBayArea(moved, 1200, -700, 0)).toBe(true);
    expect(onCraneBayArea(moved, 0, 0, 0)).toBe(false);
    for (const [x, y] of [[0, 0], [300, 200], [-450, 0], [0, -500]] as const) {
      expect(inCraneBay(moved, x + 1200, y - 700)).toBe(inCraneBay(FREIGHT_DOCK_BAY, x, y));
    }
  });

  it('the serving arm is the bay\'s nearest; clips map back to their arm', () => {
    const arm0 = FREIGHT_DOCK_BAY.arms[0]!;
    expect(craneArmServing('freight_dock', DOCK_BAY_CX, DOCK_BAY_CY)).toBe(arm0);
    expect(craneArmServing('freight_dock', 5000, 5000)).toBe(arm0); // off every bay: the first bay's
    expect(craneArmServing('capital', 0, 0)).toBeNull();
    for (const c of [arm0.reachClip, arm0.holdClip, arm0.retractClip]) expect(craneArmOfKindClip('freight_dock', c)).toBe(arm0);
    expect(craneArmOfKindClip('freight_dock', 'door-open')).toBeNull();
    expect(craneArmOfKindClip('capital', arm0.reachClip)).toBeNull();
  });

  it('structureCraneBayAt finds the bay in world space; onStructureCraneBay agrees', () => {
    // A dock at (1000, -400) turned 90° CCW: the park point (0, 460) lands at (1000 - 460, -400).
    expect(structureCraneBayAt('freight_dock', 1000, -400, 90, 540, -400)).toBe(FREIGHT_DOCK_BAY);
    expect(onStructureCraneBay('freight_dock', 1000, -400, 90, 540, -400)).toBe(true);
    expect(structureCraneBayAt('freight_dock', 1000, -400, 90, 1000, 400)).toBeNull();
    expect(onStructureCraneBay('freight_dock', 1000, -400, 90, 1000, 400)).toBe(false);
    expect(structureCraneBayAt('capital', 0, 0, 0, 0, 0)).toBeNull();
  });
});

describe('isFreightDockKind (D4)', () => {
  it('is the one freight dock check', () => {
    expect([...FREIGHT_DOCK_KINDS]).toEqual(['freight_dock', 'freight_terminal']);
    expect(isFreightDockKind('freight_dock')).toBe(true);
    for (const k of ['cargo_bay', 'capital', '', null, undefined]) expect(isFreightDockKind(k)).toBe(false);
  });

  it('every freight dock kind carries a crane bay', () => {
    for (const k of FREIGHT_DOCK_KINDS) expect(hasCraneBay(k)).toBe(true);
  });
});
