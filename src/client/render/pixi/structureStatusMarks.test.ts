import { describe, expect, it } from 'vitest';
import type { Graphics } from 'pixi.js';
import { structureFootprintHalf } from '../../../shared-types/structureKinds.js';
import { drawNoPowerChip, drawStatusBar, NO_POWER_CHIP_PX, STATUS_BAR_MAX_H_PX, STATUS_BAR_MAX_W_PX } from './structureStatusMarks.js';

/** Records the rects drawStatusBar draws: [track, fill]. */
function recorder(): { g: Graphics; rects: { x: number; y: number; w: number; h: number }[] } {
  const rects: { x: number; y: number; w: number; h: number }[] = [];
  const g = {
    rect(x: number, y: number, w: number, h: number) { rects.push({ x, y, w, h }); return g; },
    fill() { return g; },
  };
  return { g: g as unknown as Graphics, rects };
}

describe('drawStatusBar (construction / reclaim / charge bar above a structure)', () => {
  it('a huge structure (Shipyard, r 567) keeps its bar a small bar on screen, not ~570 px wide', () => {
    // Owner play-test, sideways phone ~863x400 in Build mode: a Shipyard under
    // construction drew a 2r-wide, 0.18r-thick bar (~560 px x 50 px on screen)
    // across the HUD and the inspector.
    const scale = 0.5; // world -> screen px (default zoom)
    const { g, rects } = recorder();
    drawStatusBar(g, 1000, 2000, 567, 0.4, 0x66ccff, scale);
    const [track, fill] = rects;
    expect(track!.w * scale).toBeLessThanOrEqual(STATUS_BAR_MAX_W_PX);
    expect(track!.h * scale).toBeLessThanOrEqual(STATUS_BAR_MAX_H_PX);
    // Still centred over the structure, the fill a share of the track.
    expect(track!.x + track!.w / 2).toBeCloseTo(1000);
    expect(fill!.x).toBe(track!.x);
    expect(fill!.w).toBeCloseTo(track!.w * 0.4);
    expect(fill!.h).toBe(track!.h);
    // Above the structure's bounding circle.
    expect(track!.y + track!.h).toBeLessThan(2000 - 567);
  });

  it('a small structure keeps its old bar (2r wide, max(3, 0.18r) thick)', () => {
    const { g, rects } = recorder();
    drawStatusBar(g, 0, 0, 40, 1, 0x66ccff, 0.5);
    expect(rects[0]!.w).toBeCloseTo(80);
    expect(rects[0]!.h).toBeCloseTo(7.2);
    expect(rects[0]!.x).toBeCloseTo(-40);
  });

  it('clamps the fill to the track', () => {
    const { g, rects } = recorder();
    drawStatusBar(g, 0, 0, 567, 3, 0x66ccff, 0.5);
    expect(rects[1]!.w).toBeCloseTo(rects[0]!.w);
    const r2 = recorder();
    drawStatusBar(r2.g, 0, 0, 567, -1, 0x66ccff, 0.5);
    expect(r2.rects[1]!.w).toBe(0);
  });
});

describe('drawNoPowerChip (out-of-power mark above a structure)', () => {
  /** Records the chip square and every path point; fails on a raw arc(). */
  function chipRecorder() {
    const out = { rr: [] as { x: number; y: number; w: number; h: number }[], pts: [] as [number, number][], strokes: [] as number[], fills: 0 };
    const g = {
      roundRect(x: number, y: number, w: number, h: number) { out.rr.push({ x, y, w, h }); return g; },
      moveTo(x: number, y: number) { out.pts.push([x, y]); return g; },
      lineTo(x: number, y: number) { out.pts.push([x, y]); return g; },
      arc() { throw new Error('raw arc(): use arcSubpath'); },
      fill() { out.fills++; return g; },
      stroke(s: { width: number }) { out.strokes.push(s.width); return g; },
    };
    return { g: g as unknown as Graphics, out };
  }

  it('is the same small size on screen at any zoom, never a world-sized glyph', () => {
    // The old slashed bolt was 0.56r tall in world units: ~160 px on a
    // Shipyard (r 567) at default zoom. The chip stays NO_POWER_CHIP_PX.
    for (const scale of [0.05, 0.5, 2]) {
      const { g, out } = chipRecorder();
      drawNoPowerChip(g, 1000, 2000, 'shipyard', 0, scale, 0);
      const sq = out.rr[0]!;
      expect(sq.w * scale).toBeCloseTo(NO_POWER_CHIP_PX);
      expect(sq.h * scale).toBeCloseTo(NO_POWER_CHIP_PX);
      for (const w of out.strokes) expect(w * scale).toBeGreaterThanOrEqual(1); // >= 1 CSS px line
      // Centred over the structure, just above its footprint box's top edge
      // (not the bounding circle, which floated it far above the art).
      const hh = structureFootprintHalf('shipyard').hh;
      expect(sq.x + sq.w / 2).toBeCloseTo(1000);
      expect(sq.y + sq.h).toBeLessThan(2000 - hh);
      expect(sq.y + sq.h).toBeGreaterThan(2000 - hh - 5 / scale);
      // Every glyph point inside the chip.
      for (const [x, y] of out.pts) {
        expect(x).toBeGreaterThanOrEqual(sq.x); expect(x).toBeLessThanOrEqual(sq.x + sq.w);
        expect(y).toBeGreaterThanOrEqual(sq.y); expect(y).toBeLessThanOrEqual(sq.y + sq.h);
      }
    }
  });

  it('a quarter-turned structure sits the chip on its turned box (the long side across)', () => {
    const fp = structureFootprintHalf('shipyard');
    const { g, out } = chipRecorder();
    drawNoPowerChip(g, 0, 0, 'shipyard', Math.PI / 2, 1, 0);
    const sq = out.rr[0]!;
    expect(sq.y + sq.h).toBeCloseTo(-fp.hw - 3);
  });

  it('draws the power symbol: a ring open at the top and a bar through the gap', () => {
    const { g, out } = chipRecorder();
    drawNoPowerChip(g, 0, 0, 'smelter', 0, 1, 0);
    const cy = -structureFootprintHalf('smelter').hh - NO_POWER_CHIP_PX / 2 - 3;
    // No ring point sits in the gap straight above the centre (except the bar).
    const ring = out.pts.slice(0, -2);
    for (const [x, y] of ring) if (y < cy - 2) expect(Math.abs(x)).toBeGreaterThan(1.5);
    const [top, bottom] = out.pts.slice(-2);
    expect(top![0]).toBe(0); expect(bottom![0]).toBe(0);
    expect(top![1]).toBeLessThan(bottom![1]);
  });
});
