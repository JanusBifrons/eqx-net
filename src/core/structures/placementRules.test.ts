import { describe, it, expect } from 'vitest';
import { PLACEMENT_REJECTION_TEXT, placementRejection, placementRejectionNotice, canPlaceStructureAt, type PlacementRejection } from './placementRules.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { structureFootprintHalf } from '../../shared-types/structureKinds/outline.js';
import type { GridObstacle } from './Grid.js';

// Phase V (plan soft-leaping-truffle v2): structures are rotated BOXES
// (footprints), not circles. Capital 560×560, Solar 1000×880 (its option-B
// parts' bbox, structure shapes A-solar).
const CAP = getStructureKind('capital').footprint; // 560×560
const SOLAR = structureFootprintHalf('solar'); // half 500×440
const capitalAt = (x: number, y: number) => ({ x, y, radius: getStructureKind('capital').radius, halfW: CAP.w / 2, halfH: CAP.h / 2 });
// A square box kind PLACED by its box (structure shapes SCAP: the Capital now
// places by its ring-fortress parts, so it no longer serves): half 260.
const SQUARE = 'coastal_turret_11in'; // a square 420×420 box (half 210)

describe('placementRules — canPlaceStructureAt / placementRejection (rotated footprint boxes)', () => {
  it('is legal on empty ground (no structures, no obstacles)', () => {
    expect(placementRejection('capital', 0, 0, [])).toBeNull();
    expect(canPlaceStructureAt('capital', 0, 0, [])).toBe(true);
  });

  it('rejects overlapping an existing STRUCTURE box', () => {
    const structures = [capitalAt(0, 0)];
    // A solar whose box intrudes into the Capital's box → overlap.
    expect(placementRejection('solar', 300, 0, structures)).toBe('overlap-structure');
    // Exactly touching (280 + 500 = 780) is legal; one unit closer overlaps.
    expect(placementRejection('solar', 780, 0, structures)).toBeNull();
    expect(placementRejection('solar', 779, 0, structures)).toBe('overlap-structure');
  });

  it('a quarter turn swaps the footprint: a rotated Solar fits where an upright one overlaps', () => {
    const structures = [capitalAt(0, 0)];
    // Upright Solar (1000 wide) at x = 770 → half 500 → overlaps the Capital (280).
    expect(placementRejection('solar', 770, 0, structures, null, 0)).toBe('overlap-structure');
    // Rotated 90° it is 880 wide → half 440 → 770 − 440 = 330 > 280 → legal.
    expect(placementRejection('solar', 770, 0, structures, null, 90)).toBeNull();
    expect(SOLAR.hw).toBeGreaterThan(SOLAR.hh);
  });

  it('rejects overlapping an ASTEROID obstacle (box vs circle)', () => {
    const obstacles: GridObstacle[] = [{ x: 0, y: 0, radius: 120 }];
    expect(placementRejection(SQUARE, 0, 0, [], obstacles)).toBe('overlap-obstacle');
    expect(canPlaceStructureAt(SQUARE, 0, 0, [], obstacles)).toBe(false);
    // Box edge at 330 − 210 = 120 from the rock centre → just touching → legal.
    expect(placementRejection(SQUARE, 330, 0, [], obstacles)).toBeNull();
    expect(placementRejection(SQUARE, 329, 0, [], obstacles)).toBe('overlap-obstacle');
  });

  it("a rock in the box's corner gap is legal (box, not bounding circle)", () => {
    // Rock radius 50 at (250, 250): the box corner is (210, 210), ~56.6 u
    // away — clear, though the rock sits inside the box's corner diagonal.
    const obstacles: GridObstacle[] = [{ x: 250, y: 250, radius: 50 }];
    expect(placementRejection(SQUARE, 0, 0, [], obstacles)).toBeNull();
  });

  it('reports the STRUCTURE overlap first when both overlap (deterministic order)', () => {
    const obstacles: GridObstacle[] = [{ x: 0, y: 0, radius: 120 }];
    expect(placementRejection('solar', 0, 0, [capitalAt(0, 0)], obstacles)).toBe('overlap-structure');
  });

  it('omitting obstacles is structures-only (legacy back-compat)', () => {
    const obstacles: GridObstacle[] = [{ x: 0, y: 0, radius: 120 }];
    expect(placementRejection('capital', 0, 0, [])).toBeNull();
    expect(placementRejection('capital', 0, 0, [], undefined)).toBeNull();
    expect(placementRejection('capital', 0, 0, [], obstacles)).toBe('overlap-obstacle');
  });
});

// Macro terrain C5b: a big irregular rock (cut-field radius up to ~8.9 km)
// refuses only a footprint on its real shape; the circle is the broad phase.
describe('placementRules — obstacle convex parts (narrow phase, C5b)', () => {
  // A long thin bar 10 km × 200 u along x, centred on the rock centre.
  const bar = [{ x: -5000, y: -100 }, { x: 5000, y: -100 }, { x: 5000, y: 100 }, { x: -5000, y: 100 }];
  const barRock = (angle = 0): GridObstacle => ({ x: 0, y: 0, radius: Math.hypot(5000, 100), parts: [bar], angle });

  it('accepts a footprint inside the bounding circle but clear of the outline', () => {
    // Box half 210: at y = 1000 it is 690 u above the bar, ~4 km inside the circle.
    expect(placementRejection(SQUARE, 0, 1000, [], [{ x: 0, y: 0, radius: barRock().radius }])).toBe('overlap-obstacle');
    expect(placementRejection(SQUARE, 0, 1000, [], [barRock()])).toBeNull();
  });

  it('refuses a footprint that overlaps a part; touching is legal', () => {
    expect(placementRejection(SQUARE, 0, 300, [], [barRock()])).toBe('overlap-obstacle');
    expect(placementRejection(SQUARE, 0, 310, [], [barRock()])).toBeNull();
    expect(placementRejection(SQUARE, 0, 309, [], [barRock()])).toBe('overlap-obstacle');
  });

  it('uses the pose angle: the bar turned a quarter blocks the column, not the row', () => {
    expect(placementRejection(SQUARE, 0, 1000, [], [barRock(Math.PI / 2)])).toBe('overlap-obstacle');
    expect(placementRejection(SQUARE, 1000, 0, [], [barRock(Math.PI / 2)])).toBeNull();
  });

  it('tests a slanted edge, not only the parts\' bounding box', () => {
    // Triangle with hypotenuse x + y = 2000: the box near (1300, 1300) is
    // inside the triangle's bounding box but beyond its slanted edge.
    const tri: GridObstacle = { x: 0, y: 0, radius: 2000, parts: [[{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 0, y: 2000 }]] };
    expect(placementRejection(SQUARE, 1300, 1300, [], [tri])).toBeNull();
    expect(placementRejection(SQUARE, 1200, 1200, [], [tri])).toBe('overlap-obstacle');
  });

  it('a footprint over any one of several parts is refused; between them is clear', () => {
    const left = [{ x: -3000, y: -200 }, { x: -2000, y: -200 }, { x: -2000, y: 200 }, { x: -3000, y: 200 }];
    const right = [{ x: 2000, y: -200 }, { x: 3000, y: -200 }, { x: 3000, y: 200 }, { x: 2000, y: 200 }];
    const rock: GridObstacle = { x: 0, y: 0, radius: 3100, parts: [left, right] };
    expect(placementRejection(SQUARE, 0, 0, [], [rock])).toBeNull();
    expect(placementRejection(SQUARE, 2400, 0, [], [rock])).toBe('overlap-obstacle');
    expect(placementRejection(SQUARE, -2400, 0, [], [rock])).toBe('overlap-obstacle');
  });

  it('the circle stays the broad phase: nothing outside it is refused', () => {
    // Parts that (wrongly) poke past the radius are cut off by the circle.
    expect(placementRejection(SQUARE, 4000, 0, [], [{ ...barRock(), radius: 1000 }])).toBeNull();
  });

  it('an obstacle offset from the origin places its parts relative to its centre', () => {
    const rock: GridObstacle = { x: 10_000, y: -4000, radius: barRock().radius, parts: [bar] };
    expect(placementRejection(SQUARE, 10_000, -3000, [], [rock])).toBeNull();
    expect(placementRejection(SQUARE, 10_000, -3700, [], [rock])).toBe('overlap-obstacle');
  });
});

describe("placementRules — a freight dock's landing pad stays clear", () => {
  const DOCK = getStructureKind('freight_dock');
  const PAD = DOCK.keepClear!; // 900 × 500 at (0, 460) in the dock frame
  // A Solar centred here (half height 440) covers the pad's far half but
  // clears the dock body (half height 200): 760 − 440 = 320 > 200.
  const ON_PAD = PAD.cy + 300;
  const dockAt = (x: number, y: number, rot = 0) => {
    const q = rot % 180 !== 0;
    return { x, y, radius: DOCK.radius, halfW: (q ? DOCK.footprint.h : DOCK.footprint.w) / 2, halfH: (q ? DOCK.footprint.w : DOCK.footprint.h) / 2, kind: 'freight_dock', rot };
  };

  it('rejects a structure placed onto an existing dock pad (the pad turns with the dock)', () => {
    expect(placementRejection('solar', 0, ON_PAD, [dockAt(0, 0)])).toBe('overlap-pad');
    expect(PLACEMENT_REJECTION_TEXT['overlap-pad']).toBe("Keep the landing pad clear");
    // Just past the pad's far edge is legal.
    expect(placementRejection('solar', 0, PAD.cy + PAD.h / 2 + SOLAR.hh, [dockAt(0, 0)])).toBeNull();
    // Turned 180°, the pad is on the -y side.
    expect(placementRejection('solar', 0, -ON_PAD, [dockAt(0, 0, 180)])).toBe('overlap-pad');
    expect(placementRejection('solar', 0, ON_PAD, [dockAt(0, 0, 180)])).toBeNull();
    // Turned 90° (CCW), the pad is on the -x side (the Solar turned too, so
    // only the pad, not the dock's box, is under it).
    expect(placementRejection('solar', -ON_PAD, 0, [dockAt(0, 0, 90)], null, 90)).toBe('overlap-pad');
  });

  it('rejects a dock whose pad would cover an existing structure', () => {
    const solar = { x: 0, y: ON_PAD, radius: getStructureKind('solar').radius, halfW: SOLAR.hw, halfH: SOLAR.hh, kind: 'solar', rot: 0 };
    expect(placementRejection('freight_dock', 0, 0, [solar])).toBe('overlap-pad');
    expect(placementRejection('freight_dock', 0, 0, [solar], null, 180)).toBeNull();
  });

  it('a footprint without a kind reserves nothing beyond its box (legacy callers)', () => {
    const bare = { ...dockAt(0, 0), kind: undefined };
    expect(placementRejection('solar', 0, ON_PAD, [bare])).toBeNull();
  });
});

describe('placementRejectionNotice — the refused-placement notice', () => {
  it('maps every rejection reason to its build-here notice', () => {
    const expected: Record<PlacementRejection, string> = {
      'overlap-structure': "Can't build here: too close to another structure",
      'overlap-obstacle': "Can't build here: blocked by an asteroid or wreck",
      'overlap-pad': "Can't build here: keep the landing pad clear",
      'off-deck': "Can't build here: off your deck",
      'plate-blocked': "Can't build here: plate area not clear",
    };
    expect(Object.keys(PLACEMENT_REJECTION_TEXT).sort()).toEqual(Object.keys(expected).sort());
    for (const r of Object.keys(expected) as PlacementRejection[]) expect(placementRejectionNotice(r)).toBe(expected[r]);
  });
});
