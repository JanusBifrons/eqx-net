/**
 * Option-B parts art for storage + light production (structure shapes
 * A-storage1): each live kind draws its core art scaled onto the core part and
 * art on every extra part, read from `structureParts`, inside its footprint;
 * its live overlay follows the core's scale, and its part gauges show real data.
 */
import { describe, it, expect } from 'vitest';
import { GraphicsContext } from 'pixi.js';
import { buildStructureVisual } from './structureVisuals.js';
import { footprintFramePx, partBoxesPx, structureArtCoreScale } from './structurePartsArt.js';
import { polyEdgeDist } from './structureStyleKit.js';
import { BODY_STATUS_HOOKS } from './structureStyleC.js';
import { structureFootprintHalf, structureParts, type StructureKindId } from '../../../shared-types/structureKinds.js';
import { STRUCTURE_B_SHAPES_LIVE } from '../../../shared-types/structureKinds/outline.js';
import { PART_GAUGE_LEVELS } from './structurePartsGauges.js';
import { BAY_PARTS, HABITAT_PARTS, SPIRE_PARTS, VAULT_PARTS } from './structureStyleC.storageParts.js';
import {
  FAB_PARTS, GAS_PARTS, HYDRO_PARTS, LAB_PARTS, REFINERY_PARTS, SILICON_PARTS, SMELTER_PARTS,
} from './structureStyleC.lightProductionParts.js';
import type { StructureRenderState } from '../../../core/contracts/IRenderer.js';

const KINDS: Record<string, number> = {
  storage_vault: VAULT_PARTS.count, cargo_bay: BAY_PARTS.count, gas_collector: GAS_PARTS.count,
  smelter: SMELTER_PARTS.count, refinery: REFINERY_PARTS.count, silicon_works: SILICON_PARTS.count,
  habitat_module: HABITAT_PARTS.count, tower_module: SPIRE_PARTS.count, hydroponics: HYDRO_PARTS.count,
  fabricator: FAB_PARTS.count, research_lab: LAB_PARTS.count,
};
/** The kinds with live part gauges, and the real value each reads. */
const GAUGED: Record<string, Partial<StructureRenderState>> = {
  storage_vault: { fillPct: 60 }, refinery: { prodFrac: 0.6 }, hydroponics: { prodFrac: 0.6 }, fabricator: { prodFrac: 0.6 },
  research_lab: { prodFrac: 0.6 }, habitat_module: { prodFrac: 0.6 }, tower_module: { prodFrac: 0.6 },
};
const plan = (kind: string, live = true) => buildStructureVisual(kind, { accent: 0x66ccaa, style: 'c', livery: true, powered: live });

describe('storage + light production B parts (style C)', () => {
  for (const [kind, count] of Object.entries(KINDS)) {
    describe(kind, () => {
      it('is live, and its parts are the ones the drawer expects (read from structureParts)', () => {
        expect(STRUCTURE_B_SHAPES_LIVE.has(kind as StructureKindId)).toBe(true);
        expect(structureParts(kind).length).toBe(count);
        expect(partBoxesPx(kind as StructureKindId).length).toBe(count);
        expect(structureArtCoreScale(kind)).not.toBe(1);
      });

      it('bakes over the whole live footprint, nothing outside it', () => {
        const v = plan(kind);
        const { hw, hh } = structureFootprintHalf(kind);
        expect(v.footprint).toEqual({ w: 2 * hw, h: 2 * hh });
        const out = footprintFramePx(kind);
        for (const p of v.polys!) for (const [x, y] of p.pts) expect(polyEdgeDist(out, x, y), `${x},${y}`).toBeGreaterThan(-0.5);
        for (const l of v.lights) expect(Math.abs(l.x) <= hw && Math.abs(l.y) <= hh).toBe(true);
      });

      it('draws art on every extra part, a lamp on the parts, and an owner band on them', () => {
        const v = plan(kind);
        const boxes = partBoxesPx(kind as StructureKindId);
        const inBox = (b: (typeof boxes)[number], x: number, y: number) => x >= b.x0 - 0.5 && x <= b.x1 + 0.5 && y >= b.y0 - 0.5 && y <= b.y1 + 0.5;
        for (let i = 1; i < boxes.length; i++) {
          const b = boxes[i]!;
          const on = v.polys!.filter((p) => p.pts.every(([x, y]) => inBox(b, x, y)));
          expect(on.length, `part ${i}`).toBeGreaterThan(0);
        }
        const core = boxes[0]!;
        const outside = (x: number, y: number) => !inBox(core, x, y);
        expect(v.lights.some((l) => outside(l.x, l.y))).toBe(true);
        expect(v.bands!.some((b) => b.pts!.some(([x, y]) => outside(x, y)))).toBe(true);
      });

      it('is dark unpowered (no lamps)', () => {
        expect(plan(kind, false).lights).toEqual([]);
      });
    });
  }

  it('core art is scaled onto the core part: the core art reaches past the catalogue box when coreScale > 1', () => {
    const v = plan('gas_collector');
    const s = structureArtCoreScale('gas_collector');
    expect(s).toBeGreaterThan(1.5);
    // The deck under the core art fills the scaled core box.
    const maxX = Math.max(...v.polys!.flatMap((p) => p.pts.map(([x]) => x)));
    expect(maxX).toBeGreaterThan(150 * s * 0.9);
  });

  it('live overlays draw scaled with the core (a non-empty overlay for a lit code)', () => {
    for (const kind of Object.keys(KINDS) as StructureKindId[]) {
      const hook = BODY_STATUS_HOOKS[kind];
      expect(hook, kind).toBeDefined();
      const g = new GraphicsContext();
      hook!.draw(g, 1, kind);
      expect(g.bounds.width, kind).toBeGreaterThan(0);
      g.destroy();
    }
    // The refinery's right tank slit spans x 100..124 in the core drawing: scaled with the core.
    const g = new GraphicsContext();
    BODY_STATUS_HOOKS.refinery!.draw(g, PART_GAUGE_LEVELS + 1, 'refinery'); // the work glow alone, gauges at 0
    expect(g.bounds.maxX).toBeGreaterThan(124 * structureArtCoreScale('refinery') - 1);
    g.destroy();
  });

  it('part gauges show the real value: more code with it, lit on the gauge parts', () => {
    for (const [kind, val] of Object.entries(GAUGED)) {
      const hook = BODY_STATUS_HOOKS[kind as StructureKindId]!;
      const base = { kind, built: true, powered: true, fillPct: 0, prodFrac: 0 } as unknown as StructureRenderState;
      const full = { ...base, ...val } as StructureRenderState;
      const c0 = hook.code(kind as StructureKindId, base, 0, 1), c1 = hook.code(kind as StructureKindId, full, 0, 1);
      expect(c1 % (PART_GAUGE_LEVELS + 1), kind).toBeGreaterThan(0);
      expect(c0 % (PART_GAUGE_LEVELS + 1), kind).toBe(0);
      const g = new GraphicsContext();
      hook.draw(g, c1, kind as StructureKindId);
      expect(g.bounds.width, kind).toBeGreaterThan(0);
      g.destroy();
    }
  });
});
