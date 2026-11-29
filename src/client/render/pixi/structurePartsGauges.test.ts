/** Structure shapes A-heavy gauges: lit from row data on the body-status
 *  overlay, on the baked glass, dark when unbuilt; the reclaimer keeps its
 *  work glow (scaled by coreScale) alongside its gauge. */
import { describe, it, expect } from 'vitest';
import { GraphicsContext } from 'pixi.js';
import type { StructureRenderState } from '../../../core/contracts/IRenderer.js';
import type { StructureKindId } from '../../../shared-types/structureKinds.js';
import { GAUGE_CELLS, drawPartsGauges, partsGaugeCode, partsGaugeWindows } from './structurePartsGauges.js';
import { BODY_STATUS_HOOKS } from './structureStyleC.js';
import { structureArtCoreScale } from './structurePartsArt.js';

const KINDS: StructureKindId[] = ['miner', 'reclaimer', 'assembly_plant', 'ore_processing_complex', 'deep_core_rig'];
const row = (o: Partial<StructureRenderState> = {}): StructureRenderState => ({
  powered: true, netPower: 1, connTo: [], connSockSelf: [], built: true, buildPct: 1, deconstructPct: 0, ...o,
});
interface Ins { action: string; data: { style: { color: number }; transform?: { a: number } } }
const fills = (g: GraphicsContext): number[] =>
  (g.instructions as unknown as Ins[]).filter((i) => i.action === 'fill').map((i) => i.data.style.color);

describe('structure parts gauges (A-heavy)', () => {
  it('every kind has its gauge windows, read from its parts drawer', () => {
    expect(partsGaugeWindows('miner').length).toBe(1);
    expect(partsGaugeWindows('reclaimer').length).toBe(1);
    expect(partsGaugeWindows('assembly_plant').length).toBe(3);
    expect(partsGaugeWindows('ore_processing_complex').length).toBeGreaterThan(0);
    expect(partsGaugeWindows('deep_core_rig').length).toBe(2);
    expect(partsGaugeWindows('freight_dock')).toEqual([]);
    for (const id of KINDS) for (const w of partsGaugeWindows(id)) expect(w.w > 0 && w.h > 0, id).toBe(true);
  });

  it('the code follows row data; unbuilt is dark', () => {
    expect(partsGaugeCode('miner', row({ minerals: 0 }))).toBe(0);
    expect(partsGaugeCode('miner', row({ minerals: 1000 }))).toBe(2);
    expect(partsGaugeCode('miner', row({ minerals: 2000 }))).toBe(GAUGE_CELLS);
    expect(partsGaugeCode('miner', row({ minerals: 10 }))).toBe(1);
    expect(partsGaugeCode('miner', row({ minerals: 2000, built: false }))).toBe(0);
    expect(partsGaugeCode('assembly_plant', row({ prodFrac: 0.75 }))).toBe(3);
    expect(partsGaugeCode('ore_processing_complex', row({ prodFrac: 1 }))).toBe(4);
    expect(partsGaugeCode('reclaimer', undefined)).toBe(0);
    // The rig: winch on a target (4), ore bin half full (2 × 5).
    expect(partsGaugeCode('deep_core_rig', row({ miningTargetId: 7, minerals: 3000 }))).toBe(4 + 2 * (GAUGE_CELLS + 1));
    expect(partsGaugeCode('deep_core_rig', row({ minerals: 6000 }))).toBe(4 * (GAUGE_CELLS + 1));
  });

  it('draws one lit cell (amber + hot core) per cell, inside its window', () => {
    const g = new GraphicsContext();
    drawPartsGauges(g, 3, 'miner');
    expect(fills(g).length).toBe(6);
    const empty = new GraphicsContext();
    drawPartsGauges(empty, 0, 'miner');
    expect(fills(empty).length).toBe(0);
    const rig = new GraphicsContext();
    drawPartsGauges(rig, 4 + 1 * (GAUGE_CELLS + 1), 'deep_core_rig');
    expect(fills(rig).length).toBe(2 * (4 + 1));
  });

  it('the hook table carries the gauges; the reclaimer keeps its work glow, scaled', () => {
    for (const id of KINDS) expect(BODY_STATUS_HOOKS[id], id).toBeDefined();
    const h = BODY_STATUS_HOOKS.reclaimer!;
    const idle = h.code('reclaimer', row({ prodFrac: 0.5 }), 0, 1);
    const working = h.code('reclaimer', row({ prodFrac: 0.5, prodState: 1 }), 0, 1);
    expect(Math.floor(idle / 1024)).toBe(2);
    expect(Math.floor(working / 1024)).toBe(2);
    const g = new GraphicsContext();
    h.draw(g, working, 'reclaimer');
    if (working % 1024 !== 0) {
      expect(structureArtCoreScale('reclaimer')).toBeLessThan(1);
      expect(fills(g).length).toBeGreaterThan(4);
    }
    expect(h.code('reclaimer', row({ prodFrac: 0.5, built: false }), 0, 1) % 1024).toBe(h.code('reclaimer', row({ built: false }), 0, 1));
  });
});
