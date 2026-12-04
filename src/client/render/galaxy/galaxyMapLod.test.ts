import { describe, it, expect } from 'vitest';
import {
  pxPerHex, detailTier, visibleHexRange, hexInRange, sameRange, copyRange, emptyRange,
  NAME_MIN_PX, BADGE_MIN_PX, TIER_SHAPE, TIER_NAMES, TIER_FULL,
} from './galaxyMapLod.js';
import { scaleForHexesAcross, OPEN_HEXES_ACROSS, fitScale, hexBounds, zoomLimits, initialView } from './galaxyMapView.js';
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

/** Camera transform centring world (cx, cy) at `scale` (as Camera.moveCenter). */
function cam(cx: number, cy: number, scale: number, w: number, h: number): { x: number; y: number } {
  return { x: w / 2 - cx * scale, y: h / 2 - cy * scale };
}

function countVisible(pts: { x: number; y: number }[], scale: number, cx: number, cy: number, w: number, h: number): number {
  const t = cam(cx, cy, scale, w, h);
  const range = visibleHexRange(t.x, t.y, scale, w, h, R, emptyRange());
  return pts.filter((p) => hexInRange(p.x, p.y, R, range)).length;
}

describe('galaxyMapLod', () => {
  it('pxPerHex is one on-screen hex pitch', () => {
    expect(pxPerHex(1, R)).toBeCloseTo(PITCH);
    expect(pxPerHex(0.5, R)).toBeCloseTo(PITCH / 2);
  });

  it('detailTier: shape below names, names below badges, badges above', () => {
    expect(detailTier(0)).toBe(TIER_SHAPE);
    expect(detailTier(NAME_MIN_PX - 0.01)).toBe(TIER_SHAPE);
    expect(detailTier(NAME_MIN_PX)).toBe(TIER_NAMES);
    expect(detailTier(BADGE_MIN_PX - 0.01)).toBe(TIER_NAMES);
    expect(detailTier(BADGE_MIN_PX)).toBe(TIER_FULL);
    expect(detailTier(400)).toBe(TIER_FULL);
  });

  it('a phone (915×412 css px) opens with names on, badges off; the whole-map fit is shape only', () => {
    const [w, h] = [915, 412];
    const open = pxPerHex(scaleForHexesAcross(OPEN_HEXES_ACROSS, w, h, R), R);
    expect(detailTier(open)).toBe(TIER_NAMES);
    const fit = fitScale(hexBounds(blob(9), R), w, h, 0.9);
    expect(detailTier(pxPerHex(fit, R))).toBe(TIER_SHAPE);
  });

  it('names show at the real opening view: Pixel 7 landscape (863×360 layer), current sector at 0,0', () => {
    // The in-game warp map as the layer opens it (GalaxyMapLayer.resize): 6 hexes
    // across a 360 px short side is EXACTLY 60 px per hex, and the float maths
    // (√3·64·scale) lands a hair under NAME_MIN_PX — the stills showed no names.
    const [w, h] = [863, 360];
    const pts = blob(9);
    const bounds = hexBounds(pts, R);
    const fit = fitScale(bounds, w, h, 0.9);
    const view = initialView({ x: 0, y: 0 }, bounds, fit, zoomLimits(fit, w, h, R), w, h, R);
    expect(detailTier(pxPerHex(view.scale, R))).toBeGreaterThanOrEqual(TIER_NAMES);
    expect(countVisible(pts, view.scale, view.cx, view.cy, w, h)).toBeGreaterThan(20);
  });

  it('visibleHexRange covers the screen plus a one-hex margin', () => {
    const [w, h] = [915, 412];
    const scale = scaleForHexesAcross(OPEN_HEXES_ACROSS, w, h, R);
    const t = cam(0, 0, scale, w, h);
    const r = visibleHexRange(t.x, t.y, scale, w, h, R, emptyRange());
    // World-space screen edges, in whole cells.
    const left = Math.floor(-t.x / scale / PITCH);
    const right = Math.floor((w - t.x) / scale / PITCH);
    expect(r.c0).toBe(left - 1);
    expect(r.c1).toBe(right + 1);
    // A hex centred just past the left edge is still in; one far off is out.
    expect(hexInRange(-w / 2 / scale - PITCH * 0.5, 0, R, r)).toBe(true);
    expect(hexInRange(-w / 2 / scale - PITCH * 3, 0, R, r)).toBe(false);
    expect(hexInRange(0, h / scale * 2, R, r)).toBe(false);
  });

  it('only a fraction of a ~250-sector map is in range at the opening view', () => {
    const pts = blob(9); // 271 sectors
    const [w, h] = [915, 412];
    const n = countVisible(pts, scaleForHexesAcross(OPEN_HEXES_ACROSS, w, h, R), 0, 0, w, h);
    expect(n).toBeGreaterThan(60);
    expect(n).toBeLessThan(pts.length * 0.6);
  });

  it('a zero or negative scale / screen gives an empty range', () => {
    const r = visibleHexRange(0, 0, 0, 100, 100, R, emptyRange());
    expect(r.c0).toBeGreaterThan(r.c1);
    expect(hexInRange(0, 0, R, r)).toBe(false);
    const r2 = visibleHexRange(0, 0, 1, 0, 100, R, emptyRange());
    expect(hexInRange(0, 0, R, r2)).toBe(false);
  });

  it('the range only changes when the view crosses a cell boundary', () => {
    const [w, h, scale] = [800, 400, 0.6];
    const a = visibleHexRange(0, 0, scale, w, h, R, emptyRange());
    const b = visibleHexRange(-1, -1, scale, w, h, R, emptyRange()); // sub-cell nudge
    expect(sameRange(a, b)).toBe(true);
    const c = visibleHexRange(-PITCH * scale * 1.01, 0, scale, w, h, R, emptyRange());
    expect(sameRange(a, c)).toBe(false);
    copyRange(b, c);
    expect(sameRange(b, c)).toBe(true);
  });

  it('writes into the caller range without allocating a new one', () => {
    const out = emptyRange();
    expect(visibleHexRange(0, 0, 1, 100, 100, R, out)).toBe(out);
  });
});
