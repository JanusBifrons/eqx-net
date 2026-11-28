/** The Capital's ring fortress art (structure shapes A-capital), with the
 *  Capital's option-B shape forced LIVE: the plan is drawn from the fortress
 *  parts (`CAPITAL_FORTRESS_PARTS`) and stays inside their footprint. The
 *  switched-off art is locked in `structureStyleC.coreFortress.off.test.ts`. */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../shared-types/structureKinds/outline.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared-types/structureKinds/outline.js')>()),
  STRUCTURE_B_SHAPES_LIVE: new Set(['capital']),
}));

import { buildStructureVisual } from './structureVisuals.js';
import { structureStyleVersion } from './structureStyles.js';
import { artFramePx, capitalFortressLive, CAPITAL_FORTRESS_FOOTPRINT, polyEdgeDist, type Pts } from './structureStyleKit.js';
import { B, FORTRESS_BASTIONS, FORTRESS_COUNTS, FORTRESS_KEEP, FORTRESS_POSTS, FORTRESS_WALLS } from './structureStyleC.coreFortress.js';
import { forgeStructure, MAT } from '../art/fields.js';
import {
  CAPITAL_BOARD_SCALE, CAPITAL_FORTRESS_PARTS, CAPITAL_GATE_DEG, CAPITAL_GATE_HALF_WIDTH, CAPITAL_KEEP_RADIUS, CAPITAL_WALL_INNER_RADIUS,
} from '../../../shared-types/structureKinds/capitalFortress.js';

const px = (i: number): Pts => CAPITAL_FORTRESS_PARTS[i]!.map((p) => [p.x, -p.y] as const);
const plan = () => buildStructureVisual('capital', { accent: 0x66ccaa, style: 'c', livery: true });

describe('Capital ring fortress art (live)', () => {
  it('reads the parts in their documented order, moved into Pixi space', () => {
    expect(capitalFortressLive()).toBe(true);
    const n = FORTRESS_COUNTS;
    expect(CAPITAL_FORTRESS_PARTS.length).toBe(n.walls + n.bastions + n.posts + n.keep);
    expect(FORTRESS_WALLS).toEqual([0, 1, 2].map(px));
    expect(FORTRESS_BASTIONS).toEqual([3, 4, 5].map(px));
    expect(FORTRESS_POSTS.length).toBe(6);
    expect(FORTRESS_KEEP).toEqual(px(12));
    expect(B).toBe(CAPITAL_BOARD_SCALE);
  });

  it('the art footprint is the parts bbox (3753 x 3425), the frame its box', () => {
    const v = plan();
    expect(v.footprint).toBe(CAPITAL_FORTRESS_FOOTPRINT);
    expect(v.footprint.w).toBeCloseTo(3753, -1);
    expect(v.footprint.h).toBeCloseTo(3425, -1);
    const f = artFramePx('capital', 'c');
    expect(Math.max(...f.map((p) => p[0]))).toBeCloseTo(v.footprint.w / 2 + 1, 6);
  });

  it('draws every wall segment and bastion plate exactly as its part', () => {
    const polys = plan().polys!;
    for (let i = 0; i < FORTRESS_COUNTS.walls + FORTRESS_COUNTS.bastions; i++) {
      expect(polys.some((p) => p.mat === 'metal' && JSON.stringify(p.pts) === JSON.stringify(px(i))), `part ${i}`).toBe(true);
    }
  });

  it('the bastions carry turrets, lamps and owner bands; the wall walks sit inside their segments', () => {
    const v = plan();
    expect(v.bands!.length).toBeGreaterThanOrEqual(FORTRESS_COUNTS.bastions);
    for (const b of v.bands!) {
      const inBastion = FORTRESS_BASTIONS.some((bp) => b.pts!.every(([x, y]) => polyEdgeDist(bp, x, y) > -0.5));
      expect(inBastion).toBe(true);
    }
    for (const bp of FORTRESS_BASTIONS) {
      expect(v.lights.filter((l) => polyEdgeDist(bp, l.x, l.y) > 0).length).toBeGreaterThanOrEqual(2);
    }
    for (const w of FORTRESS_WALLS) {
      const walk = v.polys!.find((p) => p.color !== v.polys![0]!.color && p.pts.length === w.length && p.pts.every(([x, y]) => polyEdgeDist(w, x, y) > 8 * B - 1));
      expect(walk).toBeDefined();
    }
  });

  it('everything stays inside the footprint box', () => {
    const v = plan();
    const hw = v.footprint.w / 2 + 0.5, hh = v.footprint.h / 2 + 0.5;
    const inside = (x: number, y: number): boolean => Math.abs(x) <= hw && Math.abs(y) <= hh;
    for (const p of v.polys!) for (const [x, y] of p.pts) expect(inside(x, y), `${x},${y}`).toBe(true);
    for (const l of v.lights) expect(inside(l.x, l.y)).toBe(true);
    for (const s of v.sigils ?? []) expect(inside(s.x - s.r, s.y - s.r) && inside(s.x + s.r, s.y + s.r)).toBe(true);
  });

  it('the forge bakes the whole fortress: a grid over its footprint, the ring covered, the yard open', () => {
    const f = forgeStructure('capital', { ppu: 1, maxSide: 256, seed: 1, style: 'c', accent: 0x66ccaa });
    const side = Math.max(CAPITAL_FORTRESS_FOOTPRINT.w, CAPITAL_FORTRESS_FOOTPRINT.h) + 4;
    expect(f.g.ppu).toBeCloseTo(256 / side, 6);
    const covAt = (x: number, y: number): number => f.cov[Math.floor(y * f.g.ppu + f.g.oy) * f.g.w + Math.floor(x * f.g.ppu + f.g.ox)]!;
    expect(covAt(105 * B, 0)).toBeGreaterThan(0.5); // the wall crown on +x
    expect(covAt(125 * B, 0)).toBeGreaterThan(0.5); // the bastion on +x
    expect(covAt(-75 * B, 8 * B)).toBe(0); // the open yard beside the gate lane on -x (board 180 deg)
    expect(f.mat.some((m) => m === MAT.WINDOW)).toBe(true); // the gate slots and the keep's screen
  });

  it('draws every gate post and the keep exactly as their parts', () => {
    const polys = plan().polys!;
    for (let i = FORTRESS_COUNTS.walls + FORTRESS_COUNTS.bastions; i < CAPITAL_FORTRESS_PARTS.length; i++) {
      expect(polys.some((p) => p.mat === 'metal' && JSON.stringify(p.pts) === JSON.stringify(px(i))), `part ${i}`).toBe(true);
    }
  });

  it('the gate lanes run down the gate axes, clear of the posts', () => {
    const marks = plan().polys!.filter((p) => p.mat === 'mark' && p.color === 0x8f8a7a);
    for (const deg of CAPITAL_GATE_DEG) {
      const a = (-deg * Math.PI) / 180; // game frame (CCW, Y-up) -> Pixi (y down)
      const on = marks.filter((m) => m.pts.every(([x, y]) => {
        const along = x * Math.cos(a) + y * Math.sin(a), across = -x * Math.sin(a) + y * Math.cos(a);
        return along > CAPITAL_KEEP_RADIUS && Math.abs(across) < CAPITAL_GATE_HALF_WIDTH;
      }));
      expect(on.length, `gate ${deg}`).toBeGreaterThanOrEqual(10);
      for (const m of on) for (const post of FORTRESS_POSTS) for (const [x, y] of m.pts) expect(polyEdgeDist(post, x, y)).toBeLessThan(0);
    }
  });

  it('three yard bays sit in the yard, between the keep and the wall, on no solid part', () => {
    const pads = plan().polys!.filter((p) => p.pts.length === 4 && p.mat === 'metal' && p.lift === 2);
    expect(pads.length).toBe(3);
    for (const pad of pads) {
      for (const [x, y] of pad.pts) {
        const r = Math.hypot(x, y);
        expect(r).toBeGreaterThan(CAPITAL_KEEP_RADIUS);
        expect(r).toBeLessThan(CAPITAL_WALL_INNER_RADIUS);
        for (let i = 0; i < CAPITAL_FORTRESS_PARTS.length; i++) expect(polyEdgeDist(px(i), x, y), `part ${i}`).toBeLessThan(0);
      }
    }
  });

  it("the owner's sigil fills the keep's screen with livery; a hot amber core without", () => {
    const on = plan();
    const s = on.sigils!.find((q) => q.screen === true)!;
    expect(s).toMatchObject({ x: 0, y: 0 });
    for (const [x, y] of FORTRESS_KEEP) expect(Math.hypot(x, y)).toBeGreaterThan(s.r);
    const off = buildStructureVisual('capital', { accent: 0x66ccaa, style: 'c' });
    expect(off.sigils).toBeUndefined();
    expect(off.lights.some((l) => l.x === 0 && l.y === 0)).toBe(true);
    expect(on.lights.some((l) => l.x === 0 && l.y === 0)).toBe(false);
  });

  it('a live fortress bakes under its own key (cached 560 u art is never reused)', () => {
    expect(structureStyleVersion('c', 'capital')).not.toBe('');
  });
});
