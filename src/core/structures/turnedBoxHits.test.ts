/**
 * bp-17: at a 30° deck step every hit test uses the REAL turned box, not the
 * nearest-quarter axis box the records keep; a quarter turn is unchanged.
 * Each case picks a point/line the axis box answers WRONGLY for.
 *
 * The test box: local half extents 200 × 20 (a long thin bar) turned 30°.
 * Its nearest quarter is 0°, so the stored box is also 200 × 20, axis aligned.
 *  - (147.2, 85) lies ON the turned bar (local (170, 0)), OUTSIDE the axis box.
 *  - (190, 0) lies INSIDE the axis box, OFF the turned bar.
 *  - The vertical line x = 190 crosses the axis box but misses the turned bar.
 */
import { describe, expect, it } from 'vitest';
import { wreckRayHit, wreckSweepHit } from '../destruction/wreckHits.js';
import { boxHitParts } from './structureHitParts.js';
import { warpLineClear, type WarpStructureFootprint, type WarpStructureSource } from '../nav/warpLineStop.js';
import { fillWarpStructureFootprint } from '../galaxy/warpTarget.js';
import { CABLE_CURVE_SEGMENTS, isCablePolylineBlocked } from './cableCurve.js';
import { edgeDistance, isConnectionLineBlocked, type GridNode } from './Grid.js';
import { gateColliderBoxes } from './gateGeometry.js';
import { isHexPadKind } from '../../shared-types/teleport.js';
import {
  HEX_CHAMBER_TURN_STEP, PLATE_TURN_STEP, playerRoomRotationStep, playerStructureRotationStep, pointInOrientedBox, snapPlayerStructureRotation,
  snapRotationToStep, type StructureRotationStep,
  structureHalfExtents, structureTurnedBoxInto, STRUCTURE_KINDS_LIST,
} from '../../shared-types/structureKinds.js';

const DEG = Math.PI / 180;
const ON_BAR = { x: 170 * Math.cos(30 * DEG), y: 170 * Math.sin(30 * DEG) }; // (147.2, 85)

function node(id: string, x: number, y: number, rotDeg: number, halfW: number, halfH: number, kind = ''): GridNode {
  return {
    id, kind, x, y, rot: rotDeg * DEG, radius: Math.hypot(halfW, halfH), halfW, halfH,
    isHub: false, isCapital: false, isConnector: false, maxConnections: 4,
    powerOutput: 0, powerConsumption: 0, isConstructed: true,
  };
}

describe('structureTurnedBoxInto / pointInOrientedBox', () => {
  const t = { hw: 0, hh: 0, cos: 1, sin: 0 };
  it('a 30° step is the real bar; the axis box answers wrongly', () => {
    expect(structureTurnedBoxInto(200, 20, 30, t)).toBe(true);
    expect(pointInOrientedBox(ON_BAR.x, ON_BAR.y, 0, 0, t.hw, t.hh, t.cos, t.sin)).toBe(true);
    expect(pointInOrientedBox(190, 0, 0, 0, t.hw, t.hh, t.cos, t.sin)).toBe(false);
    expect(Math.abs(ON_BAR.y) <= 20).toBe(false); // axis box: miss
  });
  it('60° swaps the stored box back to local extents', () => {
    // nearest quarter of 60° is 90°: stored 20 × 200, local 200 × 20.
    expect(structureTurnedBoxInto(20, 200, 60, t)).toBe(true);
    expect(t.hw).toBe(200); expect(t.hh).toBe(20);
    const p = { x: 170 * Math.cos(60 * DEG), y: 170 * Math.sin(60 * DEG) };
    expect(pointInOrientedBox(p.x, p.y, 0, 0, t.hw, t.hh, t.cos, t.sin)).toBe(true);
  });
  it('a quarter turn (or none) is the stored axis box', () => {
    for (const r of [undefined, 0, 90, 180, 270]) {
      expect(structureTurnedBoxInto(20, 200, r, t)).toBe(false);
      expect([t.hw, t.hh, t.cos, t.sin]).toEqual([20, 200, 1, 0]);
    }
  });
});

describe('weapon ray / projectile sweep vs a turned structure', () => {
  // A structure's hit parts are kind-frame polygons turned by its angle
  // (structure shapes S1a): the bar's one part, local 200 × 20.
  const BAR = boxHitParts(200, 20), R = Math.hypot(200, 20);
  const ray = (x: number, deg: number, hw = 0) => wreckRayHit(BAR, R, x, 300, 0, -1, 1000, 0, 0, deg * DEG, hw);
  const sweep = (x: number, deg: number) => wreckSweepHit(BAR, R, x, 300, 0, -600, 1, 0, 0, deg * DEG, true);
  it('ray: x = 190 misses the turned bar, x = 147 hits it', () => {
    expect(ray(190, 0)).not.toBeNull(); // axis: wrong hit
    expect(ray(190, 30)).toBeNull();
    const t = ray(ON_BAR.x, 30);
    expect(t).not.toBeNull();
    // Enters above the bar's centreline (y 85), well before the axis box (y 20).
    expect(t!).toBeLessThan(300 - 85);
    expect(t!).toBeGreaterThan(300 - 85 - 40);
  });
  it('ray: a wide beam turns too', () => {
    expect(ray(190, 30, 2)).toBeNull();
  });
  it('ray at a quarter turn matches the swapped axis box', () => {
    const tall = boxHitParts(20, 200), RT = Math.hypot(20, 200);
    for (const x of [0, 15, 19, 25]) {
      const axis = wreckRayHit(tall, RT, x, 300, 0, -1, 1000, 0, 0, 0);
      for (const r of [90, 270]) {
        const got = ray(x, r);
        if (axis === null) expect(got).toBeNull();
        else expect(got!).toBeCloseTo(axis, 9);
      }
    }
  });
  it('projectile sweep: misses the turned bar where the axis box hits', () => {
    expect(sweep(190, 0)).not.toBeNull();
    expect(sweep(190, 30)).toBeNull();
    expect(sweep(ON_BAR.x, 30)).not.toBeNull();
    expect(sweep(190, 180)!.entry).toBeCloseTo(sweep(190, 0)!.entry, 9);
  });
});

describe('grid: edge distance and line of sight use the turned box', () => {
  it('edgeDistance: a 30° bar is nearer than its axis box says', () => {
    const a = node('a', 0, 0, 30, 200, 20);
    const b = node('b', 0, 60, 0, 20, 20);
    // Axis rule: 60 - 20 - 20 = 20. The turned bar's top edge is 4.64 below
    // b's corner (20, 40): local y = -20·sin30 + 40·cos30 - 20.
    expect(edgeDistance(a, b)).toBeCloseTo(-10 + 40 * Math.cos(30 * DEG) - 20, 6);
  });
  it('edgeDistance at quarter turns is the old axis rule exactly', () => {
    const a = node('a', 0, 0, 90, 20, 200);
    const b = node('b', 70, 260, 180, 30, 10);
    expect(edgeDistance(a, b)).toBe(Math.hypot(70 - 50, 260 - 210));
  });
  it('isConnectionLineBlocked: the x = 190 line passes a turned bar', () => {
    const bar = node('bar', 0, 0, 30, 200, 20);
    const a = node('a', 190, 400, 0, 5, 5);
    const b = node('b', 190, -400, 0, 5, 5);
    expect(isConnectionLineBlocked(a, b, new Map([['bar', bar]]))).toBe(false);
    const axisBar = node('bar', 0, 0, 0, 200, 20);
    expect(isConnectionLineBlocked(a, b, new Map([['bar', axisBar]]))).toBe(true);
    const a2 = node('a', ON_BAR.x, 400, 0, 5, 5);
    const b2 = node('b', ON_BAR.x, -400, 0, 5, 5);
    expect(isConnectionLineBlocked(a2, b2, new Map([['bar', bar]]))).toBe(true);
  });
});

/** A straight cable from (x0, y) to (x1, y) as a flattened polyline. */
function straightCable(x0: number, y0: number, x1: number, y1: number): { poly: Float64Array; box: { x0: number; y0: number; x1: number; y1: number } } {
  const poly = new Float64Array((CABLE_CURVE_SEGMENTS + 1) * 2);
  for (let i = 0; i <= CABLE_CURVE_SEGMENTS; i++) {
    const t = i / CABLE_CURVE_SEGMENTS;
    poly[i * 2] = x0 + (x1 - x0) * t; poly[i * 2 + 1] = y0 + (y1 - y0) * t;
  }
  return { poly, box: { x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) } };
}

describe('cable routing: turned bodies and turned landing pads', () => {
  it('a cable along x = 190 passes a turned bar body', () => {
    const bar = node('bar', 0, 0, 30, 200, 20);
    const a = node('a', 190, 400, 0, 5, 5);
    const b = node('b', 190, -400, 0, 5, 5);
    const { poly, box } = straightCable(190, 400, 190, -400);
    expect(isCablePolylineBlocked(a, b, poly, box, new Map([['bar', bar]]))).toBe(false);
    expect(isCablePolylineBlocked(a, b, poly, box, new Map([['bar', node('bar', 0, 0, 0, 200, 20)]]))).toBe(true);
  });
  it("a cable through a 30° freight dock's turned pad corner is blocked (the axis pad misses it)", () => {
    // structure-shapes S9: the dock is the only pad kind (the Capital lost its
    // crane bay). Dock pad: local centre (0, 460), 900 × 500. Local point
    // (420, 200) from the pad centre is inside the turned pad; in world it is
    // y ≈ 781.6, above the axis pad's top (460 + 250 = 710) and off the body.
    const c = Math.cos(30 * DEG), s = Math.sin(30 * DEG);
    const padX = -460 * s, padY = 460 * c;
    const px = padX + 420 * c - 200 * s, py = padY + 420 * s + 200 * c;
    const ext = structureHalfExtents('freight_dock', 30);
    const dock = node('dock', 0, 0, 30, ext.hw, ext.hh, 'freight_dock');
    const a = node('a', px - 15, py, 0, 1, 1);
    const b = node('b', px + 15, py, 0, 1, 1);
    const { poly, box } = straightCable(px - 15, py, px + 15, py);
    expect(isCablePolylineBlocked(a, b, poly, box, new Map([['dock', dock]]))).toBe(true);
    expect(isConnectionLineBlocked(a, b, new Map([['dock', dock]]))).toBe(true);
    // The same dock unturned has its pad elsewhere: clear.
    const dock0 = node('dock', 0, 0, 0, 500, 200, 'freight_dock');
    expect(isCablePolylineBlocked(a, b, poly, box, new Map([['dock', dock0]]))).toBe(false);
  });
});

describe('warp line vs a turned structure', () => {
  const fp: WarpStructureFootprint = { x: 0, y: 0, halfW: 200, halfH: 20, rotDeg: undefined, angle: 0, parts: boxHitParts(200, 20) };
  const src = (rotDeg: number | undefined): WarpStructureSource => ({
    count: 1,
    footprint(_i, out) { out.x = fp.x; out.y = fp.y; out.halfW = fp.halfW; out.halfH = fp.halfH; out.rotDeg = rotDeg; out.angle = (rotDeg ?? 0) * DEG; out.parts = fp.parts; },
  });
  it('the x = 190 line is clear past a turned bar, blocked by the axis box', () => {
    expect(warpLineClear(null, src(30), 190, 500, 190, -500)).toBe(true);
    expect(warpLineClear(null, src(undefined), 190, 500, 190, -500)).toBe(false);
    expect(warpLineClear(null, src(30), ON_BAR.x, 500, ON_BAR.x, -500)).toBe(false);
  });
  it('a start inside the turned box is skipped (never behind the start)', () => {
    expect(warpLineClear(null, src(30), ON_BAR.x, ON_BAR.y, ON_BAR.x + 1000, ON_BAR.y)).toBe(true);
  });
  it('fillWarpStructureFootprint (both sides) carries the turn only at a 30° step, never for a gate', () => {
    const out: WarpStructureFootprint = { x: 0, y: 0, halfW: 0, halfH: 0, angle: 0, parts: [] };
    expect(fillWarpStructureFootprint('solar', 0, 0, 30, null, out).rotDeg).toBe(30);
    expect(fillWarpStructureFootprint('solar', 0, 0, 90, null, out).rotDeg).toBeUndefined();
    expect(fillWarpStructureFootprint('solar', 0, 0, undefined, null, out).rotDeg).toBeUndefined();
    expect(fillWarpStructureFootprint('shield_gate', 0, 0, 30, boxHitParts(1, 1), out).rotDeg).toBeUndefined();
  });
});

describe('quarter-turn-only kinds (gates, doors, teleporters)', () => {
  it('the step table gives a quarter turn to exactly the kinds with gate part boxes, 60° from 30° to the hex chambers, 30° to the rest', () => {
    for (const k of STRUCTURE_KINDS_LIST) {
      const step = playerStructureRotationStep(k.id);
      if (isHexPadKind(k.id)) { expect([k.id, step]).toEqual([k.id, HEX_CHAMBER_TURN_STEP]); continue; }
      // The live ring fortress fills its hex plate: it turns by the plate's 60°.
      if (k.id === 'capital') { expect(step).toBe(PLATE_TURN_STEP); continue; }
      expect([k.id, step.stepDeg === 90]).toEqual([k.id, gateColliderBoxes(k.id) !== null]);
      expect([k.id, step.stepDeg, step.offsetDeg]).toEqual([k.id, gateColliderBoxes(k.id) !== null ? 90 : 30, 0]);
      expect(Object.isFrozen(step)).toBe(true);
    }
  });
  it('the player snap refuses a 30° step for them on a deck room (one rule both sides)', () => {
    expect(snapPlayerStructureRotation(30, true, 'shield_gate')).toBe(0);
    expect(snapPlayerStructureRotation(60, true, 'teleporter')).toBe(90);
    expect(playerRoomRotationStep(true, 'shield_airlock').stepDeg).toBe(90);
    expect(snapPlayerStructureRotation(30, true, 'solar')).toBe(30);
    expect(playerRoomRotationStep(true, 'solar').stepDeg).toBe(30);
    expect(playerRoomRotationStep(false, 'solar').stepDeg).toBe(90);
    expect(snapPlayerStructureRotation(30, true)).toBe(30);
  });
  it('a 60° step from a 30° offset (the hex chamber, S7)', () => {
    const hexStep: StructureRotationStep = playerStructureRotationStep('teleporter');
    expect(hexStep).toEqual({ stepDeg: 60, offsetDeg: 30 });
    expect([0, 29, 31, 60, 89, 91, 150, 330, 359, -30, 400].map((d) => snapRotationToStep(d, hexStep)))
      .toEqual([30, 30, 30, 90, 90, 90, 150, 330, 330, 330, 30]);
  });
});
