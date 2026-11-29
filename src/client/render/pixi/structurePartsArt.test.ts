/** Structure shapes parts art (A-heavy): a live B kind's extra parts are drawn
 *  from `structureParts`, inside those parts (and zones), never past
 *  `structureFootprintHalf`; `?restyle=off` is untouched. */
import { describe, it, expect } from 'vitest';
import { buildStructureVisual } from './structureVisuals.js';
import { structureStyleVersion } from './structureStyles.js';
import { artFramePx, polyEdgeDist, type Pt, type Pts } from './structureStyleKit.js';
import { PARTS_ART_VERSION, hasPartsArt, structureArtCoreScale } from './structurePartsArt.js';
import { bakeKey } from '../art/bake.js';
import { structureFootprintHalf, structureParts, type StructureKindId } from '../../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES } from '../../../shared-types/structureKinds/outline.js';

const KINDS: StructureKindId[] = ['miner', 'reclaimer', 'assembly_plant', 'ore_processing_complex', 'deep_core_rig'];
const px = (id: StructureKindId): Pt[][] => structureParts(id).map((p) => p.map((q) => [q.x, -q.y] as Pt));
const zones = (id: StructureKindId): Pts[] => STRUCTURE_B_SHAPES[id]?.zones ?? [];
/** Deepest signed distance of (x, y) into any of `fs` (> 0 inside). */
const depth = (fs: readonly Pts[], x: number, y: number): number => Math.max(...fs.map((f) => polyEdgeDist(f, x, y)));
const opts = { accent: 0x66ccaa, style: 'c', livery: true, powered: true } as const;

describe('structure parts art (A-heavy)', () => {
  it('every kind here is a live B kind with a drawer', () => {
    for (const id of KINDS) expect(hasPartsArt(id), id).toBe(true);
    expect(hasPartsArt('freight_dock')).toBe(false);
  });

  it('parts plates sit inside their parts or zones; all art inside the footprint half', () => {
    for (const id of KINDS) {
      const v = buildStructureVisual(id, opts);
      const base = buildStructureVisual(id, { ...opts, style: 'current' });
      // Plus the legacy rect core's square deck (the big three keep today's rect art).
      const sw = base.footprint.w / 2 + 1, sh = base.footprint.h / 2 + 1;
      const square: Pt[] = [[-sw, -sh], [sw, -sh], [sw, sh], [-sw, sh]];
      const solid = [...px(id), ...zones(id), artFramePx(id, 'c'), square];
      const half = structureFootprintHalf(id);
      const inHalf = (x: number, y: number): boolean => Math.abs(x) <= half.hw + 0.5 && Math.abs(y) <= half.hh + 0.5;
      for (const p of v.polys!) for (const [x, y] of p.pts) {
        expect(depth(solid, x, y), `${id} ${x},${y}`).toBeGreaterThan(-0.5);
        expect(inHalf(x, y), `${id} ${x},${y}`).toBe(true);
      }
      for (const r of v.rects) for (const [x, y] of [[r.x, r.y], [r.x + r.w, r.y + r.h]] as const) expect(inHalf(x, y), `${id} rect`).toBe(true);
      for (const l of v.lights) expect(depth(solid, l.x, l.y), `${id} lamp`).toBeGreaterThan(0);
      for (const s of v.sigils ?? []) expect(inHalf(s.x, s.y), `${id} sigil`).toBe(true);
      expect(v.bands!.length, id).toBeGreaterThan(0);
      expect(v.footprint, id).toEqual({ w: Math.max(base.footprint.w, 2 * half.hw), h: Math.max(base.footprint.h, 2 * half.hh) });
    }
  });

  it('every extra part and zone carries art (a plate over its centre)', () => {
    for (const id of KINDS) {
      const v = buildStructureVisual(id, opts);
      for (const f of [...px(id).slice(1), ...zones(id)]) {
        const xs = f.map((p) => p[0]), ys = f.map((p) => p[1]);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        expect(v.polys!.some((p) => polyEdgeDist(p.pts, cx, cy) > 0), `${id} part @${cx},${cy}`).toBe(true);
      }
    }
  });

  it('restyle off / current: no parts, today\'s plan', () => {
    for (const id of KINDS) {
      for (const style of [undefined, 'current'] as const) {
        const v = buildStructureVisual(id, { accent: 0x66ccaa, ...(style ? { style } : {}) });
        expect(v.polys, id).toBeUndefined();
      }
      expect(structureStyleVersion('current', id)).toBe('');
    }
  });

  it('the parts version joins the bake key; the rect core is scaled by coreScale through the seam', () => {
    for (const id of KINDS) {
      expect(structureStyleVersion('c', id).endsWith(PARTS_ART_VERSION), id).toBe(true);
      expect(bakeKey({ type: 'struct', id, seed: 1, rot: 0, style: 'c' }), id).toContain(PARTS_ART_VERSION);
    }
    // The rig has no style C drawer: its rect plan is the core, scaled (0.735) like any core art.
    const k = structureArtCoreScale('deep_core_rig');
    expect(k).toBeLessThan(1);
    const a = buildStructureVisual('deep_core_rig', { accent: 0, style: 'c' });
    const b = buildStructureVisual('deep_core_rig', { accent: 0, style: 'current' });
    expect(a.rects).toEqual(b.rects.map((r) => ({ ...r, x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k })));
  });

  it('an unbuilt plan dims its parts plates', () => {
    const v = buildStructureVisual('miner', { ...opts, built: false });
    expect(v.polys!.every((p) => (p.alpha ?? 1) <= 0.45 + 1e-9)).toBe(true);
  });
});
