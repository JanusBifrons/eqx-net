/**
 * Tactical overlay in-range brackets (owner 2026-11-28): four corner brackets
 * round every hostile ship a gun group can hit right now (in a turret's
 * reach AND swing), in the colour of the longest-reach group that can; none
 * on a locked target, a neutral, or a hostile in a blind spot. The oracle for
 * "can hit" is the overlay's own coverage stencil geometry (`groupSectors`),
 * built independently of the turret engage test the brackets use.
 */
import { describe, it, expect } from 'vitest';
import { gunGroupModel } from '../../core/combat/gunGroupModel.js';
import { shipHitBound } from '../../core/combat/shipHitShape.js';
import type { SwarmRenderState } from '../../core/contracts/render/SwarmRenderState.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { isOrdnanceOnlyWeapon } from '../../core/combat/pointDefence.js';
import { TacticalOverlayGeom, type TacticalSink, type TacticalStroke } from './tacticalOverlay.js';
import { groupSectors, insideSector, type Sector } from './tacticalStencil.js';
import { drawTacticalBrackets, TacticalBracketScratch, TACTICAL_BRACKET_LOOK } from './tacticalBrackets.js';

type Pt = { x: number; y: number };
type StrokeOp = { style: TacticalStroke; paths: Pt[][] };

function recorder(): TacticalSink & { strokes: StrokeOp[] } {
  let paths: Pt[][] = [];
  const r = {
    strokes: [] as StrokeOp[],
    moveTo(x: number, y: number) { paths.push([{ x, y }]); },
    lineTo(x: number, y: number) { paths[paths.length - 1]!.push({ x, y }); },
    closePath() {},
    fill() { paths = []; },
    cut() { paths = []; },
    stroke(style: TacticalStroke) { r.strokes.push({ style: { ...style }, paths }); paths = []; },
  };
  return r;
}

const kind = getShipKind('battleship');
const model = gunGroupModel(kind);
const geom = new TacticalOverlayGeom();
geom.set(model);
const SCALE = 0.02;
const fighter = getShipKind('fighter');
const bound = shipHitBound('fighter');
/** Point defence can't hit a ship, so its arcs are no reach for a bracket. */
const shipGuns = (g: (typeof model.groups)[number]) => g.mounts.filter((m) => !isOrdnanceOnlyWeapon(m.mount.weaponId));
const sectorsByGroup: Sector[][] = model.groups.map((g) => groupSectors(shipGuns(g), null));
const margin = bound + 60;
/** Groups whose stencil surely contains (x, y) (shrunk by the target's bound + margin). */
const surelyIn = (x: number, y: number): number[] =>
  sectorsByGroup.flatMap((ss, gi) => (ss.some((s) => s.r > margin && insideSector({ ...s, r: s.r - margin }, x, y, 2)) ? [gi] : []));
/** True when group `gi`'s stencil cannot contain (x, y), even grown by the bound + margin. */
const outOf = (gi: number, x: number, y: number): boolean =>
  !sectorsByGroup[gi]!.some((s) => insideSector({ ...s, r: s.r + margin, lo: s.lo - 0.05, span: Math.min(Math.PI * 2, s.span + 0.1) }, x, y, -2));
/** True when no group's stencil can contain (x, y). */
const surelyOut = (x: number, y: number): boolean => sectorsByGroup.every((_, gi) => outOf(gi, x, y));

function hostile(x: number, y: number, extra: Partial<SwarmRenderState> = {}): SwarmRenderState {
  return { x, y, angle: 0, kind: 1, shipKind: 'fighter', radius: fighter.radius, isHostileToLocal: true, ...extra } as SwarmRenderState;
}

function draw(swarm: Map<number, SwarmRenderState>, s = new TacticalBracketScratch()) {
  const g = recorder();
  drawTacticalBrackets(g, geom, swarm, 0, 0, 0, SCALE, -1, s);
  return { g, s };
}

/** Scan points round the hull (game space, subject at the origin heading 0). */
function scan(pred: (x: number, y: number) => boolean): Pt | null {
  const maxR = Math.max(...model.groups.map((g) => g.reach));
  for (let d = 400; d < maxR; d += 250) {
    for (let k = 0; k < 144; k++) {
      const a = (k / 144) * Math.PI * 2, x = Math.cos(a) * d, y = Math.sin(a) * d;
      if (pred(x, y)) return { x, y };
    }
  }
  return null;
}

describe('tactical in-range brackets (battleship)', () => {
  it('the battleship has no fixed guns (the stencil oracle covers every mount)', () => {
    for (const g of model.groups) for (const m of g.mounts) expect(m.arcMax - m.arcMin).toBeGreaterThan(1e-6);
  });

  it('a hostile in reach and swing gets four brackets in that group\'s colour, look per the owner', () => {
    const p = scan((x, y) => { const h = surelyIn(x, y); return h.length === 1 && sectorsByGroup.every((_, gi) => gi === h[0] || outOf(gi, x, y)); });
    expect(p).not.toBeNull();
    const gi = surelyIn(p!.x, p!.y)[0]!;
    const { g, s } = draw(new Map([[7, hostile(p!.x, p!.y)]]));
    expect(s.count).toBe(1);
    expect(g.strokes).toHaveLength(1);
    const st = g.strokes[0]!;
    expect(st.style.color).toBe(geom.groups[gi]!.colour);
    expect(st.style.alpha).toBe(TACTICAL_BRACKET_LOOK.alpha);
    expect(st.style.alpha).toBe(0.6);
    expect(st.style.pixelLine).toBe(true);
    expect(st.paths).toHaveLength(4);
    // Arms 6 screen px; box half = hull radius on screen + 4 px, at least 14 px.
    const half = Math.max(14 / SCALE, fighter.radius + 4 / SCALE);
    for (const path of st.paths) {
      expect(path).toHaveLength(3);
      const corner = path[1]!;
      expect(Math.abs(Math.abs(corner.x - p!.x) - half)).toBeLessThan(1e-6);
      expect(Math.abs(Math.abs(corner.y + p!.y) - half)).toBeLessThan(1e-6);
      expect(Math.hypot(path[0]!.x - corner.x, path[0]!.y - corner.y) * SCALE).toBeCloseTo(6, 6);
      expect(Math.hypot(path[2]!.x - corner.x, path[2]!.y - corner.y) * SCALE).toBeCloseTo(6, 6);
    }
  });

  it('the longest-reach group that can hit it sets the colour', () => {
    const longestOf = (hits: number[]): number => hits.reduce((b, gi) => (model.groups[gi]!.reach > model.groups[b]!.reach ? gi : b), hits[0]!);
    const p = scan((x, y) => {
      const hits = surelyIn(x, y);
      if (new Set(hits.map((gi) => model.groups[gi]!.reach)).size < 2) return false;
      const best = longestOf(hits);
      // Every longer group surely cannot reach it: the answer is unambiguous.
      return model.groups.every((g, gi) => g.reach <= model.groups[best]!.reach || outOf(gi, x, y));
    });
    expect(p).not.toBeNull();
    const longest = longestOf(surelyIn(p!.x, p!.y));
    const { g } = draw(new Map([[7, hostile(p!.x, p!.y)]]));
    expect(g.strokes).toHaveLength(1);
    expect(g.strokes[0]!.style.color).toBe(geom.groups[longest]!.colour);
  });

  it('a hostile within reach but in a blind spot gets none', () => {
    const maxReach = Math.max(...model.groups.map((g) => Math.max(0, ...shipGuns(g).map((m) => m.reach))));
    const p = scan((x, y) => Math.hypot(x, y) < maxReach - 2_000 && surelyOut(x, y));
    expect(p).not.toBeNull();
    const { g, s } = draw(new Map([[7, hostile(p!.x, p!.y)]]));
    expect(s.count).toBe(0);
    expect(g.strokes).toHaveLength(0);
  });

  it('a hostile only point defence can reach gets none (PD shoots missiles, not ships)', () => {
    const pd = model.groups.flatMap((g) => g.mounts).filter((m) => isOrdnanceOnlyWeapon(m.mount.weaponId));
    expect(pd.length, 'the battleship has PD tubs').toBeGreaterThan(0);
    const pdSectors = groupSectors(pd, null);
    const p = scan((x, y) => surelyOut(x, y) && pdSectors.some((s) => s.r > margin && insideSector({ ...s, r: s.r - margin }, x, y, 2)));
    expect(p).not.toBeNull();
    const { s } = draw(new Map([[7, hostile(p!.x, p!.y)]]));
    expect(s.count).toBe(0);
  });

  it('a locked (or locking) target keeps its lock ring: no brackets', () => {
    const p = scan((x, y) => surelyIn(x, y).length > 0)!;
    const s = new TacticalBracketScratch();
    s.locked[0] = 7; s.lockedCount = 1;
    const { g } = draw(new Map([[7, hostile(p.x, p.y)], [8, hostile(p.x, p.y + 1)]]), s);
    expect(s.count).toBe(1); // only the unlocked one
    expect(g.strokes[0]!.paths).toHaveLength(4);
  });

  it('neutrals, rocks and hidden (warping) hostiles get none', () => {
    const p = scan((x, y) => surelyIn(x, y).length > 0)!;
    const { g, s } = draw(new Map([
      [1, hostile(p.x, p.y, { isHostileToLocal: false })],
      [2, hostile(p.x, p.y, { isHostileToLocal: undefined })],
      [3, hostile(p.x, p.y, { kind: 0, shipKind: undefined })],
      [4, hostile(p.x, p.y, { warp: 2 })],
    ]));
    expect(s.count).toBe(0);
    expect(g.strokes).toHaveLength(0);
  });
});
