/**
 * Tactical overlay range outlines are drawn from the turrets (owner
 * 2026-11-28): each gun group's outline is the outer boundary of its mounts'
 * reach circles (convex hull of the mounts, offset by the reach), the same
 * per-mount gate the guns fire on (`mountInReach`), not a circle at the
 * ship's centre.
 */
import { describe, it, expect } from 'vitest';
import { gunGroupModel } from '../../core/combat/gunGroupModel.js';
import { mountInReach } from '../../core/combat/mountReach.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shipExtent } from './art/fields.js';
import { drawTacticalOverlay, TacticalDrawScratch, TacticalOverlayGeom, TACTICAL_LOOK, type TacticalSink } from './tacticalOverlay.js';

type Pt = { x: number; y: number };

/** Records every path stroked at the ring alpha, with its colour (Pixi space). */
function ringRecorder(): TacticalSink & { rings: Array<{ colour: number; pts: Pt[] }> } {
  let path: Pt[] = [];
  const r = {
    rings: [] as Array<{ colour: number; pts: Pt[] }>,
    circle(x: number, y: number, rad: number) {
      for (let i = 0; i < 720; i++) path.push({ x: x + Math.cos((i / 720) * Math.PI * 2) * rad, y: y + Math.sin((i / 720) * Math.PI * 2) * rad });
    },
    moveTo(x: number, y: number) { path.push({ x, y }); },
    lineTo(x: number, y: number) { path.push({ x, y }); },
    closePath() {},
    stroke(st: { color: number; alpha: number }) {
      if (st.alpha === TACTICAL_LOOK.ringAlpha) r.rings.push({ colour: st.color, pts: path });
      path = [];
    },
  };
  return r;
}

function inside(poly: ReadonlyArray<Pt>, x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

describe('tactical overlay range outline from the turrets (battleship)', () => {
  const kind = getShipKind('battleship');
  const model = gunGroupModel(kind);
  const geom = new TacticalOverlayGeom();
  geom.set(model, shipExtent(kind.id));
  const X = 1200, Y = -800, ANGLE = 0.6, SCALE = 0.05;
  const ca = Math.cos(ANGLE), sa = Math.sin(ANGLE);
  /** A mount's game-world position. */
  const mountAt = (lx: number, ly: number): Pt => ({ x: X + lx * ca - ly * sa, y: Y + lx * sa + ly * ca });
  const draw = (): ReturnType<typeof ringRecorder> => {
    const g = ringRecorder();
    drawTacticalOverlay(g, geom, X, Y, ANGLE, SCALE, new TacticalDrawScratch());
    return g;
  };

  it('one outline per gun group, in group order', () => {
    expect(draw().rings.length).toBe(model.groups.length);
  });

  it('a point just inside a bow AA mount\'s reach, outside the old centre circle, is inside the AA outline', () => {
    const gi = model.groups.findIndex((grp) => grp.slotId === 'aa');
    const aa = model.groups[gi]!;
    const bow = aa.mounts.reduce((best, m) => (Math.hypot(m.mount.localX, m.mount.localY) > Math.hypot(best.mount.localX, best.mount.localY) ? m : best));
    const off = Math.hypot(bow.mount.localX, bow.mount.localY);
    // Out along the mount's offset direction from the centre, 20 u inside its reach.
    const ux = bow.mount.localX / off, uy = bow.mount.localY / off;
    const d = off + bow.reach - 20;
    const p = mountAt(ux * d, uy * d);
    expect(Math.hypot(p.x - X, p.y - Y)).toBeGreaterThan(aa.reach);
    const m = mountAt(bow.mount.localX, bow.mount.localY);
    expect(mountInReach(p.x - m.x, p.y - m.y, bow.reach, null)).toBe(true);
    expect(inside(draw().rings[gi]!.pts, p.x, -p.y)).toBe(true);
  });

  it('every drawn outline point sits on the reach of its group\'s nearest mount (the mountInReach boundary)', () => {
    const g = draw();
    model.groups.forEach((grp, gi) => {
      const mounts = grp.mounts.map((m) => ({ at: mountAt(m.mount.localX, m.mount.localY), reach: m.reach }));
      for (const q of g.rings[gi]!.pts) {
        const wx = q.x, wy = -q.y;
        const near = Math.min(...mounts.map((m) => Math.hypot(wx - m.at.x, wy - m.at.y) - m.reach));
        expect(Math.abs(near)).toBeLessThan(1e-6 * grp.reach + 1e-6);
        expect(mounts.some((m) => mountInReach(wx - m.at.x, wy - m.at.y, m.reach + 1e-3, null))).toBe(true);
        expect(mounts.some((m) => mountInReach(wx - m.at.x, wy - m.at.y, m.reach - 1, null))).toBe(false);
      }
    });
  });

  it('every point any of a group\'s mounts reaches is inside its outline; points past it are out of every mount\'s reach', () => {
    const g = draw();
    model.groups.forEach((grp, gi) => {
      const poly = g.rings[gi]!.pts;
      const mounts = grp.mounts.map((m) => ({ at: mountAt(m.mount.localX, m.mount.localY), reach: m.reach }));
      const span = grp.reach * 1.2 + shipExtent(kind.id);
      let seed = 7;
      const rnd = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      for (let i = 0; i < 1500; i++) {
        const x = X + (rnd() * 2 - 1) * span, y = Y + (rnd() * 2 - 1) * span;
        const isIn = inside(poly, x, -y);
        if (mounts.some((m) => mountInReach(x - m.at.x, y - m.at.y, m.reach - 5, null))) expect(isIn).toBe(true);
        if (!isIn) expect(mounts.some((m) => mountInReach(x - m.at.x, y - m.at.y, m.reach, null))).toBe(false);
      }
    });
  });
});
