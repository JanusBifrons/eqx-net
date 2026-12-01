import { describe, it, expect } from 'vitest';
import {
  hexBounds, fitScale, scaleForHexesAcross, zoomLimits, clampZoom, initialView,
  OPEN_HEXES_ACROSS, MAX_ZOOM_HEXES_ACROSS,
} from './galaxyMapView.js';
import { axialToPixel } from '../../../core/hex/hex.js';

const R = 64;
const PITCH = Math.sqrt(3) * R;

/** A compact hex blob of the given axial radius (3r²+3r+1 sectors). */
function blob(radius: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let q = -radius; q <= radius; q++) {
    for (let r = Math.max(-radius, -q - radius); r <= Math.min(radius, -q + radius); r++) out.push(axialToPixel({ q, r }, R));
  }
  return out;
}

/** Hexes across the short side shown at `scale`. */
const hexesAcross = (scale: number, w: number, h: number): number => Math.min(w, h) / (scale * PITCH);

describe('galaxyMapView', () => {
  it('hexBounds pads every centre by the hex radius; empty → zero box', () => {
    expect(hexBounds([{ x: 0, y: 0 }, { x: 100, y: 50 }], R)).toEqual({ minX: -64, minY: -64, maxX: 164, maxY: 114 });
    expect(hexBounds([], R)).toEqual({ minX: 0, minY: 0, maxX: 0, maxY: 0 });
  });

  it('fitScale fits the larger extent into the fraction of the short side', () => {
    const b = { minX: 0, minY: 0, maxX: 1000, maxY: 500 };
    expect(fitScale(b, 2000, 800, 0.5)).toBeCloseTo(400 / 1000);
  });

  it('scaleForHexesAcross shows n pitches across the short side', () => {
    expect(hexesAcross(scaleForHexesAcross(6, 1600, 900, R), 1600, 900)).toBeCloseTo(6);
  });

  it('opens a ~250-sector map on the current sector, ~6 hexes across, centred', () => {
    const centres = blob(9); // 271 sectors, ~19 hexes across
    const [w, h] = [2400, 1080]; // phone landscape, device px
    const b = hexBounds(centres, R);
    const fit = fitScale(b, w, h, 0.6);
    const lim = zoomLimits(fit, w, h, R);
    const cur = centres[40]!;
    const v = initialView(cur, b, fit, lim, w, h, R);
    expect(hexesAcross(v.scale, w, h)).toBeCloseTo(OPEN_HEXES_ACROSS);
    expect(v.cx).toBe(cur.x);
    expect(v.cy).toBe(cur.y);
    // The fit is far more zoomed out (each hex a few px at fit).
    expect(fit).toBeLessThan(v.scale / 4);
  });

  it('no current sector → the fitted view, centred on the map', () => {
    const b = { minX: -100, minY: -50, maxX: 300, maxY: 150 };
    const fit = fitScale(b, 800, 600, 0.85);
    const v = initialView(null, b, fit, zoomLimits(fit, 800, 600, R), 800, 600, R);
    expect(v).toEqual({ scale: fit, cx: 100, cy: 50 });
  });

  it('zoom limits: out to the whole-map fit, in to ~3 hexes across', () => {
    const [w, h] = [2400, 1080];
    const fit = 0.05;
    const lim = zoomLimits(fit, w, h, R);
    expect(lim.min).toBe(fit);
    expect(hexesAcross(lim.max, w, h)).toBeCloseTo(MAX_ZOOM_HEXES_ACROSS);
    expect(clampZoom(0.001, lim)).toBe(fit);
    expect(clampZoom(99, lim)).toBe(lim.max);
    expect(clampZoom(0.5, lim)).toBe(0.5);
  });

  it('floorMax lifts the zoom-in limit (selector focus view); min never exceeds max', () => {
    expect(zoomLimits(0.1, 800, 600, R, 4).max).toBe(4);
    const tiny = zoomLimits(10, 800, 600, R); // a map so small its fit is past 3 across
    expect(tiny.max).toBeGreaterThanOrEqual(tiny.min);
  });

  it('a small map never opens zoomed out past its fit', () => {
    const b = hexBounds([{ x: 0, y: 0 }], R);
    const fit = fitScale(b, 800, 600, 0.6);
    const lim = zoomLimits(fit, 800, 600, R);
    expect(initialView({ x: 0, y: 0 }, b, fit, lim, 800, 600, R).scale).toBeGreaterThanOrEqual(fit);
  });
});
