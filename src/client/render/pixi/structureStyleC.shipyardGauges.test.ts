/**
 * The Shipyard control room's live bay bars (`bay-gauge` rig part): which
 * cells light for a build's progress, the shared per-state contexts, and the
 * part's show hook following the row.
 */
import { describe, it, expect } from 'vitest';
import { Graphics } from 'pixi.js';
import { SHIPYARD_GAUGE_LIVE, SHIPYARD_GAUGE_QUEUED, shipyardGaugeCells, shipyardGaugeContext } from './structureStyleC.shipyardGauges.js';
import { SHIPYARD_BAR_CELLS } from './structureStyleC.shipyardWedges.js';
import { shipyardPartShow } from './structureStyleC.shipyardBuild.js';
import { buildRig, rigPartIndex } from '../../../core/articulation/rig.js';
import { SHIPYARD_BUILD_TICKS, SHIPYARD_FRAME_DEF } from '../../../core/articulation/rigs/heavyIndustry.js';
import { PROD_STATE } from '../../../shared-types/production.js';
import type { StructureRenderState } from '../../../core/contracts/IRenderer.js';

describe('shipyard bay gauge', () => {
  it('lights one cell as soon as a build starts and all of them when it is done', () => {
    expect(shipyardGaugeCells(0)).toBe(1);
    expect(shipyardGaugeCells(0.2)).toBe(1);
    expect(shipyardGaugeCells(0.5)).toBe(2);
    expect(shipyardGaugeCells(0.9)).toBe(SHIPYARD_BAR_CELLS);
    expect(shipyardGaugeCells(1)).toBe(SHIPYARD_BAR_CELLS);
    expect(shipyardGaugeCells(7)).toBe(SHIPYARD_BAR_CELLS);
  });

  it('shares one context per state and clamps out-of-range input', () => {
    expect(shipyardGaugeContext(2, 1, 0)).toBe(shipyardGaugeContext(2, 1, 0));
    expect(shipyardGaugeContext(2, 1, 0)).not.toBe(shipyardGaugeContext(2, 2, 0));
    expect(shipyardGaugeContext(7, 9, 0)).toBe(shipyardGaugeContext(2, SHIPYARD_BAR_CELLS, 0));
  });

  it('idle draws nothing; a build draws its lit cells green and queued bays amber', () => {
    const colours = (bay: number, lit: number, q: number) => {
      const g = new Graphics(shipyardGaugeContext(bay, lit, q));
      const b = g.getLocalBounds();
      g.destroy();
      return b;
    };
    expect(colours(0, 0, 0).width).toBe(0);
    expect(colours(0, 2, 0).width).toBeGreaterThan(0);
    // A queued build adds a cell in another bay, so the art grows.
    expect(colours(0, 1, 1).width).toBeGreaterThan(colours(0, 1, 0).width);
    expect(SHIPYARD_GAUGE_LIVE).not.toBe(SHIPYARD_GAUGE_QUEUED);
  });

  it('the rig part follows the row: lit while a clip plays, dark when idle', () => {
    const rig = buildRig(SHIPYARD_FRAME_DEF);
    const i = rigPartIndex(rig, 'bay-gauge');
    const g = new Graphics();
    const st = { prodBay: 3, prodQueued: 1, prodState: PROD_STATE.running } as unknown as StructureRenderState;
    shipyardPartShow(rig, i, 0, st, g, null, SHIPYARD_BUILD_TICKS / 2);
    expect(g.context).toBe(shipyardGaugeContext(3, 2, 1));
    shipyardPartShow(rig, i, 0, st, g, null);
    expect(g.context).toBe(shipyardGaugeContext(3, 0, 1));
    g.destroy();
  });
});
