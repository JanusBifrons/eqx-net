/**
 * Invariant #14: the tactical overlay's per-frame draw allocates nothing.
 * Run via `pnpm test:gc` (needs `--expose-gc`).
 */
import { describe, it, expect } from 'vitest';
import { gunGroupModel } from '../../core/combat/gunGroupModel.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { drawTacticalOverlay, TacticalDrawScratch, TacticalOverlayGeom, type TacticalSink } from './tacticalOverlay.js';

function postGcHeap(): number {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (typeof gc !== 'function') throw new Error('global.gc not available — run via `pnpm test:gc`');
  gc(); gc();
  return process.memoryUsage().heapUsed;
}

describe('tactical overlay heap-delta', () => {
  it('20 000 frames of drawTacticalOverlay grow the heap < 200 KB', () => {
    let acc = 0;
    const sink: TacticalSink = {
      moveTo(x) { acc += x; }, lineTo(x) { acc += x; },
      closePath() { acc++; }, fill(st) { acc += st.alpha; }, cut() { acc++; }, stroke(st) { acc += st.width; },
    };
    const geom = new TacticalOverlayGeom();
    geom.set(gunGroupModel(getShipKind('battleship')));
    const s = new TacticalDrawScratch();
    const layers = [{ mask: sink, fill: sink }, { mask: sink, fill: sink }, { mask: sink, fill: sink }];
    const angles = (getShipKind('battleship').mounts ?? []).map((_, i) => i * 0.01);
    const step = (i: number): void => drawTacticalOverlay(sink, layers, sink, geom, i, -i, i * 0.01, 0.0005 + (i % 50) * 0.002, angles, s); // crosses every ruler spacing
    for (let i = 0; i < 2_000; i++) step(i);
    const before = postGcHeap();
    for (let i = 0; i < 20_000; i++) step(i);
    const grew = postGcHeap() - before;
    expect(acc).not.toBe(0);
    expect(grew).toBeLessThan(200 * 1024);
  });
});
