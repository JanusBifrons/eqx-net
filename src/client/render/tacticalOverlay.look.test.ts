/**
 * Owner review of #1400 stills: overlapping wedges "acting additive", the
 * full-range rings too strong, the arcs not clear. Tactical wedges are
 * outline only (no fill to stack), crisp and clearly visible; the rings and
 * ticks sit fainter than the wedge outlines.
 */
import { describe, it, expect } from 'vitest';
import { gunGroupModel } from '../../core/combat/gunGroupModel.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { groupColour } from '../hud/groupColours.js';
import { shipExtent } from './art/fields.js';
import {
  drawTacticalOverlay, TacticalDrawScratch, TacticalOverlayGeom,
  TACTICAL_LOOK, TACTICAL_TICK_COLOUR, TACTICAL_TURRET_WEDGE_HULL_PX, type TacticalSink,
} from './tacticalOverlay.js';

interface Stroke { color: number; alpha: number; width: number; closed: boolean; circle: boolean }
function recorder(): TacticalSink & { fills: number; strokes: Stroke[] } {
  let closed = false, circle = false;
  const r = {
    fills: 0, strokes: [] as Stroke[],
    circle() { circle = true; }, moveTo() {}, lineTo() {},
    closePath() { closed = true; },
    fill() { r.fills++; },
    stroke(st: { color: number; alpha: number; width: number }) { r.strokes.push({ ...st, closed, circle }); closed = false; circle = false; },
  };
  return r;
}

describe('tactical overlay look (battleship)', () => {
  const kind = getShipKind('battleship');
  const model = gunGroupModel(kind);
  const hull = shipExtent(kind.id);
  const colours = new Set(model.groups.map((g) => groupColour(g.colour)));
  const cases: Array<[string, number]> = [
    ['zoomed out (group wedges)', (TACTICAL_TURRET_WEDGE_HULL_PX * 0.5) / hull],
    ['zoomed in (turret wedges)', (TACTICAL_TURRET_WEDGE_HULL_PX * 1.5) / hull],
  ];

  it.each(cases)('%s: no fills, so overlapping wedges never stack', (_n, scale) => {
    const geom = new TacticalOverlayGeom();
    geom.set(model, hull);
    const g = recorder();
    const s = new TacticalDrawScratch();
    drawTacticalOverlay(g, geom, 10, 20, 0.4, scale, s);
    expect(s.wedges + s.turretWedges).toBeGreaterThan(0);
    expect(g.fills).toBe(0);
  });

  it.each(cases)('%s: wedge outlines crisp and clear, rings and ticks subtler', (_n, scale) => {
    const geom = new TacticalOverlayGeom();
    geom.set(model, hull);
    const g = recorder();
    drawTacticalOverlay(g, geom, 10, 20, 0.4, scale, new TacticalDrawScratch());
    // Draw order: wedges, ticks, then one range outline per group last.
    const rings = g.strokes.slice(-model.groups.length);
    const wedges = g.strokes.slice(0, -model.groups.length).filter((st) => st.closed);
    const ticks = g.strokes.filter((st) => st.color === TACTICAL_TICK_COLOUR && !st.closed && !st.circle);
    expect(wedges.length).toBeGreaterThan(0);
    for (const w of wedges) {
      expect(colours.has(w.color)).toBe(true);
      expect(w.alpha).toBe(TACTICAL_LOOK.wedgeAlpha);
      expect(w.width * scale).toBeCloseTo(TACTICAL_LOOK.wedgeWidthPx, 6);
    }
    expect(TACTICAL_LOOK.wedgeAlpha).toBeGreaterThanOrEqual(0.6);
    expect(TACTICAL_LOOK.wedgeWidthPx).toBeGreaterThanOrEqual(1.5);
    // Subtler than the #1397 rings (alpha 0.338, 1.5 px) and ticks (0.13).
    for (const r of rings) {
      expect(r.alpha).toBeLessThan(0.338);
      expect(r.alpha).toBeLessThan(TACTICAL_LOOK.wedgeAlpha);
      expect(r.width * scale).toBeLessThan(1.5);
    }
    for (const t of ticks) expect(t.alpha).toBeLessThan(0.13);
    expect(rings.length).toBe(model.groups.length);
    expect(ticks.length).toBe(1);
  });
});
