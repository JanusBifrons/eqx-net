import { describe, it, expect } from 'vitest';
import { gunGroupModel } from '../../core/combat/gunGroupModel.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { groupColour } from '../hud/groupColours.js';
import { drawTacticalOverlay, TacticalDrawScratch, TacticalOverlayGeom, TACTICAL_TICK_SPACING, type TacticalSink } from './tacticalOverlay.js';

/** Records circles, closed paths (wedges and range outlines) and strokes. */
function recorder(): TacticalSink & { circles: number[]; circleColours: number[]; closes: number; strokeColours: number[] } {
  const r = {
    circles: [] as number[], circleColours: [] as number[], closes: 0, strokeColours: [] as number[], pendingCircle: -1,
    circle(_x: number, _y: number, rad: number) { r.circles.push(rad); r.pendingCircle = rad; },
    moveTo() {}, lineTo() {},
    closePath() { r.closes++; },
    fill() {},
    stroke(st: { color: number }) {
      r.strokeColours.push(st.color);
      if (r.pendingCircle >= 0) { r.circleColours.push(st.color); r.pendingCircle = -1; }
    },
  };
  return r;
}

describe('tactical overlay (battleship)', () => {
  const model = gunGroupModel(getShipKind('battleship'));

  it('one range outline per gun group, in its group colour; ticks every 10 km', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model, 1);
    expect(geom.groupCount).toBe(model.groups.length);
    model.groups.forEach((grp, gi) => {
      expect(geom.groups[gi]!.reach).toBe(grp.reach);
      expect(geom.groups[gi]!.colour).toBe(groupColour(grp.colour));
    });
    const maxReach = Math.max(...model.groups.map((g) => g.reach));
    expect(geom.tickCount).toBe(Math.floor(maxReach / TACTICAL_TICK_SPACING));

    const g = recorder();
    const s = new TacticalDrawScratch();
    drawTacticalOverlay(g, geom, 100, 200, 0.3, 0.05, s);
    // Outlines from the turrets (tacticalOverlay.reach.test.ts), drawn last, one per group.
    expect(g.circles).toEqual([]);
    expect(g.strokeColours.slice(-model.groups.length)).toEqual(model.groups.map((grp) => groupColour(grp.colour)));
    expect(s.rings).toBe(model.groups.length);
    expect(s.ticks).toBe(geom.tickCount);
  });

  it('a wedge only for groups whose arcs do not close the circle', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model, 1);
    const byId = new Map(model.groups.map((grp, gi) => [grp.slotId, geom.groups[gi]!.arcCount]));
    // main: fore + aft ±135° cover all round; aa: port + starboard ±92° overlap; sec: two ±80° broadsides.
    expect(byId.get('main')).toBe(0);
    expect(byId.get('aa')).toBe(0);
    expect(byId.get('sec')).toBe(2);
    const g = recorder();
    const s = new TacticalDrawScratch();
    drawTacticalOverlay(g, geom, 0, 0, 0, 1, s);
    expect(s.wedges).toBe(2);
    expect(g.closes).toBe(2 + model.groups.length);
  });

  it('set() with the same model is a no-op; null clears', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model, 1);
    const first = geom.groups[0];
    geom.set(model, 1);
    expect(geom.groups[0]).toBe(first);
    geom.set(null, 0);
    expect(geom.groupCount).toBe(0);
    const s = new TacticalDrawScratch();
    drawTacticalOverlay(recorder(), geom, 0, 0, 0, 1, s);
    expect(s.rings).toBe(0);
  });
});
