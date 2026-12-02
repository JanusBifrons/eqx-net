import { describe, it, expect } from 'vitest';
import {
  hexBounds, fitScale, scaleForHexesAcross, zoomLimits, clampZoom, initialView, clampPanInto, PAN_EDGE_MARGIN,
  OPEN_HEXES_ACROSS, MAX_ZOOM_HEXES_ACROSS,
} from './galaxyMapView.js';
import { detailTier, pxPerHex, NAME_MIN_PX, TIER_NAMES } from './galaxyMapLod.js';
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

  it('opens a ~250-sector map on the current sector, ~5 hexes across, centred', () => {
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

  it('the opening view shows names with headroom on every phone short side (320–480 px)', () => {
    const centres = blob(9);
    const b = hexBounds(centres, R);
    for (let h = 320; h <= 480; h += 4) {
      const w = Math.round(h * 2.4);
      const fit = fitScale(b, w, h, 0.85);
      const v = initialView({ x: 0, y: 0 }, b, fit, zoomLimits(fit, w, h, R, 4), w, h, R);
      const px = pxPerHex(v.scale, R);
      expect(detailTier(px)).toBeGreaterThanOrEqual(TIER_NAMES);
      expect(px).toBeGreaterThanOrEqual(NAME_MIN_PX * 1.15);
    }
  });

  it('fully zoomed out, an off-origin map dragged off the edge is pulled back fully on screen', () => {
    const [w, h] = [863, 360];
    // A strip of 12 map copies to the right of the origin, like EQX_GALAXY_SECTORS=x12.
    const b = { minX: -200, minY: -300, maxX: 23_000, maxY: 1500 };
    const fit = fitScale(b, w, h, 0.85);
    // The camera as a drag then wheel zoom-out can leave it: the map mostly off the right edge.
    const t = { x: w * 0.9, y: h / 2, scale: { x: fit } };
    clampPanInto(t, b, w, h);
    // The whole map is on screen with a margin on every side.
    expect(t.x + b.minX * fit).toBeGreaterThan(0);
    expect(t.x + b.maxX * fit).toBeLessThan(w);
    expect(t.y + b.minY * fit).toBeGreaterThan(0);
    expect(t.y + b.maxY * fit).toBeLessThan(h);
  });

  it('a small map that fits the screen can still be dragged, but never off screen (CI 21-sector map)', () => {
    // Regression: the old clamp pinned a map that fits to its middle, so the
    // opening view of the 21-sector map ignored every drag (galaxy-map-pan-zoom e2e).
    const [w, h] = [914, 411];
    const b = { minX: -300, minY: -260, maxX: 300, maxY: 260 };
    const s = 0.3; // the whole map (180×156 px) fits with room to spare
    const t = { x: w / 2, y: h / 2, scale: { x: s } };
    t.x -= 140; t.y -= 90; // the e2e drag
    clampPanInto(t, b, w, h);
    expect(Math.abs(t.x - (w / 2 - 140)) + Math.abs(t.y - (h / 2 - 90))).toBeLessThan(1e-9);
    const far = { x: w / 2 - 5000, y: h / 2 + 5000, scale: { x: s } };
    clampPanInto(far, b, w, h);
    expect(far.x + b.minX * s).toBeGreaterThanOrEqual(w * PAN_EDGE_MARGIN - 1e-6);
    expect(far.y + b.maxY * s).toBeLessThanOrEqual(h * (1 - PAN_EDGE_MARGIN) + 1e-6);
  });

  it('zoomed in, panning is free inside the map but the map never leaves the screen centre', () => {
    const [w, h] = [863, 360];
    const b = { minX: -200, minY: -300, maxX: 23_000, maxY: 1500 };
    const s = 0.5;
    const t = { x: w / 2 - 5000 * s, y: h / 2 - 100 * s, scale: { x: s } };
    clampPanInto(t, b, w, h);
    expect((w / 2 - t.x) / s).toBeCloseTo(5000);
    expect((h / 2 - t.y) / s).toBeCloseTo(100);
    const off = { x: w / 2 + 90_000 * s, y: h / 2, scale: { x: s } };
    clampPanInto(off, b, w, h);
    expect((w / 2 - off.x) / s).toBeCloseTo(b.minX);
  });
});
