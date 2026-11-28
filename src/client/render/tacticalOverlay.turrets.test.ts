/**
 * Tactical overlay, zoomed in (slice 5): each arc-limited turret gets its own
 * short swing wedge from its mount on the hull, in its group colour; the
 * group wedges give way to them. All-round mounts get none.
 */
import { describe, it, expect } from 'vitest';
import { gunGroupModel, type GunGroupModel } from '../../core/combat/gunGroupModel.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { groupColour } from '../hud/groupColours.js';
import { shipExtent } from './art/fields.js';
import { isArcLimited } from './pixi/connectorVisual.js';
import {
  drawTacticalOverlay, TacticalDrawScratch, TacticalOverlayGeom,
  TACTICAL_TURRET_WEDGE_HULL_PX, TACTICAL_TURRET_WEDGE_PX, type TacticalSink,
} from './tacticalOverlay.js';

/** Records each closed path's first point (its pie centre), its farthest point and its stroke colour. */
function recorder(): TacticalSink & { wedges: Array<{ x: number; y: number; far: number; colour: number }> } {
  let start: { x: number; y: number } | null = null;
  let far = 0;
  let closed: { x: number; y: number; far: number } | null = null;
  const r = {
    wedges: [] as Array<{ x: number; y: number; far: number; colour: number }>,
    circle() { start = null; },
    moveTo(x: number, y: number) { start = { x, y }; far = 0; },
    lineTo(x: number, y: number) { if (start) far = Math.max(far, Math.hypot(x - start.x, y - start.y)); },
    closePath() { if (start) closed = { x: start.x, y: start.y, far }; },
    stroke(st: { color: number }) { if (closed) r.wedges.push({ ...closed, colour: st.color }); closed = null; },
  };
  return r;
}

describe('tactical overlay per-turret wedges (battleship)', () => {
  const kind = getShipKind('battleship');
  const model = gunGroupModel(kind);
  const hull = shipExtent(kind.id);
  const limited = model.groups.flatMap((grp) => grp.mounts.filter((m) => isArcLimited(m.arcMin, m.arcMax)).map((m) => ({ m, grp })));
  const zoomIn = (TACTICAL_TURRET_WEDGE_HULL_PX * 1.5) / hull;
  const zoomOut = (TACTICAL_TURRET_WEDGE_HULL_PX * 0.5) / hull;

  it('every battleship turret is arc-limited, AA included, so each gets a wedge', () => {
    expect(limited.length).toBe(model.groups.reduce((n, grp) => n + grp.mounts.length, 0));
    expect(limited.some(({ grp }) => grp.slotId === 'aa')).toBe(true);
  });

  it('an all-round mount gets no wedge', () => {
    const grp = model.groups[0]!;
    const m = grp.mounts[0]!;
    const allRound = { ...m, arcMin: -Math.PI, arcMax: Math.PI };
    const fake: GunGroupModel = { kindId: 'fake', latent: [], groups: [{ ...grp, mounts: [allRound, m] }] };
    const geom = new TacticalOverlayGeom();
    geom.set(fake, hull);
    const s = new TacticalDrawScratch();
    drawTacticalOverlay(recorder(), geom, 0, 0, 0, zoomIn, s);
    expect(s.turretWedges).toBe(1);
  });

  it('zoomed out: group wedges only', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model, hull);
    const s = new TacticalDrawScratch();
    drawTacticalOverlay(recorder(), geom, 0, 0, 0, zoomOut, s);
    expect(s.turretWedges).toBe(0);
    expect(s.wedges).toBe(2);
  });

  it('zoomed in: one short wedge per arc-limited turret at its mount, in its group colour; no group wedges', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model, hull);
    const s = new TacticalDrawScratch();
    const g = recorder();
    const x = 500, y = -300, angle = 0.7;
    drawTacticalOverlay(g, geom, x, y, angle, zoomIn, s);
    expect(s.wedges).toBe(0);
    expect(s.turretWedges).toBe(limited.length);
    // The group range outlines (closed too) are drawn after the wedges.
    expect(g.wedges.length).toBe(limited.length + model.groups.length);
    // The mount sits where MountVisualManager draws it: sprite-local (localX, -localY) turned by the sprite rotation (-angle).
    const sx = x, sy = -y, rot = -angle, c = Math.cos(rot), sn = Math.sin(rot);
    limited.forEach(({ m, grp }, i) => {
      const lx = m.mount.localX, ly = -m.mount.localY;
      const w = g.wedges[i]!;
      expect(w.x).toBeCloseTo(sx + lx * c - ly * sn, 6);
      expect(w.y).toBeCloseTo(sy + lx * sn + ly * c, 6);
      expect(w.far).toBeCloseTo(TACTICAL_TURRET_WEDGE_PX / zoomIn, 3);
      expect(w.colour).toBe(groupColour(grp.colour));
    });
  });
});
